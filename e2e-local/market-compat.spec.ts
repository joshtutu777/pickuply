import { execFileSync } from "node:child_process";
import { expect, test, type Browser, type Page } from "@playwright/test";

// Runs against either the previous production app or this one, on the migrated local database.
// node scripts/isolated-db.mjs e2e market-compat [--app <checkout>] [--as before-privacy|recovery]

const admin = { phone: "5555550126", code: "101126", name: "Alex Admin" };
const georgiaDriver = { phone: "5555550124", code: "101124", name: "Pat Driver" };
const applicant = { phone: "5555550199", code: "101199", name: "Riley Driver" };
const customer = { phone: "5555550188", code: "101188", name: "Nova Customer" };
const dallasJob = "c1850000-0000-4000-8000-0000000000e1";
const dfw = "(select id from public.markets where slug = 'dallas-fort-worth')";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const dbContainer = process.env.PICKUPLY_DB_CONTAINER || "supabase_db_pickuply";

function sql(statement: string): string {
  const owner = execFileSync("docker", [
    "exec", dbContainer, "psql", "-U", "postgres", "-d", "postgres", "-tA", "-c",
    "select tableowner from pg_tables where schemaname = 'public' and tablename = 'markets'",
  ], { encoding: "utf8" }).trim();
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer, "psql", "-U", owner, "-d", "postgres", "-qtA", "-v", "ON_ERROR_STOP=1"],
    { encoding: "utf8", input: statement },
  ).trim();
}

const userId = (person: { phone: string }) => sql(`select id from auth.users where phone in ('1${person.phone}', '+1${person.phone}')`);

function reset() {
  sql(`
    update public.markets set recruitment_open = false, requests_open = false, paid_bookings_open = false, activation_locked = true,
      places_south = 32.50, places_west = -97.12, places_north = 33.12, places_east = -96.47 where id = ${dfw};
    delete from public.market_compliance_clearances where market_id = ${dfw};
    delete from public.market_zips where zip = '76102';
    update public.markets set paid_bookings_open = true where slug = 'georgia';
    create temp table done as select id from public.jobs where id = '${dallasJob}' or description like 'Market flow test%';
    delete from public.payment_sms_reminders where job_id in (select id from done);
    delete from public.dispatch_broadcasts where job_id in (select id from done);
    delete from public.jobs where id in (select id from done);
    delete from public.driver_market_credentials where market_id = ${dfw};
    delete from public.driver_market_history where market_id = ${dfw};
    delete from public.driver_markets where market_id = ${dfw};
    delete from public.market_document_requirements where market_id = ${dfw} and requirement = 'test_permit';
    create temp table gone as select id from auth.users where phone in ('1${applicant.phone}', '+1${applicant.phone}');
    update public.profiles set role = 'customer' where id in (select id from gone);
    delete from public.vehicles where driver_id in (select id from gone);
    delete from public.driver_feed_filters where profile_id in (select id from gone);
    delete from public.driver_places where profile_id in (select id from gone);
    delete from public.drivers where profile_id in (select id from gone);
    delete from public.lead_events where session_id in (select session_id from public.lead_visits where first_utm_campaign = 'dfw_localtest');
    delete from public.lead_visits where first_utm_campaign = 'dfw_localtest';
    delete from public.landing_load_counts where campaign_label = 'dfw_localtest';
  `);
}

async function signIn(browser: Browser, person: { phone: string; code: string; name: string }, next: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.waitForFunction(() => Object.keys(document.querySelector("#phone") ?? {}).some((key) => key.startsWith("__react")));
  await page.locator("#phone").fill(person.phone);
  await page.getByRole("button", { name: "Text me a code" }).click();
  await page.getByLabel("6-digit code").fill(person.code);
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await page.waitForURL((url) => url.pathname !== "/login" && !url.pathname.startsWith("/auth"));
  if (page.url().includes("/login/name")) {
    await page.getByLabel("First name").fill(person.name);
    await page.getByRole("checkbox", { name: /Terms and Privacy/ }).check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  }
  await page.goto(next);
  return page;
}

// Only a real admin may change markets, so these local accounts leave the test lane during the run.
const phones = [admin, georgiaDriver, applicant, customer].map((person) => `'1${person.phone}', '+1${person.phone}'`).join(", ");
const lane: string[] = [];
const laneJobs: string[] = [];
const list = (ids: string[]) => ids.map((id) => `'${id}'`).join(", ") || "null";
const rows = (query: string) => sql(query).split(/\s+/).filter(Boolean);

function setLane(on: boolean) {
  sql(`begin;
    alter table public.profiles disable trigger user;
    alter table public.jobs disable trigger user;
    update public.profiles set is_test = ${on} where id in (${list(lane)});
    update public.jobs set is_test = ${on} where id in (${list(laneJobs)});
    alter table public.profiles enable trigger user;
    alter table public.jobs enable trigger user;
    commit;`);
}

test.beforeAll(() => {
  reset();
  lane.push(...rows(`select id from public.profiles where is_test and id in (select id from auth.users where phone in (${phones}))`));
  laneJobs.push(...rows(`select id from public.jobs where is_test and customer_id in (${list(lane)})`));
  setLane(false);
});
test.afterEach(async ({ browser }) => {
  for (const context of browser.contexts()) await context.close();
});
test.afterAll(() => {
  reset();
  setLane(true);
});

async function startRequest(page: Page, label: string, pickup: string, dropoff: string) {
  await page.goto("/request");
  await page.getByRole("radio", { name: /Pickup & Delivery/ }).check();
  await page.getByLabel("What needs a ride?").fill(`Market flow test ${label}`);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByLabel("Pickup street address").fill("15 Oak Street");
  await page.getByLabel("Pickup city").fill("Hometown");
  await page.getByLabel("Pickup ZIP").fill(pickup);
  await page.getByLabel("Drop-off street address").fill("40 Pine Street");
  await page.getByLabel("Drop-off city").fill("Hometown");
  await page.getByLabel("Drop-off ZIP").fill(dropoff);
}

async function sendRequest(page: Page) {
  await page.getByRole("radio", { name: "ASAP" }).check();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("radio", { name: /Name your price/ }).check();
  await page.getByRole("textbox", { name: "Your price" }).fill("50");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.locator('[name="customerEmail"]').fill("nova@example.com");
  await page.getByRole("checkbox", { name: "I agree to the terms, fees, and prohibited items." }).check();
  await page.getByRole("button", { name: "Send request" }).click();
}

const savedMarket = (label: string) =>
  sql(`select m.slug from public.jobs j join public.markets m on m.id = j.market_id where j.description = 'Market flow test ${label}'`);

function actAs(id: string, statement: string) {
  sql(`begin;
    select set_config('request.jwt.claim.sub', '${id}', true);
    select set_config('request.jwt.claim.role', 'authenticated', true);
    select set_config('request.jwt.claims', '{"sub":"${id}","role":"authenticated"}', true);
    ${statement};
    commit;`);
}

test("Georgia workflows work on the migrated database", async ({ browser }) => {
  test.setTimeout(400_000);
  const errors: string[] = [];
  const visit = async (page: Page, path: string) => {
    const res = await page.goto(path);
    expect(res?.status(), path).toBeLessThan(400);
    await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
    await expect(page.getByText(/Application error|Something went wrong|could not load|couldn't load|could not be loaded/i), path).toHaveCount(0);
  };
  const buyer = await signIn(browser, customer, "/request");
  buyer.on("pageerror", (e) => errors.push(e.message));
  await visit(buyer, "/");
  await startRequest(buyer, "compat", "30106", "30126");
  await sendRequest(buyer);
  await expect(buyer.getByRole("heading", { name: "Request sent" })).toBeVisible();
  expect(savedMarket("compat")).toBe("georgia");
  const job = sql(`select id from public.jobs where description = 'Market flow test compat'`);

  const driver = await signIn(browser, georgiaDriver, "/driver");
  await expect(driver.getByRole("heading", { name: /All Georgia Requests/ })).toBeVisible();
  await expect(driver.getByText("Hometown, 30106").first()).toBeVisible();
  for (const p of ["/driver/profile", "/driver/areas", "/driver/jobs", "/driver/earnings", "/driver/messages", "/driver/notifications", "/support"]) await visit(driver, p);
  actAs(userId(georgiaDriver), `select public.submit_offer('${job}', 'accept', null, '')`);
  await visit(buyer, `/jobs/${job}`);
  await expect(buyer.getByRole("button", { name: /continue to payment/ })).toBeVisible();
  const feeWording = async (page: Page, expected: string) => {
    if (process.env.PICKUPLY_PREVIOUS_APP) return;
    await expect(page.locator("body")).toContainText(expected);
    await expect(page.locator("body")).not.toContainText(/card[ -]processing/i);
  };
  await feeWording(buyer, "Includes $2.50 service fee");
  actAs(userId(customer), `select public.choose_offer((select id from public.job_offers where job_id = '${job}'))`);
  expect(sql(`select price_cents || '/' || driver_pay_cents from public.jobs where id = '${job}'`)).toBe("5250/4250");
  actAs(userId(customer), `select public.prepare_checkout('${job}')`);
  await visit(buyer, `/jobs/${job}`);
  await feeWording(buyer, "Service fee $2.50");
  await visit(buyer, "/account/jobs");
  await feeWording(buyer, "Service fee $2.50");
  await visit(buyer, "/terms");
  await feeWording(buyer, "The customer pays the offer plus a service fee.");
  for (const p of ["/account", "/account/messages", "/account/notifications", "/support"]) await visit(buyer, p);
  await visit(driver, `/driver/jobs/${job}`);
  // The app from before the privacy release cannot open assigned jobs on this schema.
  // That is why the release holds new assignments until the replacement app is live.
  const address = driver.getByText("15 Oak Street");
  if (process.env.PICKUPLY_PREVIOUS_APP === "before-privacy") await expect(address).toHaveCount(0);
  else {
    await expect(address.first()).toBeVisible();
    expect(await (await driver.request.get(`/driver/jobs/${job}`)).text()).not.toContain("nova@example.com");
    await visit(driver, `/help?job=${job}`);
    await expect(driver.locator("#job")).toHaveValue(job);
  }
  await buyer.context().close();
  await driver.context().close();

  const boss = await signIn(browser, admin, "/admin");
  for (const p of ["/admin", "/admin/requests", `/admin/requests/${job}`, "/admin/drivers", `/admin/drivers/${userId(georgiaDriver)}`, "/admin/settings", "/admin/payments", "/admin/payouts", "/admin/finance", "/admin/support", "/admin/analytics/leads", "/admin/notifications", "/admin/health", "/admin/markets", "/admin/sms", "/admin/sms/compose"]) await visit(boss, p);
  if (process.env.PICKUPLY_PREVIOUS_APP !== "before-privacy") {
    await visit(boss, "/admin/settings");
    await expect(boss.locator("#serviceBps")).toHaveValue("500");
  }
  await visit(boss, "/admin/finance");
  await feeWording(boss, "Service fees collected");
  const markets = await boss.getByRole("link", { name: "Markets", exact: true }).count();
  expect(markets > 0, "the expected app is running").toBe(process.env.PICKUPLY_PREVIOUS_APP !== "1");
  await boss.context().close();

  const fresh = await signIn(browser, applicant, "/driver/onboarding");
  await fresh.waitForFunction(() => Object.keys(document.querySelector("#fullName") ?? {}).some((key) => key.startsWith("__react")));
  await fresh.getByLabel("Your name").fill(applicant.name);
  await fresh.getByLabel("Email address").fill("riley.driver@pickuply.test");
  const home = fresh.getByRole("group", { name: "Home address" });
  await home.getByLabel("Street").fill("10 Test Street");
  expect((await fresh.locator("#home-zip").count()) > 0, "the expected app is running").toBe(!process.env.PICKUPLY_PREVIOUS_APP);
  if (await fresh.locator("#home-zip").count()) {
    await home.getByLabel("ZIP").fill("30106");
    await expect(home.getByLabel("City")).toHaveValue("Austell");
    await expect(home.getByLabel("State")).toHaveValue("Georgia");
    await fresh.locator("#coverage-city").fill("Austell");
    await fresh.locator("#coverage-city-results").getByRole("button", { name: "Austell", exact: true }).click();
  } else {
    // The previous app has a typed city and a city dropdown.
    await home.getByLabel("City").fill("Austell");
    await home.getByLabel("ZIP").fill("30106");
    await fresh.locator("#coverage-city").selectOption("Austell");
  }
  await fresh.locator("#vehicleType").selectOption("pickup");
  await fresh.getByRole("radio", { name: "Light load" }).check();
  await fresh.locator("#licenseExpires").fill("2028-12-31");
  await fresh.locator("#profilePhoto-library").setInputFiles({ name: "profile.png", mimeType: "image/png", buffer: png });
  await fresh.locator("#licensePhoto-library").setInputFiles({ name: "license.png", mimeType: "image/png", buffer: png });
  await fresh.getByRole("checkbox", { name: "Pickuply can contact me about this application." }).check();
  await fresh.getByRole("checkbox", { name: /Pickuply Driver Terms/ }).check();
  await expect(fresh.getByText("Required photos and terms are ready.")).toBeVisible();
  await fresh.getByRole("button", { name: "Submit application" }).click();
  await fresh.waitForURL(/\/driver\?saved=applied/);
  expect(sql(`select status from public.driver_markets where driver_id = '${userId(applicant)}'`)).toBe("follows_account");
  expect(errors).toEqual([]);
});