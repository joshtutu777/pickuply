import { execFileSync } from "node:child_process";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

// Local Supabase only. Needs the accounts from `npm run seed:local`.
// Dallas is opened for this run and closed again afterwards.

const admin = { phone: "5555550126", code: "101126", name: "Alex Admin" };
const georgiaDriver = { phone: "5555550124", code: "101124", name: "Pat Driver" };
const applicant = { phone: "5555550199", code: "101199", name: "Riley Driver" };
const customer = { phone: "5555550188", code: "101188", name: "Nova Customer" };
const dallasJob = "c1850000-0000-4000-8000-0000000000e1";
const georgiaJob = "01880000-0000-4000-8000-000000000001";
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

// Unlocking allows recruitment only. reset() relocks, which revokes every stage.
const unlock = () => sql(`select public.set_market_activation_lock('dallas-fort-worth', false, 'Local browser test only');`);
const authorize = (stage: "driver_approval" | "customer_requests" | "paid_bookings") =>
  sql(`select public.set_market_stage_authorization('dallas-fort-worth', '${stage}', true, 'Local browser test only');`);

async function signIn(browser: Browser, person: { phone: string; code: string; name: string }, next: string, landing?: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  if (landing) {
    await page.goto(landing);
    await page.getByRole("button", { name: "Allow optional cookies" }).click();
    await expect.poll(() => sql(`select count(*) from public.lead_visits where first_utm_campaign = 'dfw_localtest' and campaign_market_id = ${dfw}`)).toBe("1");
  }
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

async function submit(page: Page, scope: Locator | Page, button: string, error?: RegExp) {
  await scope.getByRole("button", { name: button, exact: true }).click();
  if (error) await expect(page.getByRole("main").getByRole("alert")).toContainText(error);
  else await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await page.goto(page.url().split(/[?#]/)[0]);
}

async function open(scope: Locator | Page, title: string | RegExp): Promise<Locator> {
  const fold = scope.locator("details").filter({ hasText: title }).last();
  await fold.locator("summary").click();
  return fold;
}

async function approveCredential(page: Page, scope: Locator, label: string) {
  const fold = await open(scope, `${label}:`);
  await fold.getByLabel("Decision").selectOption("approved");
  if (label === "Driver license") await fold.getByLabel(/Issuing state/).fill("GA");
  if (label === "Insurance") {
    await fold.getByLabel("Covers commercial delivery").check();
    await fold.getByLabel("Covers work in Dallas-Fort Worth").check();
  }
  await fold.getByLabel("What you verified").fill("Checked in local test");
  await submit(page, fold, `Save ${label.toLowerCase()}`);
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

test("Dallas recruitment, approval, clearance, and isolation work through the app", async ({ browser }) => {
  test.setTimeout(600_000);

  // Seeded state: Georgia looks the same and Dallas is closed.
  const driver = await signIn(browser, georgiaDriver, "/driver");
  await expect(driver.getByRole("heading", { name: /All Georgia Requests/ })).toBeVisible();
  await driver.goto("/driver/profile");
  await expect(driver.getByLabel("Search a Georgia address")).toBeVisible();
  await expect(driver.getByRole("heading", { name: "Where I can drive" })).toHaveCount(0);
  await driver.goto("/admin/markets");
  await expect(driver).not.toHaveURL(/\/admin\/markets/);

  const boss = await signIn(browser, admin, "/admin");
  await boss.getByRole("link", { name: "Markets", exact: true }).filter({ visible: true }).first().click();
  const ga = boss.getByRole("region", { name: "Georgia" });
  const tx = boss.getByRole("region", { name: "Dallas-Fort Worth" });
  await expect(ga.getByLabel("New paid bookings open")).toBeChecked();
  await expect(ga.getByText("952")).toBeVisible();
  await expect(tx.getByText(/Locked\. Driver recruitment/)).toBeVisible();
  await expect(tx.getByLabel("Driver recruitment open")).toHaveCount(0);
  unlock();
  await boss.reload();
  await expect(tx.getByLabel("Driver recruitment open")).not.toBeChecked();
  await expect(tx.getByLabel("New customer requests open")).toBeDisabled();
  await expect(tx.getByLabel("New paid bookings open")).toBeDisabled();

  // Even with the owner's authorization, paid bookings need clearance.
  authorize("paid_bookings");
  await boss.reload();
  await tx.getByLabel("New paid bookings open").check();
  await submit(boss, tx, "Save Dallas-Fort Worth activation", /clearance/);
  await tx.getByLabel("Driver recruitment open").check();
  await submit(boss, tx, "Save Dallas-Fort Worth activation");
  await expect(tx.getByLabel("New customer requests open")).not.toBeChecked();

  // An existing Georgia driver asks to join.
  await driver.goto("/driver/profile");
  await driver.getByRole("button", { name: "Ask to drive in Dallas-Fort Worth" }).click();
  await expect(driver.getByText("Request sent.")).toBeVisible();
  await expect(driver.getByText("Waiting for review", { exact: true })).toBeVisible();

  // A new Dallas applicant applies.
  const fresh = await signIn(browser, applicant, "/driver/onboarding", "/?utm_source=facebook&utm_campaign=dfw_localtest&campaign_id=12345");
  lane.push(...rows(`select id from public.profiles where is_test and id = '${userId(applicant)}'`));
  setLane(false);
  await fresh.waitForFunction(() => Object.keys(document.querySelector("#fullName") ?? {}).some((key) => key.startsWith("__react")));
  await fresh.getByLabel("Your name").fill(applicant.name);
  await fresh.getByLabel("Email address").fill("riley.driver@pickuply.test");
  // Stands in for a Google match outside the Dallas ZIP codes.
  await fresh.route("**/api/places/suggest?*", (route) =>
    route.fulfill({ json: { suggestions: [{ label: "1520 K Ave, Plano, TX", line1: "", city: "", zip: "", lat: null, lng: null, placeId: "plano" }] } }));
  await fresh.route("**/api/places/details?*", (route) => route.fulfill({ json: { place: null, unsupported: true } }));
  await fresh.getByLabel("Search for an address").fill("1520 K Ave");
  await fresh.getByRole("button", { name: "1520 K Ave, Plano, TX" }).click();
  await expect(fresh.getByText("Pickuply is not recruiting drivers in that area yet.")).toBeVisible();
  await fresh.unrouteAll();
  await fresh.getByLabel("Search for an address").fill("75201");
  await expect(fresh.getByRole("button", { name: "Dallas, 75201" })).toBeVisible();
  await fresh.getByLabel("Search for an address").fill("");
  const home = fresh.getByRole("group", { name: "Home address" });
  await home.getByLabel("Street").fill("10 Test Street");
  await home.getByLabel("ZIP").fill("30132");
  await expect(home.getByLabel("City")).toHaveValue("Dallas");
  await expect(home.getByLabel("State")).toHaveValue("Georgia");
  await home.getByLabel("ZIP").fill("75201");
  await expect(home.getByLabel("State")).toHaveValue("Texas");
  await expect(home.getByLabel("City")).toHaveValue("Dallas");
  await fresh.locator("#coverage-city").fill("Irv");
  await fresh.locator("#coverage-city-results").getByRole("button", { name: "Irving", exact: true }).click();
  await expect(fresh.getByRole("button", { name: "Irving · Remove" })).toBeVisible();
  await fresh.locator("#vehicleType").selectOption("pickup");
  await fresh.getByRole("radio", { name: "Light load" }).check();
  await fresh.locator("#licenseExpires").fill("2028-12-31");
  await fresh.locator("#profilePhoto-library").setInputFiles({ name: "profile.png", mimeType: "image/png", buffer: png });
  await fresh.locator("#licensePhoto-library").setInputFiles({ name: "license.png", mimeType: "image/png", buffer: png });
  await fresh.getByRole("checkbox", { name: "Pickuply can contact me about this application." }).check();
  await fresh.getByRole("checkbox", { name: /Pickuply Driver Terms/ }).check();
  await expect(fresh.getByText("Required photos and terms are ready.")).toBeVisible();
  await home.getByLabel("ZIP").fill("75074");
  await expect(home.getByLabel("State")).toHaveValue("");
  await expect(home.getByText("Pickuply doesn't serve that ZIP code.")).toBeVisible();
  await fresh.getByRole("button", { name: "Submit application" }).click();
  await expect(fresh.getByRole("main").getByRole("alert")).toContainText("Pickuply doesn't serve that ZIP code.");
  await home.getByLabel("ZIP").fill("75201");
  await expect(home.getByLabel("State")).toHaveValue("Texas");
  await expect(fresh.getByRole("button", { name: "Irving · Remove" })).toBeVisible();
  await fresh.getByRole("button", { name: "Submit application" }).click();
  await fresh.waitForURL(/\/driver\?saved=applied/);
  await expect(fresh.getByRole("heading", { name: "Application submitted" })).toBeVisible();
  await expect(fresh.getByText(/join our driver network in Dallas/)).toBeVisible();
  await expect(fresh.getByRole("switch")).toHaveCount(0);
  expect(sql(`select utm_campaign || ' ' || meta_campaign_id from public.driver_attribution where driver_id = '${userId(applicant)}' and campaign_market_id = ${dfw}`)).toBe("dfw_localtest 12345");
  await fresh.goto("/driver/ready/insurance");
  await expect(fresh.getByText(/insurance must cover commercial delivery/)).toBeVisible();
  await fresh.waitForFunction(() => Object.keys(document.querySelector("#insurance-expires") ?? {}).some((key) => key.startsWith("__react")));
  await fresh.locator("#insurance-photo-library").setInputFiles({ name: "insurance.png", mimeType: "image/png", buffer: png });
  await fresh.locator("#insurance-expires").fill("2028-12-31");
  await expect(fresh.locator('input[name="path"]')).not.toHaveValue("");
  await fresh.getByRole("button", { name: "Save insurance" }).click();
  await expect(fresh).toHaveURL(/\/driver\?saved=insurance/);

  // The admin reviews credentials before approving.
  const group = boss.getByRole("group", { name: "Dallas-Fort Worth" });
  await boss.goto(`/admin/drivers/${userId(applicant)}`);
  await submit(boss, boss, "Approve driver", /owner's authorization/);
  authorize("driver_approval");
  await boss.reload();
  await submit(boss, boss, "Approve driver", /required credential/);
  for (const label of ["Driver license", "Insurance", "Vehicle"]) await approveCredential(boss, group, label);
  await expect(group.getByText("All required credentials are current.")).toBeVisible();
  await boss.getByRole("button", { name: "Approve driver" }).click();
  await expect(boss.getByText(/active · role driver/)).toBeVisible();
  await expect(group.locator("p").filter({ hasText: /^Approved$/ })).toBeVisible();
  await fresh.goto("/driver");
  await expect(fresh.getByRole("heading", { name: "Approved for Dallas" })).toBeVisible();

  await boss.goto(`/admin/drivers/${userId(georgiaDriver)}`);
  await submit(boss, group, "Save membership", /required credential/);
  for (const label of ["Driver license", "Insurance", "Vehicle"]) await approveCredential(boss, group, label);
  await submit(boss, group, "Save membership");
  await driver.goto("/driver");
  await expect(driver.getByRole("heading", { name: /All Georgia and Dallas-Fort Worth Requests/ })).toBeVisible();
  // A newly approved second area asks the driver to choose coverage there.
  const prompt = driver.getByRole("region", { name: /^Finish setting up Dallas/ });
  await expect(prompt).toContainText(/won't get matched jobs or job alerts/);
  await prompt.getByRole("link", { name: /^Choose where to work in Dallas/ }).click();
  await expect(driver).toHaveURL(/\/driver\/areas#coverage-/);
  await expect(prompt).toBeVisible();
  // Georgia is the home area and comes first. The second area has its own choices.
  await driver.locator("#coverage-city").fill("Austell");
  await expect(driver.getByRole("button", { name: /^Austell( · Remove)?$/ })).toHaveCount(1);
  await driver.locator("#coverage-city").fill("Irving");
  await expect(driver.getByText("No cities found in Georgia.")).toBeVisible();
  await driver.locator("#coverage-city-2").fill("Irving");
  await expect(driver.locator("#coverage-city-2-results").getByRole("button", { name: "Irving", exact: true })).toHaveCount(1);

  // Clearance, configuration, and paid activation.
  await boss.goto("/admin/markets");
  for (const label of ["Campaign visits", "Applications from campaigns", "Approved from campaigns"]) {
    await expect(tx.getByLabel("Dallas-Fort Worth recruitment").locator("div").filter({ hasText: label }).locator("dd")).toHaveText("1");
  }
  let fold = await open(tx, "Record a review");
  await fold.getByLabel("Legal and regulatory review").selectOption("approved");
  await fold.getByLabel(/Legal document reference/).fill("LOCAL-TEST-LEGAL");
  await fold.getByLabel("Insurance review").selectOption("approved");
  await fold.getByLabel(/Insurance document reference/).fill("LOCAL-TEST-POLICY");
  await fold.getByLabel("Valid through (optional)").fill("2028-12-31");
  await fold.getByLabel(/Review notes/).fill("Local browser test only");
  await submit(boss, fold, "Record review");
  await expect(tx.getByText("Cleared", { exact: true })).toBeVisible();
  fold = await open(tx, "Add a ZIP code");
  await fold.getByLabel("ZIP code").fill("76102");
  await fold.getByLabel("City").fill("Fort Worth");
  await fold.getByLabel("Latitude").fill("32.75");
  await fold.getByLabel("Longitude").fill("-97.33");
  await submit(boss, fold, "Add ZIP code");
  await expect(tx.getByText("91", { exact: true })).toBeVisible();
  fold = await open(tx, "Change extra credentials");
  await fold.getByLabel("New credential name").fill("Test permit");
  await submit(boss, fold, "Add credential");
  await expect(tx.getByText("Test permit: optional")).toBeVisible();
  authorize("customer_requests");
  await boss.reload();
  await tx.getByLabel("New customer requests open").check();
  await tx.getByLabel("New paid bookings open").check();
  await submit(boss, tx, "Save Dallas-Fort Worth activation");

  sql(`insert into public.jobs (id, customer_id, service, status, pickup_area, dropoff_area, description, pieces, size,
    item_value_cents, stairs_pickup, stairs_dropoff, elevator, help_loading, preferred_date, pricing_method, offer_cents)
    values ('${dallasJob}', '${userId(customer)}', 'delivery', 'open', 'Dallas, 75201', 'Irving, 75060', 'Local test chair',
    1, 'medium', 0, 0, 0, false, false, 'asap', 'fixed', 5000);`);

  await fresh.goto("/driver");
  await expect(fresh.getByRole("heading", { name: /All Dallas-Fort Worth Requests/ })).toBeVisible();
  await expect(fresh.getByText("Dallas, 75201").first()).toBeVisible();
  await expect(fresh.getByText("Austell, 30106")).toHaveCount(0);

  // Pausing one market leaves Georgia alone.
  await boss.goto(`/admin/drivers/${userId(georgiaDriver)}`);
  await group.getByLabel("Membership").selectOption("paused");
  await group.getByLabel(/Note/).fill("Paused in local test");
  await submit(boss, group, "Save membership");
  await driver.goto("/driver/profile");
  await expect(driver.getByText("Paused in local test")).toBeVisible();
  await driver.goto("/driver");
  await expect(driver.getByText("Austell, 30106").first()).toBeVisible();
  await expect(driver.getByText("Dallas, 75201")).toHaveCount(0);

  // Customer pages show the market's clock.
  const buyer = await signIn(browser, customer, "/account/jobs");
  await expect(buyer.getByText("Dallas, 75201").first()).toBeVisible();
  await buyer.goto(`/jobs/${dallasJob}`);
  await expect(buyer.getByText("Dallas, 75201").first()).toBeVisible();
  await buyer.goto(`/jobs/${georgiaJob}`);
  await expect(buyer.getByText("Austell, 30106").first()).toBeVisible();

  await boss.goto("/admin/markets");
  fold = await open(tx, "Revoke clearance");
  await fold.getByLabel("Reason").fill("Local test done");
  await submit(boss, fold, "Revoke clearance");
  await expect(tx.getByText("Revoked", { exact: true })).toBeVisible();
  await expect(tx.getByLabel("New paid bookings open")).not.toBeChecked();
  await expect(ga.getByLabel("New paid bookings open")).toBeChecked();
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
  await page.getByRole("textbox", { name: "Your price" }).fill("60");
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

test("customer requests and checkout follow the market", async ({ browser }) => {
  test.setTimeout(300_000);
  reset();
  const buyer = await signIn(browser, customer, "/request");
  await startRequest(buyer, "closed", "75201", "75060");
  await sendRequest(buyer);
  await expect(buyer.getByText("Pickuply is not taking requests in that area yet.")).toBeVisible();
  expect(savedMarket("closed")).toBe("");

  await buyer.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await startRequest(buyer, "georgia", "30106", "30126");
  await sendRequest(buyer);
  await expect(buyer.getByRole("heading", { name: "Request sent" })).toBeVisible();
  expect(savedMarket("georgia")).toBe("georgia");

  unlock();
  authorize("customer_requests");
  sql(`update public.markets set requests_open = true where id = ${dfw};`);
  await startRequest(buyer, "mixed", "75201", "30126");
  // 00:30 in Georgia is still the day before in Dallas.
  await buyer.clock.setFixedTime(new Date("2027-03-14T05:30:00Z"));
  await buyer.getByRole("radio", { name: "Choose a date" }).check();
  await expect(buyer.locator('[name="chosenDate"]')).toHaveAttribute("min", "2027-03-13");
  await buyer.clock.setFixedTime(new Date());
  await sendRequest(buyer);
  await expect(buyer.getByText("Pickup and drop-off must be in the same service area.")).toBeVisible();

  await buyer.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await startRequest(buyer, "dallas", "75201", "75060");
  await sendRequest(buyer);
  await expect(buyer.getByRole("heading", { name: "Request sent" })).toBeVisible();
  expect(savedMarket("dallas")).toBe("dallas-fort-worth");

  const job = sql(`select id from public.jobs where description = 'Market flow test georgia'`);
  actAs(userId(georgiaDriver), `select public.submit_offer('${job}', 'accept', null, '')`);
  sql(`update public.markets set paid_bookings_open = false where slug = 'georgia';`);
  await buyer.goto(`/jobs/${job}`);
  await buyer.getByRole("button", { name: /continue to payment/ }).click();
  await expect(buyer.getByText("New bookings are paused in this area.").first()).toBeVisible();

  sql(`update public.markets set paid_bookings_open = true where slug = 'georgia';`);
  actAs(userId(customer), `select public.choose_offer((select id from public.job_offers where job_id = '${job}'))`);
  sql(`update public.markets set paid_bookings_open = false where slug = 'georgia';`);
  await buyer.goto(`/jobs/${job}`);
  await buyer.locator(`form:has(input[name="jobId"]) button[type="submit"]`).first().click();
  await expect(buyer.getByText("New bookings are paused in this area.").first()).toBeVisible();
});
