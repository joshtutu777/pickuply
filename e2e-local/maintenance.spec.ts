import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

// Isolated local database only: node scripts/isolated-db.mjs e2e maintenance.spec
// Needs the accounts from `node scripts/isolated-db.mjs seed`.
// Set PICKUPLY_SCREENSHOTS to a folder to save screenshots.

const dbContainer = process.env.PICKUPLY_DB_CONTAINER ?? "";
const apiUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
const shots = process.env.PICKUPLY_SCREENSHOTS ?? "";

type Person = { phone: string; code: string; name: string };
const admin = { phone: "5555550126", code: "101126", name: "Alex Admin" };
const pat = { phone: "5555550124", code: "101124", name: "Pat Driver" };
const bea = { phone: "5555550125", code: "101125", name: "Bea Driver" };
const nova = { phone: "5555550188", code: "101188", name: "Nova Customer" };
const robin = { phone: "5555550177", code: "101177", name: "Robin Returning" };
const riley = { phone: "5555550199", code: "101199", name: "Riley Driver" };
const everyone = [admin, pat, bea, nova, robin, riley];

const dfw = "(select id from public.markets where slug = 'dallas-fort-worth')";
const ga = "(select id from public.markets where slug = 'georgia')";
const desktop = { width: 1280, height: 900 };
const mobile = { width: 390, height: 844 };
const applyHref = "/login?next=/driver/onboarding&intent=driver";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

function sql(statement: string): string {
  return execFileSync("docker", ["exec", "-i", dbContainer, "psql", "-U", "postgres", "-d", "postgres", "-qtA", "-v", "ON_ERROR_STOP=1"],
    { encoding: "utf8", input: `set client_min_messages = warning;\n${statement}` }).trim();
}
const script = (name: string) => readFileSync(join(process.cwd(), "scripts", "sql", name), "utf8");
const userId = (person: Person) => sql(`select id from auth.users where phone in ('1${person.phone}', '+1${person.phone}')`);
const asUser = (id: string, statement: string) => `select set_config('request.jwt.claim.sub', '${id}', true);
  select set_config('request.jwt.claim.role', 'authenticated', true);
  select set_config('request.jwt.claims', '{"sub":"${id}","role":"authenticated"}', true);
  ${statement};
  select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', '', true), set_config('request.jwt.claims', '', true),
    set_config('pickuply.offer_chosen', '', true), set_config('pickuply.offer_priced', '', true), set_config('pickuply.driver_review', '', true);`;

const sessions = new Map<string, Page>();

async function visitor(browser: Browser, viewport = desktop): Promise<Page> {
  const context = await browser.newContext({ viewport });
  context.setDefaultTimeout(60_000);
  return context.newPage();
}

async function dismissCookies(page: Page) {
  const reject = page.getByRole("dialog").getByRole("button", { name: "Reject optional cookies" }).first();
  if (await reject.isVisible().catch(() => false)) await reject.click();
}

async function hydrated(page: Page, selector: string) {
  await page.waitForFunction((s) => Object.keys(document.querySelector(s) ?? {}).some((key) => key.startsWith("__react")), selector);
}

async function signIn(browser: Browser, person: Person): Promise<Page> {
  const known = sessions.get(person.phone);
  if (known) {
    await known.setViewportSize(desktop);
    return known;
  }
  sql("delete from public.rate_limit_events");
  const page = await visitor(browser);
  await page.goto("/login");
  await hydrated(page, "#phone");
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
  const reject = page.getByRole("button", { name: "Reject optional cookies" });
  await reject.waitFor({ timeout: 5000 }).catch(() => undefined);
  await dismissCookies(page);
  sessions.set(person.phone, page);
  return page;
}

async function shot(page: Page, name: string, focus?: Locator, mode: "top" | "center" | "tall" = "top") {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  const reject = page.getByRole("button", { name: "Reject optional cookies" }).first();
  if (name.startsWith("home-")) await reject.waitFor({ timeout: 3000 }).catch(() => undefined);
  await dismissCookies(page);
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  const size = page.viewportSize()!;
  // A taller viewport keeps the pinned header above the content.
  if (mode === "tall") await page.setViewportSize({ width: size.width, height: 1500 });
  if (focus && mode === "center") {
    await focus.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
  } else if (focus) {
    await focus.evaluate((node) => {
      const header = document.querySelector<HTMLElement>("[data-app-header]");
      const covered = header && getComputedStyle(header).position === "sticky" ? header.offsetHeight : 0;
      const scroller = document.querySelector<HTMLElement>("[data-app-scroll]");
      const inside = scroller && scroller.scrollHeight > scroller.clientHeight && getComputedStyle(scroller).overflowY !== "visible";
      (node as HTMLElement).style.scrollMarginTop = `${(inside ? 0 : covered) + 70}px`;
      node.scrollIntoView({ block: "start", behavior: "instant" });
    });
  }
  await page.screenshot({ path: join(shots, `${name}.png`) });
  if (mode === "tall") await page.setViewportSize(size);
}

/** The access token from the browser's Supabase cookie, as a determined user could read it. */
async function token(page: Page): Promise<string> {
  const cookies = (await page.context().cookies()).filter((c) => /^sb-.*-auth-token(\.\d+)?$/.test(c.name)).sort((a, b) => a.name.localeCompare(b.name));
  const raw = decodeURIComponent(cookies.map((c) => c.value).join(""));
  const json = raw.startsWith("base64-") ? Buffer.from(raw.slice(7), "base64url").toString("utf8") : raw;
  return (JSON.parse(json) as { access_token: string }).access_token;
}

async function rest(page: Page | null, path: string, body?: unknown, method?: string): Promise<{ status: number; text: string; rows: unknown[] }> {
  const bearer = page ? await token(page) : anonKey;
  const response = await fetch(`${apiUrl}/rest/v1/${path}`, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: { apikey: anonKey, authorization: `Bearer ${bearer}`, "content-type": "application/json", prefer: "return=representation" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const parsed: unknown = text ? JSON.parse(text) : null;
  return { status: response.status, text, rows: response.ok && Array.isArray(parsed) ? parsed : [] };
}

// Finished jobs stay in the local database, so each run uses new ids.
const run = randomUUID().slice(0, 8);
const jobId = (n: number) => `${run}-0000-4000-8000-00000000000${n}`;
const secretEmail = "private.buyer@example.com";
const secretPhone = "4045550147";
const leaksContact = (text: string) => text.includes(secretEmail) || /404\D{0,3}555\D?0147/.test(text);

function cleanUp() {
  sql(script("dallas-recruitment-rollback.sql"));
  sql(`delete from vault.secrets where name = 'phone_hmac_secret';
    delete from public.driver_market_coverage;
    delete from public.driver_market_credentials where market_id = ${dfw};
    delete from public.driver_market_history where market_id = ${dfw};
    delete from public.driver_markets where market_id = ${dfw};
    create temp table gone as select id from auth.users where phone in ('1${riley.phone}', '+1${riley.phone}');
    update public.profiles set role = 'customer' where id in (select id from gone);
    delete from public.vehicles where driver_id in (select id from gone);
    delete from public.driver_feed_filters where profile_id in (select id from gone);
    delete from public.driver_places where profile_id in (select id from gone);
    delete from public.drivers where profile_id in (select id from gone);`);
}

let lane: string[] = [];
function setLane(on: boolean) {
  if (lane.length === 0) return;
  sql(`begin; alter table public.profiles disable trigger user;
    update public.profiles set is_test = ${on} where id in (${lane.map((id) => `'${id}'`).join(",")});
    alter table public.profiles enable trigger user; commit;`);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  if (dbContainer !== "supabase_db_pickuply-markets" || apiUrl !== "http://127.0.0.1:55321") {
    throw new Error("Run this with: node scripts/isolated-db.mjs e2e maintenance.spec");
  }
  cleanUp();
  const phones = everyone.map((p) => `'1${p.phone}', '+1${p.phone}'`).join(",");
  lane = sql(`select id from public.profiles where is_test and id in (select id from auth.users where phone in (${phones}))`).split(/\s+/).filter(Boolean);
  setLane(false);
  sql(`update public.drivers set home_zip = '30096' where profile_id = '${userId(pat)}' and home_zip is null;`);
});

test.afterAll(async () => {
  for (const page of sessions.values()) await page.context().close();
  cleanUp();
  setLane(true);
});

// ------------------------------------------------------------------ privacy

function book(n: number) {
  const id = jobId(n);
  const payload = JSON.stringify({
    service: "delivery", description: `Maintenance test ${n}`, pieces: 1, size: "medium", item_value_cents: 0,
    stairs_pickup: 0, stairs_dropoff: 0, elevator: false, help_loading: false,
    preferred_date: "asap", time_window: null, pricing_method: "fixed", offer_cents: 5000,
    budget_min_cents: null, budget_max_cents: null, pickup_area: "Duluth, 30096", dropoff_area: "Atlanta, 30303",
    pickup_address: `${n}7 Quietwood Lane`, dropoff_address: `${n}8 Hiddenfern Court`, access_notes: "Side gate code 4411",
    customer_name: "Nova Customer", customer_phone: `+1${secretPhone}`, customer_email: secretEmail,
  });
  sql(`begin;
    ${asUser(userId(nova), `select public.create_customer_request('${id}', '${payload}')`)}
    ${asUser(userId(pat), `select public.submit_offer('${id}', 'accept', null, '')`)}
    ${asUser(userId(nova), `select public.choose_offer((select id from public.job_offers where job_id = '${id}')); select public.prepare_checkout('${id}')`)}
    select public.apply_authorization('${id}', 'pi_maint${run}${n}', 'ch_maint${run}${n}', now() + interval '7 days', '${userId(pat)}');
    update public.jobs set notes = 'Hiddennote ${n}', admin_note = 'Hiddenadmin ${n}', store_order_number = 'Hiddenorder${n}',
      stripe_payment_intent_id = 'pi_maint${run}${n}' where id = '${id}';
    commit;`);
}

const leaksPrivate = (text: string) => /Hiddennote|Hiddenadmin|Hiddenorder|pi_maint|ch_maint|pi_tipmaint/.test(text);


async function storage(page: Page, path: string, upload?: Buffer) {
  const response = await fetch(`${apiUrl}/storage/v1/object/${upload ? "" : "sign/"}job-photos/${path}`, {
    method: "POST",
    headers: { apikey: anonKey, authorization: `Bearer ${await token(page)}`, "content-type": upload ? "image/jpeg" : "application/json" },
    body: upload ? new Uint8Array(upload) : JSON.stringify({ expiresIn: 60 }),
  });
  return response.ok;
}
const proofPath = (n: number) => `${jobId(n)}/pickup/${jobId(8)}.jpg`;
const reportPath = (n: number) => `${jobId(n)}/report/${jobId(7)}.jpg`;

/** Job record, photos, and conversation as the assigned driver. */
async function expectDriverRecord(page: Page, n: number, open: boolean) {
  const id = jobId(n);
  expect((await rest(page, `jobs?id=eq.${id}&select=*`)).rows, "direct jobs").toHaveLength(0);
  expect((await rest(page, `job_tips?job_id=eq.${id}&select=*`)).rows, "direct job_tips").toHaveLength(0);
  expect(leaksPrivate((await rest(page, `job_offers?job_id=eq.${id}&select=id,jobs(*)`)).text)).toBe(false);
  const record = await rest(page, "rpc/driver_jobs", { target_job: id });
  expect(record.rows).toHaveLength(1);
  expect((record.rows[0] as { access_open: boolean }).access_open).toBe(open);
  expect(leaksPrivate(record.text)).toBe(false);
  expect((await rest(page, `job_photos?job_id=eq.${id}&stage=eq.pickup`)).rows.length).toBe(open ? 1 : 0);
  expect(await storage(page, proofPath(n)), "proof file").toBe(open);
  expect(await storage(page, reportPath(n)), "customer report file").toBe(false);
  const thread = sql(`select id from public.message_threads where job_id = '${id}'`);
  expect((await rest(page, "rpc/thread_messages", { target_thread: thread })).rows.length > 0).toBe(open);
  expect((await (await page.request.get(`/api/messages/${thread}`)).text()).includes("Park by the oak")).toBe(open);
}

async function seedMedia(n: number, driver: Page, buyer: Page) {
  expect(await storage(driver, proofPath(n), png)).toBe(true);
  expect(await storage(buyer, reportPath(n), png)).toBe(true);
  sql(`begin; ${asUser(userId(nova), `select public.post_message(public.job_thread('${jobId(n)}'), 'Park by the oak')`)} commit;`);
}

function finish(n: number) {
  const id = jobId(n);
  sql(`begin;
    select set_config('pickuply.record_proof', 'yes', true);
    insert into public.job_photos (job_id, stage, storage_path, uploaded_by) values
      ('${id}', 'pickup', '${id}/pickup/${jobId(8)}.jpg', '${userId(pat)}'),
      ('${id}', 'dropoff', '${id}/dropoff/${jobId(9)}.jpg', '${userId(pat)}');
    select set_config('pickuply.record_proof', '', true);
    ${asUser(userId(pat), `select public.advance_job('${id}', s) from unnest(array['en_route', 'arrived', 'item_check', 'at_dropoff', 'delivered']) s`)}
    ${asUser(userId(nova), `select public.confirm_delivery('${id}')`)}
    select public.record_capture('${id}', (select price_cents from public.jobs where id = '${id}'), 'full', 180);
    select public.post_driver_earnings('${id}', now());
    commit;`);
}

const age = (n: number) => sql(`update public.jobs set completed_at = completed_at - interval '25 hours' where id = '${jobId(n)}' and completed_at is not null;
  update public.job_events set created_at = created_at - interval '25 hours' where job_id = '${jobId(n)}';
  update public.job_disputes set opened_at = opened_at - interval '25 hours' where job_id = '${jobId(n)}';`);

async function expectAccess(page: Page | null, n: number, want: { contact: boolean; details: boolean }) {
  const id = jobId(n);
  const direct = await rest(page, `job_private?job_id=eq.${id}&select=*`);
  expect(direct.rows.length, "direct job_private").toBe(want.contact ? 1 : 0);
  expect(leaksContact(direct.text)).toBe(want.contact);
  const embedded = await rest(page, `jobs?id=eq.${id}&select=id,job_private(*)`);
  expect(leaksContact(embedded.text), "embedded job_private").toBe(want.contact);
  const details = await rest(page, "rpc/driver_job_details", { target_job: id });
  expect(details.rows.length, "driver_job_details").toBe(want.details ? 1 : 0);
  expect(leaksContact(details.text)).toBe(false);
  for (const [path, body] of [
    [`job_events?job_id=eq.${id}&select=*`], [`job_reports?job_id=eq.${id}&select=*`], [`notifications?select=*`],
    ["rpc/driver_job_timeline", { target_job: id }], ["rpc/my_inbox", {}], ["rpc/driver_job_feed", {}],
  ] as [string, unknown?][]) {
    expect(leaksContact((await rest(page, path, body)).text), path).toBe(false);
  }
}

async function pageText(page: Page, path: string) {
  const response = await page.request.get(path);
  const html = await response.text();
  const rsc = await (await page.request.get(path, { headers: { rsc: "1" } })).text();
  return html + rsc;
}

test("customer contact stays private for every role", async ({ browser }) => {
  test.setTimeout(420_000);
  const driver = await signIn(browser, pat);
  const other = await signIn(browser, bea);
  const buyer = await signIn(browser, nova);
  const stranger = await signIn(browser, robin);
  const boss = await signIn(browser, admin);
  const guest = await visitor(browser);
  for (const n of [1, 2, 3, 4]) book(n);
  const thread = sql(`begin; ${asUser(userId(pat), `select 'T=' || public.job_thread('${jobId(1)}')`)} commit;`).match(/T=([0-9a-f-]{36})/)![1];
  sql(`begin; ${asUser(userId(nova), `select public.post_message('${thread}', 'See you soon')`)} commit;`);

  // Active booking.
  await expectAccess(driver, 1, { contact: false, details: true });
  await expectAccess(other, 1, { contact: false, details: false });
  await expectAccess(stranger, 1, { contact: false, details: false });
  await expectAccess(null, 1, { contact: false, details: false });
  await expectAccess(buyer, 1, { contact: true, details: false });
  await expectAccess(boss, 1, { contact: true, details: false });
  expect((await rest(driver, `jobs?id=eq.${jobId(1)}&select=*`)).rows).toHaveLength(0);
  expect((await rest(driver, "rpc/driver_jobs", { target_job: jobId(1) })).rows).toHaveLength(1);
  expect((await rest(other, "rpc/driver_jobs", { target_job: jobId(1) })).rows).toHaveLength(0);
  expect(leaksPrivate((await rest(buyer, `jobs?id=eq.${jobId(1)}&select=*`)).text)).toBe(true);
  expect((await rest(driver, `profiles?id=eq.${userId(nova)}&select=phone`)).rows).toHaveLength(0);
  expect((await rest(buyer, `profiles?id=eq.${userId(pat)}&select=phone`)).rows).toHaveLength(0);
  expect((await rest(driver, `profiles?id=eq.${userId(pat)}`, { phone: "+14045550000" }, "PATCH")).status).toBe(403);

  const routes = [`/jobs/${jobId(1)}`, `/driver/jobs/${jobId(1)}`, `/admin/requests/${jobId(1)}`, `/api/messages/${thread}`, `/help?job=${jobId(1)}`];
  for (const page of [driver, other, stranger, guest]) {
    for (const route of routes) {
      const text = await pageText(page, route);
      expect(leaksContact(text), route).toBe(false);
      expect(leaksPrivate(text), route).toBe(false);
      if (page !== driver) expect(text.includes("Quietwood"), route).toBe(false);
    }
  }
  expect(await (await driver.request.get(`/api/messages/${thread}`)).text()).toContain("See you soon");
  expect(await (await other.request.get(`/api/messages/${thread}`)).text()).not.toContain("See you soon");

  await driver.goto(`/jobs/${jobId(1)}`);
  await expect(driver).toHaveURL(new RegExp(`/driver/jobs/${jobId(1)}`));
  await expect(driver.getByText("17 Quietwood Lane")).toBeVisible();
  await expect(driver.getByText("See you soon").first()).toBeVisible();
  await shot(driver, "privacy-active-driver");
  // The open page follows a status change.
  sql(`begin; ${asUser(userId(pat), `select public.advance_job('${jobId(1)}', 'en_route')`)} commit;`);
  await expect(driver.getByText("Payment secured")).toHaveCount(0, { timeout: 60_000 });
  await buyer.goto(`/jobs/${jobId(1)}`);
  await expect(buyer.getByText("17 Quietwood Lane").first()).toBeAttached();
  await boss.goto(`/admin/requests/${jobId(1)}`);
  await expect(boss.getByText(secretEmail).first()).toBeAttached();

  // Just completed, and more than 24 hours later.
  await seedMedia(2, driver, buyer);
  await seedMedia(3, driver, buyer);
  finish(2);
  finish(3);
  sql(`begin; ${asUser(userId(nova), `select public.begin_tip('${jobId(3)}', 500)`)}
    select set_config('request.jwt.claim.role', 'service_role', true), set_config('request.jwt.claims', '{"role":"service_role"}', true);
    select public.confirm_tip_payment((select id from public.job_tips where job_id = '${jobId(3)}'), 'pi_tipmaint${run}', 'ch_tipmaint${run}', 45, false, now());
    commit;`);
  age(3);
  await expectDriverRecord(driver, 2, true);
  await expectDriverRecord(driver, 3, false);
  expect(await storage(buyer, proofPath(3))).toBe(true);
  expect(await storage(boss, reportPath(3))).toBe(true);
  await expectAccess(driver, 2, { contact: false, details: true });
  await driver.goto(`/driver/jobs/${jobId(2)}`);
  await expect(driver.getByText("27 Quietwood Lane")).toBeVisible();
  await expect(driver.getByText(/These details are hidden after/)).toBeVisible();
  await expectAccess(driver, 3, { contact: false, details: false });
  await expectAccess(buyer, 3, { contact: true, details: false });
  await expectAccess(boss, 3, { contact: true, details: false });
  const expired = await pageText(driver, `/driver/jobs/${jobId(3)}`);
  expect(expired).not.toContain("Quietwood");
  expect(leaksPrivate(expired)).toBe(false);
  expect(await pageText(driver, "/driver/jobs")).toContain(`/driver/jobs/${jobId(3)}`);
  expect(await pageText(driver, "/contact")).toContain(jobId(3));
  await driver.goto(`/driver/jobs/${jobId(3)}`);
  await expect(driver.getByText(/If you need something from this job/)).toBeVisible();
  await expect(driver.getByText("Earnings for this job $42.50")).toBeVisible();
  await expect(driver.getByText("Tip $5", { exact: true })).toBeVisible();
  await driver.locator("summary", { hasText: "Photos" }).click();
  await expect(driver.getByText(/pickup proof saved/)).toBeVisible();
  await driver.locator("summary", { hasText: "Messages" }).click();
  await expect(driver.getByText(/Messages with the customer are hidden now/)).toBeVisible();
  await shot(driver, "privacy-expired-history", driver.getByText("Earnings for this job $42.50"));
  // A late report can still carry the driver's own photo.
  expect(await storage(driver, `${jobId(3)}/report/${jobId(6)}.jpg`, png)).toBe(true);
  expect((await rest(driver, "job_photos", { job_id: jobId(3), stage: "report", storage_path: `${jobId(3)}/report/${jobId(6)}.jpg`, uploaded_by: userId(pat) })).status).toBe(201);
  await buyer.goto(`/jobs/${jobId(3)}`);
  await expect(buyer.getByText("37 Quietwood Lane").first()).toBeAttached();

  // Dispute.
  sql(`begin; ${asUser(userId(nova), `select public.file_job_report('${jobId(4)}', 'late', 'Private complaint text', 'note')`)} commit;`);
  await expectAccess(driver, 4, { contact: false, details: true });
  expect((await rest(driver, `job_reports?job_id=eq.${jobId(4)}`)).rows).toHaveLength(0);
  age(4);
  await expectAccess(driver, 4, { contact: false, details: false });
  await expectAccess(boss, 4, { contact: true, details: false });
  await driver.goto(`/driver/jobs/${jobId(4)}`);
  await expect(driver.getByText(/Pickuply support can share what you need/)).toBeVisible();
  await shot(driver, "privacy-expired-dispute");
  await driver.getByRole("link", { name: "Contact support" }).first().click();
  await expect(driver).toHaveURL(new RegExp(`/help\\?job=${jobId(4)}`));
  await expect(driver.locator("#support")).toBeVisible();
  await expect(driver.getByText(/Choose the job this report is about/)).toHaveCount(0);
  await boss.goto(`/admin/requests/${jobId(4)}`);
  await expect(boss.getByText(secretEmail).first()).toBeAttached();
  await guest.context().close();
});

// ------------------------------------------------------------------ terms

test("an existing driver accepts the current terms once", async ({ browser }) => {
  const id = userId(bea);
  sql(`insert into public.driver_terms_acceptances (driver_id, version, accepted_at, source, version_confirmed)
    select profile_id, 'driver-terms-v1', now() - interval '30 days', 'backfill', false from public.drivers where profile_id = '${id}'
    on conflict do nothing;
    update public.drivers set terms_version = 'driver-terms-v1',
      terms_accepted_at = (select accepted_at from public.driver_terms_acceptances where driver_id = '${id}' and version = 'driver-terms-v1')
    where profile_id = '${id}';`);
  const history = () => sql(`select accepted_at from public.driver_terms_acceptances where driver_id = '${id}' and version = 'driver-terms-v1'`);
  const before = history();
  const driver = await signIn(browser, bea);
  await driver.goto("/terms/driver");
  await expect(driver.getByText("Version driver-terms-v2.")).toBeVisible();
  expect((await rest(driver, "driver_terms_versions?status=eq.draft")).rows).toHaveLength(0);

  await driver.goto("/driver");
  const accept = driver.getByRole("button", { name: "Review and accept the updated Driver Terms" });
  await expect(driver.locator('input[name="termsVersion"]')).toHaveValue("driver-terms-v2");
  expect((await rest(driver, "rpc/accept_driver_terms", { shown_version: "driver-terms-v3" })).status).toBe(400);
  await driver.goto("/driver?error=terms-changed");
  await expect(driver.getByRole("alert").filter({ hasText: /Driver Terms/ })).toBeVisible();
  expect(sql(`select terms_version from public.drivers where profile_id = '${id}'`)).toBe("driver-terms-v1");

  await accept.click();
  await expect(accept).toHaveCount(0);
  const current = () => sql(`select d.terms_version || ' ' || a.accepted_at || ' ' || a.source || ' ' || a.version_confirmed
    from public.drivers d join public.driver_terms_acceptances a on a.driver_id = d.profile_id and a.version = d.terms_version
    where d.profile_id = '${id}' and a.accepted_at = d.terms_accepted_at`);
  const accepted = current();
  expect(accepted).toMatch(/^driver-terms-v2 .* dashboard true$/);
  for (let i = 0; i < 2; i += 1) {
    await driver.goto("/driver");
    await expect(driver.getByRole("region", { name: "Availability" })).toBeVisible();
    await expect(accept).toHaveCount(0);
  }
  expect((await rest(driver, "rpc/accept_driver_terms", { shown_version: "driver-terms-v2" })).status).toBeLessThan(300);
  expect(current()).toBe(accepted);
  expect(history()).toBe(before);
});

// ------------------------------------------------------------------ registration and coverage

async function expectZip(page: Page, zip: string, city: string, state: string) {
  await page.locator("#home-zip").fill(zip);
  await expect(page.locator("#home-city")).toHaveValue(city);
  await expect(page.locator("#home-state")).toHaveValue(state);
}

async function expectBadZip(page: Page, zip: string, message: RegExp) {
  await page.locator("#home-zip").fill(zip);
  await page.locator("#home-zip").blur();
  await expect(page.locator("#home-zip-status")).toContainText(message);
  await expect(page.locator("#home-state")).toHaveValue("");
}

async function pick(page: Page, id: string, query: string, option: string) {
  await page.locator(`#${id}`).fill(query);
  await page.locator(`#${id}-results`).getByRole("button", { name: option, exact: true }).click();
  await expect(page.getByRole("button", { name: `${option.split(" ")[0]} · Remove` })).toBeVisible();
}

async function fillApplication(page: Page) {
  await page.getByLabel("Your name").fill(riley.name);
  await page.getByLabel("Email address").fill("riley.driver@pickuply.test");
  await page.locator("#home-street").fill("10 Test Street");
  await page.locator("#vehicleType").selectOption("pickup");
  await page.getByRole("radio", { name: "Light load" }).check();
  await page.locator("#licenseExpires").fill("2028-12-31");
  await page.locator("#profilePhoto-library").setInputFiles({ name: "profile.png", mimeType: "image/png", buffer: png });
  await page.locator("#licensePhoto-library").setInputFiles({ name: "license.png", mimeType: "image/png", buffer: png });
  await page.getByRole("checkbox", { name: "Pickuply can contact me about this application." }).check();
  await page.getByRole("checkbox", { name: /Pickuply Driver Terms/ }).check();
  await expect(page.getByText("Required photos and terms are ready.")).toBeVisible();
}

async function untilFresh(page: Page, path: string, text: string) {
  // The public pages cache market status briefly.
  await expect(async () => {
    await page.goto(path);
    await expect(page.getByText(text).first()).toBeVisible({ timeout: 4000 });
  }).toPass({ timeout: 90_000 });
}

test("Georgia registration, ZIP detection, and coverage", async ({ browser }) => {
  test.setTimeout(300_000);
  const guest = await visitor(browser);
  await guest.goto("/");
  await expect(guest.getByText("Early access · Serving Georgia")).toBeVisible();
  await expect(guest.getByText(/Coming soon to/)).toHaveCount(0);
  await shot(guest, "home-georgia-only");
  await guest.getByRole("link", { name: "Drive with us" }).first().click();
  await expect(guest).toHaveURL(/\/drive$/);
  await expect(guest.getByRole("heading", { name: "Earn with your truck, van, or SUV" })).toBeVisible();
  await expect(guest.getByRole("link", { name: "Get started" })).toHaveAttribute("href", applyHref);
  await shot(guest, "drive-georgia");
  await guest.context().close();

  const page = await signIn(browser, riley);
  const extra = sql(`select id from public.profiles where is_test and id = '${userId(riley)}'`);
  if (extra) { lane.push(extra); setLane(false); }
  await page.goto("/driver/onboarding");
  await hydrated(page, "#home-zip");
  const home = page.getByRole("group", { name: "Home address" });

  await expectBadZip(page, "303", /needs all 5 digits/);
  await expectBadZip(page, "30a03", /isn't a valid ZIP code/);
  await expectBadZip(page, "75201", /not recruiting drivers in that area yet/);
  await expectBadZip(page, "78701", /doesn't serve that ZIP code/);
  await shot(page, "zip-unsupported", home);
  await expectZip(page, "30303", "Atlanta", "Georgia");
  await expectZip(page, "30132", "Dallas", "Georgia");
  await shot(page, "zip-dallas-georgia", home);
  await expectZip(page, "30096", "Duluth", "Georgia");
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, "registration-georgia-desktop");

  // Google is unavailable in this stack, so manual entry carries the form.
  await page.locator("#home-search").fill("3167 Main Street");
  await page.route("**/api/places/suggest?*", (route) => route.fulfill({ status: 503, body: "" }));
  await page.locator("#home-search").fill("3167 Main Street Duluth");
  await expect(page.getByText(/Address search isn't available right now/)).toBeVisible();
  await page.unrouteAll();
  await page.locator("#home-search").fill("");
  await expect(page.locator("#home-city")).toHaveValue("Duluth");

  const coverage = page.locator("#coverage-whole").locator("xpath=ancestor::div[contains(@class,'space-y-4')][1]");
  await expect(page.getByLabel("All of Georgia")).toBeVisible();
  await page.locator("#coverage-radius").selectOption("50");
  await shot(page, "coverage-georgia-radius", coverage);
  await page.locator("#coverage-city").fill("Irving");
  await expect(page.getByText("No cities found in Georgia.")).toBeVisible();
  await page.locator("#coverage-city").fill("At");
  await expect(page.locator("#coverage-city-results").getByRole("button", { name: "Atlanta", exact: true })).toBeVisible();
  expect(await page.locator("#coverage-city-results button").count()).toBeLessThanOrEqual(8);
  await shot(page, "coverage-georgia-city", page.locator("#coverage-city").locator("xpath=.."));
  await pick(page, "coverage-city", "Atlanta", "Atlanta");
  await page.locator("#coverage-zip").fill("75201");
  await expect(page.getByText("No ZIP codes found in Georgia.")).toBeVisible();
  await page.locator("#coverage-zip").fill("3030");
  await shot(page, "coverage-georgia-zip", page.locator("#coverage-zip").locator("xpath=.."));
  await pick(page, "coverage-zip", "30303", "30303 · Atlanta");
  await page.locator("#coverage-whole").check();
  await expect(page.getByText(/Every job in the Georgia area/)).toBeVisible();
  await shot(page, "coverage-georgia-whole", coverage);
  await page.locator("#coverage-whole").uncheck();
  await page.setViewportSize(mobile);
  await shot(page, "registration-georgia-mobile", home);

  await fillApplication(page);
  await page.getByRole("button", { name: "Submit application" }).click();
  await page.waitForURL(/\/driver\?saved=applied/);
  const id = userId(riley);
  expect(sql(`select m.slug || ' ' || a.version || ' ' || a.source || ' ' || a.version_confirmed from public.drivers d
    join public.markets m on m.id = d.home_market_id join public.driver_terms_acceptances a on a.driver_id = d.profile_id
    where d.profile_id = '${id}'`)).toBe("georgia driver-terms-v2 application true");
  expect(sql(`select cities::text || zips::text || radius_miles from public.driver_feed_filters where profile_id = '${id}'`)).toBe("{Atlanta}{30303}50");
  await expect(page.getByRole("heading", { name: /All Georgia Requests/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Review and accept the updated Driver Terms" })).toHaveCount(0);
});

test("Dallas pre-launch messaging, registration, and safeguards", async ({ browser }) => {
  test.setTimeout(420_000);
  cleanUp();
  sql(script("dallas-recruitment-open.sql").replace("<REPLACE WITH WHO APPROVED AND WHY>", "I confirm the revised terms and recruitment-stage legal requirements were reviewed. Local browser test only"));
  sql(script("dallas-recruitment-verify.sql"));

  const guest = await visitor(browser);
  await untilFresh(guest, "/", "Coming soon to Dallas. We're recruiting drivers there now.");
  await expect(guest.getByText("Early access · Serving Georgia")).toBeVisible();
  await expect(guest.getByText(/Serving (Georgia and )?Dallas/)).toHaveCount(0);
  await shot(guest, "home-recruiting-top");
  await shot(guest, "home-recruiting-area", guest.getByText(/Coming soon to Dallas/).first().locator("xpath=ancestor::*[self::article or self::section][1]"));
  await guest.setViewportSize(mobile);
  await guest.evaluate(() => window.scrollTo(0, 0));
  await shot(guest, "home-recruiting-mobile");
  await shot(guest, "home-recruiting-mobile-area", guest.getByText(/Coming soon to Dallas/).first(), "center");
  await guest.setViewportSize(desktop);

  await untilFresh(guest, "/drive", "Earn with your truck, van, or SUV");
  await expect(guest.getByText(/also recruiting drivers in Dallas ahead of our launch/)).toBeAttached();
  await expect(guest.getByRole("link", { name: "Get started" })).toHaveAttribute("href", applyHref);

  await guest.goto("/?utm_source=facebook&utm_campaign=dfw_launch");
  const link = guest.getByRole("link", { name: "Drive with us" }).first();
  await expect(link).toHaveAttribute("href", "/drive?utm_campaign=dfw_launch");
  await link.click();
  await expect(guest.getByRole("heading", { name: "Pickuply is coming to Dallas." })).toBeVisible();
  await expect(guest.getByText("Apply to join our driver network ahead of our launch.")).toBeVisible();
  await expect(guest.getByText("Work and earnings are not guaranteed.").first()).toBeVisible();
  await expect(guest.getByText("Insurance that covers commercial delivery in Dallas")).toBeVisible();
  await expect(guest.getByText(/Earn with your truck|Pick jobs near you/)).toHaveCount(0);
  await expect(guest.getByRole("link", { name: "Get started" })).toHaveAttribute("href", applyHref);
  await shot(guest, "drive-dallas-prelaunch");
  await guest.setViewportSize(mobile);
  await shot(guest, "drive-dallas-prelaunch-mobile");
  await guest.context().close();

  const page = await signIn(browser, riley);
  await page.goto("/driver/onboarding?utm_campaign=dfw_launch");
  await hydrated(page, "#home-zip");
  const home = page.getByRole("group", { name: "Home address" });
  const notice = page.getByText("Pickuply is coming to Dallas. Apply to join our driver network ahead of our launch.");
  await expectZip(page, "30132", "Dallas", "Georgia");
  await expect(page.getByLabel("All of Georgia")).toBeVisible();
  await expect(notice).toHaveCount(0);
  for (const zip of ["75074", "76010", "37402"]) await expectBadZip(page, zip, /doesn't serve that ZIP code/);
  await expectZip(page, "75060", "Irving", "Texas");
  await expectZip(page, "75040", "Garland", "Texas");
  await expectZip(page, "75201", "Dallas", "Texas");
  await expect(notice).toBeVisible();
  await shot(page, "registration-dallas-desktop");
  await shot(page, "zip-dallas-texas", home);

  const coverage = page.locator("#coverage-whole").locator("xpath=ancestor::div[contains(@class,'space-y-4')][1]");
  const whole = page.getByLabel(/All of Dallas/);
  await expect(whole).toBeVisible();
  await page.locator("#coverage-radius").selectOption("25");
  await shot(page, "coverage-dallas-radius", coverage);
  await page.locator("#coverage-city").fill("Atlanta");
  await expect(page.getByText(/No cities found in Dallas/)).toBeVisible();
  for (const city of ["Garland", "Mesquite", "Richardson"]) {
    await page.locator("#coverage-city").fill(city);
    await expect(page.locator("#coverage-city-results").getByRole("button", { name: city, exact: true })).toBeVisible();
  }
  await pick(page, "coverage-city", "Garland", "Garland");
  await page.locator("#coverage-city").fill("Ir");
  await shot(page, "coverage-dallas-city", page.locator("#coverage-city").locator("xpath=.."));
  await pick(page, "coverage-city", "Irving", "Irving");
  await page.locator("#coverage-zip").fill("30132");
  await expect(page.getByText(/No ZIP codes found in Dallas/)).toBeVisible();
  await page.locator("#coverage-zip").fill("7520");
  await shot(page, "coverage-dallas-zip", page.locator("#coverage-zip").locator("xpath=.."));
  await pick(page, "coverage-zip", "75204", `75204 · ${sql("select city from public.market_zips where zip = '75204'")}`);
  await page.setViewportSize(mobile);
  await shot(page, "registration-dallas-mobile", home);
  await shot(page, "coverage-dallas-mobile", coverage);

  await fillApplication(page);
  await page.getByRole("button", { name: "Submit application" }).click();
  await page.waitForURL(/\/driver\?saved=applied/);
  const id = userId(riley);
  expect(sql(`select m.slug || ' ' || dm.status from public.driver_markets dm join public.markets m on m.id = dm.market_id where dm.driver_id = '${id}'`))
    .toBe("dallas-fort-worth pending");
  await expect(page.getByRole("heading", { name: "Application submitted" })).toBeVisible();
  await expect(page.getByText(/join our driver network in Dallas/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Availability" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /Requests/ })).toHaveCount(0);
  await shot(page, "dallas-application-submitted-mobile");
  await page.setViewportSize(desktop);
  await page.goto("/driver");
  await expect(page.getByRole("main").getByText(/Dallas/).first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Availability" })).toHaveCount(0);
  await shot(page, "dallas-driver-dashboard");
  expect((await rest(page, "rpc/driver_browse_jobs", {})).rows).toHaveLength(0);
  expect((await rest(page, "rpc/set_market_stage_authorization", { market_slug: "dallas-fort-worth", stage: "driver_approval", authorized: true, reason: "forged request here" })).status).toBeGreaterThanOrEqual(400);
  expect((await rest(page, `driver_markets?driver_id=eq.${id}`, { status: "approved" }, "PATCH")).status).toBe(403);

  // A pending applicant can edit preferences.
  await page.getByRole("link", { name: "Edit areas I cover" }).click();
  await page.locator("#coverage-whole").check();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  expect(sql(`select whole_market from public.driver_feed_filters where profile_id = '${id}'`)).toBe("t");
  await page.goto("/driver/ready/insurance");
  await expect(page.getByText(/insurance must cover commercial delivery/)).toBeVisible();
  await shot(page, "dallas-insurance");

  const boss = await signIn(browser, admin);
  await boss.goto(`/admin/drivers/${id}`);
  await boss.getByRole("button", { name: "Approve driver", exact: true }).click();
  await expect(boss.getByRole("main").getByRole("alert")).toContainText(/owner's authorization/);
  await boss.goto("/admin/markets");
  const tx = boss.getByRole("region", { name: "Dallas-Fort Worth" });
  await expect(tx.getByLabel("Driver recruitment open")).toBeChecked();
  await expect(tx.getByLabel("New customer requests open")).toBeDisabled();
  await expect(tx.getByLabel("New paid bookings open")).toBeDisabled();
  await shot(boss, "admin-markets-recruiting", tx);

  // An existing Georgia driver with a second area manages each separately.
  const driver = await signIn(browser, pat);
  const patId = userId(pat);
  const dfwId = sql(`select ${dfw}`);
  const forged = await rest(driver, "rpc/save_market_coverage", { target_market: dfwId, whole: true, cities: [], zips: [], radius: null, radius_from_zip: null });
  expect(forged.text).toContain("You can't choose areas there.");
  sql(`begin; ${asUser(patId, `select public.request_driver_market(${dfw})`)} commit;`);
  await driver.goto("/driver/areas");
  await driver.locator("#coverage-radius").selectOption("25");
  await expect.poll(() => sql(`select radius_miles from public.driver_feed_filters where profile_id = '${patId}'`)).toBe("25");
  await pick(driver, "coverage-city-2", "Irving", "Irving");
  await expect.poll(() => sql(`select cities::text from public.driver_market_coverage where driver_id = '${patId}'`)).toBe("{Irving}");
  expect(sql(`select 'Irving' = any(cities) from public.driver_feed_filters where profile_id = '${patId}'`)).toBe("f");
  await shot(driver, "coverage-two-markets", driver.locator("#coverage-radius"), "tall");
});

// ------------------------------------------------------------------ customer requests

async function startRequest(page: Page, label: string) {
  await page.goto("/request");
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.goto("/request");
  await page.getByRole("radio", { name: /Pickup & Delivery/ }).check();
  await page.getByLabel("What needs a ride?").fill(`Maintenance test ${label}`);
  await page.getByRole("button", { name: "Next", exact: true }).click();
}

async function addresses(page: Page, pickup: [string, string], dropoff: [string, string]) {
  await page.getByLabel("Pickup street address").fill("15 Oak Street");
  await page.getByLabel("Pickup city").fill(pickup[0]);
  await page.getByLabel("Pickup ZIP").fill(pickup[1]);
  await page.getByLabel("Drop-off street address").fill("40 Pine Street");
  await page.getByLabel("Drop-off city").fill(dropoff[0]);
  await page.getByLabel("Drop-off ZIP").fill(dropoff[1]);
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

async function refused(page: Page, message: RegExp, name: string) {
  const shown = page.getByText(message).first();
  await expect(shown).toBeVisible();
  await shot(page, name, shown, "center");
}

const savedMarket = (label: string) =>
  sql(`select m.slug from public.jobs j join public.markets m on m.id = j.market_id where j.description = 'Maintenance test ${label}'`);

test("one customer account across markets", async ({ browser }) => {
  test.setTimeout(360_000);
  const page = await signIn(browser, nova);
  const unsupported = /Pickuply (currently serves Georgia ZIP codes only|does not serve that ZIP code)/;

  // Recruitment-only Dallas.
  await startRequest(page, "closed");
  await addresses(page, ["Dallas", "75201"], ["Irving", "75060"]);
  await sendRequest(page);
  await refused(page, /Pickuply is not taking requests in that area yet\./, "request-closed-market");
  expect(savedMarket("closed")).toBe("");

  await startRequest(page, "unsupported");
  await addresses(page, ["Austin", "78701"], ["Austin", "78701"]);
  await sendRequest(page);
  await refused(page, unsupported, "request-unsupported");

  // Autocomplete, with Google's answers stood in for.
  await page.route("**/api/places/suggest?*", (route) => route.fulfill({ json: { suggestions: [{ label: "3167 Main St, Duluth, GA", line1: "", city: "", zip: "", lat: null, lng: null, placeId: "duluth" }] } }));
  await page.route("**/api/places/details?*", (route) => route.fulfill({ json: { place: { label: "3167 Main St, Duluth, GA", line1: "3167 Main St", city: "Duluth", zip: "30096", lat: 34.0, lng: -84.14, verified: true } } }));
  await startRequest(page, "georgia");
  await page.getByLabel("Search pickup address").fill("3167 Main");
  const option = page.getByRole("button", { name: "3167 Main St, Duluth, GA" });
  await expect(option).toBeVisible();
  await shot(page, "request-autocomplete", page.getByLabel("Search pickup address"));
  await option.click();
  await expect(page.getByLabel("Pickup ZIP")).toHaveValue("30096");
  await page.unrouteAll();
  await page.route("**/api/places/suggest?*", (route) => route.fulfill({ status: 503, body: "" }));
  await page.getByLabel("Search drop-off address").fill("55 Trinity");
  await expect(page.getByText("Street search is unavailable. Type the street, city, and ZIP.")).toBeVisible();
  await page.unrouteAll();
  await addresses(page, ["Duluth", "30096"], ["Atlanta", "30303"]);
  await shot(page, "request-georgia", page.getByLabel("Search pickup address"), "tall");
  await sendRequest(page);
  await expect(page.getByRole("heading", { name: "Request sent" })).toBeVisible();
  expect(savedMarket("georgia")).toBe("georgia");

  // A later launch stage, opened only in this local database.
  sql(`select public.set_market_stage_authorization('dallas-fort-worth', 'customer_requests', true, 'Local browser test only');
    update public.markets set requests_open = true where id = ${dfw};`);
  await startRequest(page, "mixed");
  await addresses(page, ["Dallas", "75201"], ["Dallas", "30132"]);
  await sendRequest(page);
  await refused(page, /Pickup and drop-off must be in the same service area\./, "request-cross-market");

  await page.setViewportSize(mobile);
  await startRequest(page, "dallas");
  await addresses(page, ["Dallas", "75201"], ["Garland", "75040"]);
  const hinted = page.waitForRequest((r) => r.url().includes("/api/places/suggest") && r.url().includes("near=75201"));
  await page.getByLabel("Search drop-off address").fill("200 N Fifth");
  await hinted;
  await page.getByLabel("Search drop-off address").fill("");
  await shot(page, "request-dallas-mobile", page.getByLabel("Pickup street address"), "tall");
  await sendRequest(page);
  await expect(page.getByRole("heading", { name: "Request sent" })).toBeVisible();
  expect(savedMarket("dallas")).toBe("dallas-fort-worth");

  const guest = await visitor(browser);
  // The homepage advertises Dallas only once paid bookings are open too.
  await untilFresh(guest, "/", "Coming soon to Dallas. Delivery service isn't available there yet.");
  await expect(guest.getByText("Early access · Serving Georgia", { exact: true })).toBeVisible();
  try {
    sql(`begin; ${asUser(userId(admin), `select public.record_market_clearance(${dfw}, 'approved', 'approved', 'LOCAL-TEST-LEGAL', 'LOCAL-TEST-POLICY', now() + interval '1 day', 'Local browser test only')`)}
      select public.set_market_stage_authorization('dallas-fort-worth', 'paid_bookings', true, 'Local browser test only');
      update public.markets set paid_bookings_open = true where id = ${dfw}; commit;`);
    await untilFresh(guest, "/", "Early access · Serving Georgia and Dallas");
    await shot(guest, "home-two-operational-markets");
  } finally {
    sql(`select public.set_market_stage_authorization('dallas-fort-worth', 'paid_bookings', false, 'Local browser test only');
      select public.set_market_stage_authorization('dallas-fort-worth', 'customer_requests', false, 'Local browser test only');
      delete from public.market_compliance_clearances where market_id = ${dfw} and legal_document_ref = 'LOCAL-TEST-LEGAL';`);
    await guest.context().close();
  }
});

// ------------------------------------------------------------------ admin

/** Moves these accounts to the non-test lane. afterAll puts them back. */
function smsFixtureLane(ids: string[]) {
  const listed = ids.map((id) => `'${id}'`).join(",");
  const moved = sql(`select id from public.profiles where is_test and id in (${listed})`).split(/\s+/).filter(Boolean);
  lane.push(...moved.filter((id) => !lane.includes(id)));
  setLane(false);
}

function smsFixtureOpenDallas() {
  sql(`select public.set_market_activation_lock('dallas-fort-worth', false, 'Local browser test only')
      from public.markets where id = ${dfw} and activation_locked;
    update public.markets set recruitment_open = true where id = ${dfw} and not recruitment_open;`);
}

/** Riley waits for review in Dallas. An application made by an earlier test is kept. */
function smsFixtureApplicant(id: string) {
  if (sql(`select 1 from public.drivers where profile_id = '${id}' and home_market_id is distinct from ${dfw}`)) {
    sql(`delete from public.vehicles where driver_id = '${id}';
      delete from public.driver_feed_filters where profile_id = '${id}';
      delete from public.driver_places where profile_id = '${id}';
      delete from public.drivers where profile_id = '${id}';`);
  }
  // Inserting the driver row also creates the pending home membership.
  sql(`update public.profiles set role = 'customer' where id = '${id}' and role <> 'customer';
    insert into public.drivers (profile_id, status, home_city, home_zip, service_level, services, license_url, license_expires, contact_consent_at)
    values ('${id}', 'pending_review', 'Dallas', '75201', 'light', array['delivery']::public.job_service[], '${id}/license.jpg', '2028-12-31', now())
    on conflict (profile_id) do update set status = 'pending_review', driving_stopped_at = null;
    insert into public.driver_markets (driver_id, market_id, status, is_home) values ('${id}', ${dfw}, 'pending', true)
    on conflict (driver_id, market_id) do update set status = 'pending';`);
}

function smsFixtureApproved(id: string) {
  sql(`update public.profiles set role = 'driver' where id = '${id}' and role <> 'driver';
    update public.drivers set status = 'active', driving_stopped_at = null
      where profile_id = '${id}' and (status not in ('active', 'approved_new') or driving_stopped_at is not null);
    insert into public.driver_markets (driver_id, market_id, status, is_home) values ('${id}', ${ga}, 'follows_account', true)
    on conflict (driver_id, market_id) do update set status = 'follows_account'
      where driver_markets.status not in ('approved', 'follows_account');`);
}

/** Sets up everything the SMS test needs, whether it runs alone or after the other tests. */
async function smsFixtures(browser: Browser) {
  // Signing in creates Riley's account on a fresh database.
  await signIn(browser, riley);
  const [adminId, patId, beaId, rileyId] = [admin, pat, bea, riley].map(userId);
  smsFixtureLane([adminId, patId, beaId, rileyId]);
  smsFixtureOpenDallas();
  smsFixtureApplicant(rileyId);
  smsFixtureApproved(patId);
  smsFixtureApproved(beaId);
  const ids = [patId, beaId, rileyId].map((id) => `'${id}'`).join(",");
  sql(`insert into public.driver_markets (driver_id, market_id, status) values ('${patId}', ${dfw}, 'pending')
      on conflict (driver_id, market_id) do update set status = 'pending';
    update public.platform_settings set sms_enabled = true where id = 1;
    insert into public.notification_preferences (profile_id, sms_enabled) select unnest(array[${ids}]::uuid[]), true
      on conflict (profile_id) do update set sms_enabled = true;
    update public.sms_consents set opted_out_at = null where profile_id in (${ids}) and opted_out_at is not null;
    update public.sms_threads set opted_out = false where profile_id in (${ids}) and opted_out;
    insert into public.sms_consents (profile_id, disclosure_version, source)
      select u, '2026-11-26', 'login' from unnest(array[${ids}]::uuid[]) u
      where not exists (select 1 from public.sms_consents c where c.profile_id = u);`);
}

test("admin SMS audiences are chosen by market", async ({ browser }) => {
  test.setTimeout(180_000);
  await smsFixtures(browser);
  const boss = await signIn(browser, admin);
  await boss.goto("/admin/sms/compose");
  await hydrated(boss, "#sms-body");
  await boss.getByRole("radio", { name: "Drivers by market", exact: true }).check();
  const georgia = boss.getByRole("checkbox", { name: /^Georgia/ });
  const dallas = boss.getByRole("checkbox", { name: /^Dallas/ });
  const review = boss.getByRole("button", { name: "Review Audience" });
  const preview = boss.getByRole("status").filter({ hasText: "would receive it" });
  await expect(georgia).not.toBeChecked();
  await expect(dallas).not.toBeChecked();
  await boss.locator("#sms-body").fill("Pickuply: Please check your documents in the app.");
  await boss.getByRole("radio", { name: "Approved drivers", exact: true }).check();
  await review.click();
  await expect(boss.getByRole("main").getByRole("alert")).toBeVisible();

  await georgia.check();
  await review.click();
  await expect(preview).toContainText("Approved drivers in Georgia");
  await expect(preview).toContainText("2 people would receive it");
  await shot(boss, "sms-georgia-approved", preview);

  await georgia.uncheck();
  await dallas.check();
  await expect(preview).toHaveCount(0);
  await boss.getByRole("radio", { name: "Pending applicants", exact: true }).check();
  await review.click();
  await expect(preview).toContainText(/Pending applicants in Dallas/);
  await expect(preview).toContainText("2 people would receive it");

  // Pat is approved in Georgia and pending in Dallas, and is counted once.
  await georgia.check();
  await boss.getByRole("radio", { name: "Approved drivers and pending applicants" }).check();
  await review.click();
  await expect(preview).toContainText("3 people would receive it");
  await boss.getByRole("radio", { name: "Schedule for Later" }).check();
  await boss.locator('input[name="date"]').fill(new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10));
  await boss.locator('input[name="time"]').fill("12:00");
  // Pat belongs to both markets, so the time is shown on both clocks.
  await expect(boss.getByText(/Scheduled for .*12:00 PM E[SD]T \(11:00 AM C[SD]T\)/)).toBeVisible();
  await shot(boss, "sms-both-markets-review", georgia, "tall");
  await boss.getByRole("checkbox", { name: /I confirm this text goes to 3 people/ }).check();
  await boss.getByRole("button", { name: "Schedule Message" }).click();
  await expect(boss).toHaveURL(/\/admin\/sms\/scheduled/);
  await expect(boss.getByText(/Approved drivers and pending applicants in/).first()).toBeVisible();
  await shot(boss, "sms-scheduled");
  sql(`begin; ${asUser(userId(admin), `select public.admin_cancel_sms_campaign(id) from public.sms_campaigns where audience ? 'market_ids' and status = 'scheduled'`)} commit;`);
});

/** Calls the database the way the app's server does. The local app has no Twilio keys. */
async function service(name: string, body: unknown): Promise<unknown> {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  const response = await fetch(`${apiUrl}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  expect(response.ok, `${name}: ${text}`).toBe(true);
  return text ? JSON.parse(text) : null;
}

test("admin SMS inbox warns about an opt-out and keeps the history", async ({ browser }) => {
  const driver = await signIn(browser, pat);
  const boss = await signIn(browser, admin);
  const patId = userId(pat);
  const phone = `+1${pat.phone}`;
  const inbound = (body: string, keyword: string) =>
    service("record_inbound_sms", { target_phone: phone, body, provider_sid: `SM${randomUUID().replaceAll("-", "")}`, keyword });
  const forget = () => sql(`delete from public.sms_opt_outs where phone = '${phone}';
    delete from public.sms_messages where thread_id in (select id from public.sms_threads where phone = '${phone}');
    delete from public.sms_threads where phone = '${phone}';
    update public.sms_consents set opted_out_at = null where profile_id = '${patId}';`);
  forget();
  const before = sql("select sms_enabled from public.platform_settings where id = 1");
  sql("update public.platform_settings set sms_enabled = true where id = 1");
  try {
    await inbound("Is the pickup still on?", "message");
    const thread = sql(`select id from public.sms_threads where phone = '${phone}'`);
    expect(await service("sms_send_blocked", { target_phone: phone })).toBe(false);
    await boss.goto(`/admin/sms/${thread}`);
    const reply = boss.getByRole("textbox", { name: "Reply" });
    await reply.fill("Pickuply: Yes, it is.");

    // The opt-out arrives while the reply form is open.
    await inbound("STOP", "stop");
    expect(await service("sms_send_blocked", { target_phone: phone })).toBe(true);
    expect(await service("sms_opted_out_profiles", { targets: [patId] })).toEqual([patId]);
    await boss.getByRole("button", { name: "Send reply" }).click();
    await expect(boss.getByRole("alert").filter({ hasText: "This person opted out." })).toBeVisible();
    const warning = boss.getByRole("region", { name: "Opted out of texts" });
    await expect(warning).toContainText("START or UNSTOP");
    await expect(reply).toHaveCount(0);
    await expect(boss.getByText("Is the pickup still on?")).toBeVisible();
    expect(sql(`select count(*) from public.sms_messages where thread_id = '${thread}' and dedupe_key like 'reply:%'`)).toBe("0");
    await shot(boss, "sms-opt-out-warning");
    await boss.setViewportSize(mobile);
    await shot(boss, "sms-opt-out-warning-mobile", warning);
    await boss.setViewportSize(desktop);

    await boss.goto("/admin/sms");
    const row = boss.getByRole("listitem").filter({ has: boss.locator(`a[href="/admin/sms/${thread}"]`) });
    await expect(row).toContainText("Opted out of texts");
    await shot(boss, "sms-opt-out-inbox");

    expect((await rest(driver, "rpc/my_sms_opted_out", {})).text).toBe("true");
    expect((await rest(driver, "rpc/sms_send_blocked", { target_phone: phone })).status).toBeGreaterThanOrEqual(400);
    await driver.goto("/driver/profile");
    await expect(driver.getByText(/You opted out by replying STOP/).first()).toBeAttached();

    await inbound("START", "start");
    await boss.goto(`/admin/sms/${thread}`);
    await expect(reply).toBeVisible();
    await expect(warning).toHaveCount(0);
    await expect(boss.getByText("Is the pickup still on?")).toBeVisible();
  } finally {
    forget();
    sql(`update public.platform_settings set sms_enabled = '${before}' where id = 1`);
  }
});

test("the phone protection warning clears once the secret is configured", async ({ browser }) => {
  const boss = await signIn(browser, admin);
  const warning = boss.getByText("Phone protection secret is not configured");
  await boss.goto("/admin");
  await expect(warning).toBeVisible();
  await shot(boss, "phone-warning-before");
  expect(sql(script("configure-phone-hmac.sql").replace("REPLACE_THIS_WITH_YOUR_REASON", "Local browser test only"))).toBe("t|t|0");
  await boss.reload();
  await expect(boss.getByText("Phone protection: configured")).toBeVisible();
  await expect(warning).toHaveCount(0);
  await shot(boss, "phone-warning-after");

  await boss.goto(`/admin/drivers/${userId(bea)}`);
  await boss.locator("#removal-category").selectOption("abuse");
  await boss.locator("#removal-length").selectOption("30");
  await boss.locator("#removal-explanation").fill("Local browser test removal");
  await boss.getByRole("button", { name: "Remove for misconduct" }).click();
  await expect(boss.getByRole("button", { name: "Lift restriction" })).toBeVisible();
  await boss.locator("#lift-explanation").fill("Local browser test finished");
  await boss.getByRole("button", { name: "Lift restriction" }).click();
  await expect(boss.getByRole("button", { name: "Remove for misconduct" })).toBeVisible();
});

test("the admin header scrolls away on phones", async ({ browser }) => {
  test.setTimeout(300_000);
  const boss = await signIn(browser, admin);
  const header = boss.locator("[data-app-header]");
  const pages = ["markets", "drivers", "requests", "finance", "payouts", "sms"];
  for (const viewport of [mobile, { width: 360, height: 640 }]) {
    await boss.setViewportSize(viewport);
    for (const name of pages) {
      await boss.goto(`/admin/${name}`);
      await expect(boss.locator("main h1").first()).toBeVisible();
      await expect(header).toHaveCSS("position", "relative");
      expect(await boss.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(viewport.width);
      const height = (await header.boundingBox())!.height;
      await boss.evaluate((y) => window.scrollTo(0, y), height + 50);
      const scrolled = await boss.evaluate(() => window.scrollY);
      expect(Math.round((await header.boundingBox())!.y + scrolled)).toBe(0);
      if (viewport === mobile) await shot(boss, `admin-mobile-${name}`);
    }
  }

  await boss.setViewportSize(mobile);
  await boss.goto("/admin/sms/compose");
  await hydrated(boss, "#sms-body");
  await boss.locator("#sms-body").focus();
  for (let i = 0; i < 6; i += 1) {
    await boss.keyboard.press(i < 3 ? "Tab" : "Shift+Tab");
    const box = await boss.evaluate(() => { const r = document.activeElement!.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.bottom).toBeLessThanOrEqual(mobile.height);
  }

  for (const viewport of [desktop, { width: 820, height: 1000 }]) {
    await boss.setViewportSize(viewport);
    for (const name of pages) {
      await boss.goto(`/admin/${name}`);
      await expect(boss.locator("main h1").first()).toBeVisible();
      await expect(header).toHaveCSS("position", "sticky");
    }
    await boss.goto("/admin/sms/compose");
    await hydrated(boss, "#sms-body");
    await boss.getByRole("button", { name: "Send Message" }).focus();
    await boss.locator("#sms-body").focus();
    await boss.keyboard.press("Shift+Tab");
    await expect(boss.locator("main form :focus")).toHaveCount(1);
    const bar = (await header.boundingBox())!;
    await expect.poll(() => boss.evaluate(() => document.activeElement!.getBoundingClientRect().top)).toBeGreaterThanOrEqual(bar.y + bar.height);
  }
  await boss.setViewportSize(desktop);
  await shot(boss, "admin-desktop-sms");

  // Leaving admin restores the public header.
  await boss.setViewportSize(mobile);
  await header.getByRole("link", { name: "Blog" }).first().click();
  await expect(boss).toHaveURL(/\/blog/);
  await expect(header).toHaveCSS("position", "sticky");
});

test("pausing and rolling back Dallas recruitment keeps applications", async ({ browser }) => {
  const id = userId(riley);
  const kept = () => sql(`select status from public.driver_markets where driver_id = '${id}' and market_id = ${dfw}`);
  const boss = await signIn(browser, admin);
  await boss.goto("/admin/markets");
  const tx = boss.getByRole("region", { name: "Dallas-Fort Worth" });
  await tx.getByLabel("Driver recruitment open").uncheck();
  await tx.getByRole("button", { name: "Save Dallas-Fort Worth activation" }).click();
  await expect(boss.getByText("Saved.", { exact: true })).toBeVisible();
  expect(sql(`select recruitment_open from public.markets where id = ${dfw}`)).toBe("f");
  expect(kept()).toBe("pending");
  sql(script("dallas-recruitment-rollback.sql"));
  expect(kept()).toBe("pending");
  expect(sql(`select recruitment_open and requests_open and paid_bookings_open from public.markets where id = ${ga}`)).toBe("t");
  const page = await signIn(browser, riley);
  await page.goto("/driver");
  await expect(page.getByRole("main").getByText(/Dallas/).first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Availability" })).toHaveCount(0);
});
