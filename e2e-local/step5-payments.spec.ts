import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Stripe from "stripe";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { cleanupSql, createCleanupRun, trackCleanupJob } from "../lib/test/local-payment-cleanup";

type Person = { phone: string; code: string; name: string };

const people = {
  customer: { phone: "5555550123", code: "101123", name: "Casey Customer" },
  driver: { phone: "5555550199", code: "101199", name: "Pat Driver" },
  driver2: { phone: "5555550125", code: "101125", name: "Bea Driver" },
  admin: { phone: "5555550126", code: "101126", name: "Alex Admin" },
};

function lane(n: number): Person {
  const suffix = String(300 + n);
  const word = ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen"][n - 1];
  return { phone: `5555550${suffix}`, code: `101${suffix}`, name: `Lane ${word}` };
}

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const reminderFixture = `
begin;
delete from public.payment_sms_reminders where job_id in (
  'c1710000-0000-4000-8000-000000000101',
  'c1710000-0000-4000-8000-000000000102',
  'c1710000-0000-4000-8000-000000000103'
);
delete from public.jobs where id in (
  'c1710000-0000-4000-8000-000000000101',
  'c1710000-0000-4000-8000-000000000102',
  'c1710000-0000-4000-8000-000000000103'
);
insert into auth.users (
  instance_id, id, aud, role, email, phone, encrypted_password, email_confirmed_at, phone_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
) values
  ('00000000-0000-0000-0000-000000000000', 'c1710000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'remind-a@pickuply.test', '+15555550190', 'test-hash', now(), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), 'c171a', '', 'c171a-email', 'c171a-recovery'),
  ('00000000-0000-0000-0000-000000000000', 'c1710000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'remind-b@pickuply.test', '+15555550191', 'test-hash', now(), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), 'c171b', '', 'c171b-email', 'c171b-recovery'),
  ('00000000-0000-0000-0000-000000000000', 'c1710000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'remind-c@pickuply.test', '+15555550192', 'test-hash', now(), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), 'c171c', '', 'c171c-email', 'c171c-recovery'),
  ('00000000-0000-0000-0000-000000000000', 'c1710000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'remind-driver@pickuply.test', '+15555550193', 'test-hash', now(), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), 'c171d', '', 'c171d-email', 'c171d-recovery')
on conflict (id) do nothing;
update public.profiles set role = 'driver', full_name = 'Reminder Driver', is_test = false where id = 'c1710000-0000-4000-8000-000000000002';
update public.profiles set full_name = 'Reminder Customer', is_test = false, phone = '+15555550190' where id = 'c1710000-0000-4000-8000-000000000001';
update public.profiles set full_name = 'No Consent', is_test = false, phone = '+15555550191' where id = 'c1710000-0000-4000-8000-000000000003';
update public.profiles set full_name = 'Window Customer', is_test = false, phone = '+15555550192' where id = 'c1710000-0000-4000-8000-000000000004';
insert into public.drivers (profile_id, status, zone_id, is_online)
values ('c1710000-0000-4000-8000-000000000002', 'active', (select id from public.zones limit 1), false)
on conflict (profile_id) do nothing;
delete from public.sms_consents where profile_id in (
  'c1710000-0000-4000-8000-000000000001',
  'c1710000-0000-4000-8000-000000000004'
);
insert into public.sms_consents (profile_id, disclosure_version, source)
values
  ('c1710000-0000-4000-8000-000000000001', 'test', 'login'),
  ('c1710000-0000-4000-8000-000000000004', 'test', 'login');
insert into public.jobs (
  id, customer_id, service, status, pickup_area, description, pieces, size, item_value_cents,
  stairs_pickup, elevator, help_loading, preferred_date, pricing_method
) values
  ('c1710000-0000-4000-8000-000000000101', 'c1710000-0000-4000-8000-000000000001', 'delivery', 'open', 'Austell, 30168', 'TEST reminder', 1, 'medium', 0, 0, false, false, 'today', 'quote'),
  ('c1710000-0000-4000-8000-000000000102', 'c1710000-0000-4000-8000-000000000003', 'delivery', 'open', 'Austell, 30168', 'TEST no consent', 1, 'medium', 0, 0, false, false, 'today', 'quote'),
  ('c1710000-0000-4000-8000-000000000103', 'c1710000-0000-4000-8000-000000000004', 'delivery', 'open', 'Austell, 30168', 'TEST window', 1, 'medium', 0, 0, false, false, 'today', 'quote');
select set_config('pickuply.offer_priced', 'yes', true);
select set_config('pickuply.offer_chosen', 'yes', true);
insert into public.job_offers (
  id, job_id, driver_id, kind, driver_amount_cents, platform_fee_cents, service_fee_cents,
  customer_total_cents, commission_bps, status, outside_range
)
select seed.id, seed.job_id, 'c1710000-0000-4000-8000-000000000002', 'offer',
  (priced.breakdown->>'driver_earnings_cents')::integer,
  (priced.breakdown->>'platform_fee_cents')::integer,
  (priced.breakdown->>'service_fee_cents')::integer,
  (priced.breakdown->>'customer_total_cents')::integer,
  (priced.breakdown->>'commission_bps')::integer,
  'active', false
from (values
  ('c1710000-0000-4000-8000-000000000201'::uuid, 'c1710000-0000-4000-8000-000000000101'::uuid),
  ('c1710000-0000-4000-8000-000000000202'::uuid, 'c1710000-0000-4000-8000-000000000102'::uuid),
  ('c1710000-0000-4000-8000-000000000203'::uuid, 'c1710000-0000-4000-8000-000000000103'::uuid)
) as seed(id, job_id)
cross join lateral (select public.price_breakdown('forward', 6500) as breakdown) priced;
select set_config('pickuply.offer_priced', 'no', true);
select set_config('pickuply.offer_chosen', 'no', true);
select set_config('request.jwt.claim.sub', 'c1710000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claims', '{"sub":"c1710000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select public.choose_offer('c1710000-0000-4000-8000-000000000201');
reset role;
select set_config('request.jwt.claim.sub', 'c1710000-0000-4000-8000-000000000003', true);
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claims', '{"sub":"c1710000-0000-4000-8000-000000000003","role":"authenticated"}', true);
set local role authenticated;
select public.choose_offer('c1710000-0000-4000-8000-000000000202');
reset role;
select set_config('request.jwt.claim.sub', 'c1710000-0000-4000-8000-000000000004', true);
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claims', '{"sub":"c1710000-0000-4000-8000-000000000004","role":"authenticated"}', true);
set local role authenticated;
select public.choose_offer('c1710000-0000-4000-8000-000000000203');
reset role;
update public.payment_sms_reminders
set send_at = now() - interval '1 minute'
where job_id in ('c1710000-0000-4000-8000-000000000101', 'c1710000-0000-4000-8000-000000000102')
  and reminder_type = 'after_30';
update public.jobs
set payment_due_at = now() - interval '1 minute'
where id = 'c1710000-0000-4000-8000-000000000103';
commit;
`;

const reminderCleanup = `
delete from public.payment_sms_reminders where job_id in (
  'c1710000-0000-4000-8000-000000000101',
  'c1710000-0000-4000-8000-000000000102',
  'c1710000-0000-4000-8000-000000000103'
);
delete from public.jobs where id in (
  'c1710000-0000-4000-8000-000000000101',
  'c1710000-0000-4000-8000-000000000102',
  'c1710000-0000-4000-8000-000000000103'
);
`;

const secret = process.env.STRIPE_SECRET_KEY ?? "";
if (!secret.startsWith("sk_test_")) throw new Error("Stripe Playwright needs a test key.");
const stripe = new Stripe(secret);

const cleanupRun = createCleanupRun();
const localDatabase = { host: "127.0.0.1", port: 54322 };

test.beforeAll(() => {
  localSql("update public.platform_settings set payout_delay_seconds = 3 where id = 1;");
  const leftover = localSql(`
    select j.id
    from public.jobs j
    join auth.users u on u.id = j.customer_id
    where j.description = 'TEST stripe desk'
      and j.status = 'disputed'
      and right(regexp_replace(u.phone, '\\D', '', 'g'), 10) = '5555550307';
  `).trim();
  if (/^[0-9a-f-]{36}$/i.test(leftover)) trackCleanupJob(cleanupRun, leftover);
});

test.afterEach(() => {
  localSql(cleanupSql(cleanupRun, localDatabase));
  cleanupRun.jobIds = [];
});

test.afterAll(() => {
  localSql("update public.platform_settings set payout_delay_seconds = null where id = 1;");
});

test("isolated payout setup reuses the saved sandbox account", async ({ browser }) => {
  const balance = await stripe.balance.retrieve();
  expect(balance.livemode).toBe(false);
  const driver = await signedIn(browser, people.driver);
  const accountSql = `select count(*)::text || '|' || min(stripe_account_id) from public.driver_connect_accounts where livemode = false and driver_id = (select id from auth.users where right(regexp_replace(phone, '\\D', '', 'g'), 10) = '${people.driver.phone}')`;
  const before = localSql(accountSql).trim();
  expect(before.startsWith("1|acct_")).toBe(true);
  const started = Date.now();
  await connectDriver(driver.page, people.driver.phone);
  const firstMs = Date.now() - started;
  const repeatStarted = Date.now();
  await driver.page.goto("/driver/earnings");
  await openPayoutSetup(driver.page);
  const repeatMs = Date.now() - repeatStarted;
  expect(localSql(accountSql).trim()).toBe(before);
  const savedId = before.split("|")[1] ?? "";
  const listed = await stripe.accounts.list({ limit: 100 });
  expect(listed.data.filter((item) => item.id === savedId)).toHaveLength(1);
  console.log(`isolated-payout-setup first=${firstMs}ms repeat=${repeatMs}ms sandbox=true accounts=1`);
  await driver.context.close();
});

test("admin payout and conversation screens keep the existing records", async ({ browser }) => {
  const admin = await signedIn(browser, people.admin);
  await admin.page.setViewportSize({ width: 1280, height: 900 });
  await admin.page.goto("/admin/payouts?includeTest=1");
  await expect(admin.page.getByText("$157.25").first()).toBeVisible();
  await expect(admin.page.getByText("$40.00").first()).toBeVisible();
  await expect(admin.page.getByText("Bank payout paid").first()).toBeVisible();
  await expect(admin.page.getByText("Bank payout pending").first()).toBeVisible();
  await expect(admin.page.getByRole("checkbox", { name: /Allow the 15-minute job/ })).not.toBeChecked();
  await expect(admin.page.getByRole("button", { name: "Check returned funds" })).toHaveCount(0);
  await admin.page.screenshot({ path: "test-results/admin-payouts-desktop.png", fullPage: true });
  await admin.page.setViewportSize({ width: 390, height: 844 });
  await admin.page.screenshot({ path: "test-results/admin-payouts-mobile.png", fullPage: true });

  await admin.page.setViewportSize({ width: 1280, height: 900 });
  await admin.page.goto("/admin/messages?includeTest=1");
  await expect(admin.page.getByRole("heading", { name: "All conversations" })).toBeVisible();
  await expect(admin.page.getByText("Conversations could not be loaded.")).toHaveCount(0);
  await admin.page.screenshot({ path: "test-results/admin-messages-desktop.png", fullPage: true });
  const thread = admin.page.locator('a[href*="/admin/messages/"]:not([href$="/deleted"])').first();
  await expect(thread).toBeVisible();
  await thread.click();
  await expect(admin.page).toHaveURL(/\/admin\/messages\/[0-9a-f-]{36}/i);
  await admin.page.screenshot({ path: "test-results/admin-conversation-desktop.png", fullPage: true });
  await admin.context.close();

  const driver = await signedIn(browser, people.driver);
  await driver.page.setViewportSize({ width: 1280, height: 900 });
  await driver.page.goto("/driver/earnings");
  await expect(driver.page.getByRole("heading", { name: "Earnings" })).toBeVisible();
  await expect(driver.page.getByRole("heading", { name: "Finish payout setup" })).toBeVisible();
  await driver.page.screenshot({ path: "test-results/driver-earnings-desktop.png", fullPage: true });
  await driver.page.setViewportSize({ width: 390, height: 844 });
  await driver.page.screenshot({ path: "test-results/driver-earnings-mobile.png", fullPage: true });
  await driver.context.close();
});

test("captured job records the Stripe fee and holds the transfer until payout setup is finished", async ({ browser }) => {
  const { customer, driver, admin, jobId } = await paidJob(browser, "4242424242424242", lane(14));
  await driveToDelivery(customer.page, driver.page, jobId);
  await customer.page.getByRole("button", { name: "Confirm delivery" }).click();
  await expect(customer.page.getByRole("heading", { name: "Delivery complete" })).toBeVisible({ timeout: 60_000 });
  await expect(customer.page.getByRole("heading", { name: "Receipt" })).toBeVisible();

  const captured = await waitForRow(
    `select payment_status || '|' || captured_cents || '|' || (stripe_fee_cents is not null)::text from public.jobs j join public.job_payments p on p.job_id = j.id where j.id = '${jobId}'`,
    /captured\|\d+\|true/,
  );
  expect(captured.startsWith("captured|")).toBe(true);

  const ledger = localSql(
    `select status || '|' || amount_cents || '|' || (select count(*) from public.ledger_entries where job_id = '${jobId}') from public.ledger_entries where job_id = '${jobId}'`,
  ).trim();
  expect(ledger.endsWith("|1")).toBe(true);

  localSql(`
    update public.ledger_entries set available_on = now() - interval '1 minute' where job_id = '${jobId}';
    update public.jobs set updated_at = now() - interval '1 minute' where id = '${jobId}';
  `);
  await new Promise((resolve) => setTimeout(resolve, 4000));
  const transferBody = await cron("/api/cron/transfers");
  expect(transferBody).toContain('"ok":true');
  const held = localSql(
    `select status || '|' || coalesce(hold_reason, '') || '|' || coalesce(stripe_transfer_id, '') from public.ledger_entries where job_id = '${jobId}'`,
  ).trim();
  expect(held.startsWith("held_until_onboarding|")).toBe(true);
  expect(held.endsWith("|")).toBe(true);

  await customer.context.close();
  await driver.context.close();
  await admin.context.close();
});

test("an unconfirmed delivery is captured once after the waiting period", async ({ browser }) => {
  const { customer, driver, admin, jobId } = await paidJob(browser, "4242424242424242", lane(1));
  await driveToDelivery(customer.page, driver.page, jobId);
  localSql(`
    begin;
    set local session_replication_role = replica;
    update public.jobs
    set delivered_at = now() - interval '25 hours',
        updated_at = now() - interval '25 hours'
    where id = '${jobId}';
    commit;
  `);
  const first = await cron("/api/cron/auto-complete");
  expect(first).toContain('"ok":true');
  const captured = await waitForRow(
    `select payment_status || '|' || coalesce(captured_cents::text, '') || '|' || (select count(*) from public.ledger_entries where job_id = '${jobId}') from public.jobs where id = '${jobId}'`,
    /captured\|\d+\|1/,
  );
  const again = await cron("/api/cron/auto-complete");
  expect(again).toContain('"ok":true');
  const second = localSql(
    `select payment_status || '|' || coalesce(captured_cents::text, '') || '|' || (select count(*) from public.ledger_entries where job_id = '${jobId}') from public.jobs where id = '${jobId}'`,
  ).trim();
  expect(second).toBe(captured);
  await customer.context.close();
  await driver.context.close();
  await admin.context.close();
});

test("an expired authorization is not captured and does not start a new charge", async ({ browser }) => {
  const { customer, driver, admin, jobId } = await paidJob(browser, "4242424242424242", lane(2));
  await driveToDelivery(customer.page, driver.page, jobId);
  const intent = localSql(`select payment_intent_id from public.job_payments where job_id = '${jobId}'`).trim();
  localSql(`
    begin;
    set local session_replication_role = replica;
    update public.jobs
    set delivered_at = now() - interval '25 hours',
        updated_at = now() - interval '25 hours'
    where id = '${jobId}';
    update public.job_payments set capture_before = now() - interval '1 minute' where job_id = '${jobId}';
    commit;
  `);
  const body = await cron("/api/cron/auto-complete");
  expect(body).toContain('"ok":true');
  const payment = localSql(
    `select j.payment_status || '|' || coalesce(j.captured_cents::text, '') || '|' || p.payment_intent_id from public.jobs j join public.job_payments p on p.job_id = j.id where j.id = '${jobId}'`,
  ).trim();
  expect(payment).toBe(`authorized||${intent}`);
  const ledger = localSql(`select count(*) from public.ledger_entries where job_id = '${jobId}'`).trim();
  expect(ledger).toBe("0");
  const alert = localSql(
    `select count(*) from public.notifications where dedupe_key = 'capture-expired:${jobId}'`,
  ).trim();
  expect(Number(alert)).toBeGreaterThan(0);
  await customer.context.close();
  await driver.context.close();
  await admin.context.close();
});

test("a declined card can be retried before the deadline", async ({ browser }) => {
  const { customer, driver, admin, jobId } = await paidJob(browser, "4000000000000002", lane(3), false);
  const jobPage = await customer.context.newPage();
  jobPage.setDefaultTimeout(45_000);
  await jobPage.goto(`/jobs/${jobId}`, { waitUntil: "domcontentloaded" });
  await dismissCookies(jobPage);
  await expect(jobPage.getByText("The card was declined. You can try again.")).toBeVisible({ timeout: 60_000 });
  const failed = await waitForRow(
    `select payment_status from public.jobs where id = '${jobId}'`,
    /failed/,
  );
  expect(failed).toBe("failed");
  await customer.context.close();
  await driver.context.close();
  await admin.context.close();
});

test("a phone authorizes the test card without capturing it", async ({ browser }) => {
  const anon = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const signedOut = await anon.newPage();
  const session = await assignedJob(browser, "driver", lane(15));
  await signedOut.goto(`/jobs/${session.jobId}`);
  await expect(signedOut).toHaveURL(/\/login\?next=/);
  expect(new URL(signedOut.url()).searchParams.get("next")).toBe(`/jobs/${session.jobId}`);
  await anon.close();

  await session.customer.page.setViewportSize({ width: 390, height: 844 });
  await session.customer.page.goto(`/jobs/${session.jobId}`);
  const totals = session.customer.page.getByText(/^Total /);
  await expect(totals.first()).toBeVisible();
  const amounts = [...new Set((await totals.allTextContents()).map((label) => label.match(/\$[\d,.]+/)?.[0]).filter(Boolean))];
  expect(amounts).toHaveLength(1);
  const pay = session.customer.page.getByRole("button", { name: "Continue to payment" });
  await pay.scrollIntoViewIfNeeded();
  await expect(pay).toBeVisible();
  const box = await pay.boundingBox();
  expect(box).not.toBeNull();
  expect((box?.width ?? 0) >= 240).toBe(true);
  expect((box?.height ?? 0) >= 44).toBe(true);
  expect((box?.y ?? -1) >= 0 && (box?.y ?? 9999) < 844).toBe(true);
  const beforeStart = Number(
    localSql(
      `select count(*) from public.payment_attempts where job_id = '${session.jobId}' and outcome = 'started'`,
    ).trim(),
  );
  const pending = localSql(
    `select count(*) from public.payment_sms_reminders where job_id = '${session.jobId}' and status = 'pending'`,
  ).trim();
  expect(Number(pending)).toBeGreaterThan(0);
  await pay.click({ clickCount: 2 });
  await payOnStripe(session.customer.page, "4242424242424242");
  await waitForRow(
    `select payment_status || '|' || coalesce(captured_cents::text, 'none') from public.jobs where id = '${session.jobId}'`,
    /^authorized\|none$/,
  );
  const stillPending = localSql(
    `select count(*) from public.payment_sms_reminders where job_id = '${session.jobId}' and status = 'pending'`,
  ).trim();
  expect(stillPending).toBe("0");
  const started = Number(
    localSql(
      `select count(*) from public.payment_attempts where job_id = '${session.jobId}' and outcome = 'started'`,
    ).trim(),
  );
  expect(started).toBe(beforeStart);
  expect(started).toBeGreaterThan(0);
  const notices = localSql(
    `select count(*) from public.notifications where job_id = '${session.jobId}' and kind = 'payment_confirmed'`,
  ).trim();
  expect(Number(notices)).toBeGreaterThanOrEqual(2);
  const duplicate = localSql(`
    select public.claim_stripe_event(events.id, events.event_type, events.account_id)::text
    from public.stripe_events events
    where events.received_at > now() - interval '5 minutes'
    order by events.received_at desc
    limit 1
  `).trim();
  expect(duplicate).toBe("false");
  await session.driver.page.goto(`/driver/jobs/${session.jobId}`);
  await expect(session.driver.page.getByText("Payment secured — you can start the trip.")).toBeVisible();
  await session.customer.context.close();
  await session.driver.context.close();
  await session.admin.context.close();
});

test("the payment reminder scheduler handles due, declined, and expired reminders once", async () => {
  localSql(reminderFixture);
  try {
    localSql("update public.platform_settings set sms_enabled = true where id = 1;");
    const first = await cron("/api/cron/payment-deadlines");
    expect(first).toContain('"ok":true');
    const rows = localSql(`
      select reminder_type || '|' || status || '|' || coalesce(failure_reason, '') || '|' || coalesce(provider_sid, '')
      from public.payment_sms_reminders
      where job_id in (
        'c1710000-0000-4000-8000-000000000101',
        'c1710000-0000-4000-8000-000000000102',
        'c1710000-0000-4000-8000-000000000103'
      )
      order by job_id, reminder_type
    `).trim();
    expect(rows).toContain("selected|skipped|combined_with_driver_selected|");
    expect(rows).toContain("after_30|skipped|no_consent|");
    expect(rows).not.toContain("|sent|");
    const providerTried = rows.includes("not_configured") || rows.includes("quiet_hours");
    if (!providerTried) {
      const deferred = localSql(`
        select count(*)::text
        from public.payment_sms_reminders
        where job_id = 'c1710000-0000-4000-8000-000000000101'
          and reminder_type = 'after_30'
          and status = 'pending'
          and send_at > now()
      `).trim();
      expect(deferred).toBe("1");
    }
    const released = localSql(
      "select status || '|' || coalesce(price_cents::text, 'none') from public.jobs where id = 'c1710000-0000-4000-8000-000000000103'",
    ).trim();
    expect(released).toBe("open|none");
    const again = await cron("/api/cron/payment-deadlines");
    expect(again).toContain('"ok":true');
    const second = localSql(`
      select reminder_type || '|' || status || '|' || coalesce(failure_reason, '') || '|' || coalesce(provider_sid, '')
      from public.payment_sms_reminders
      where job_id in (
        'c1710000-0000-4000-8000-000000000101',
        'c1710000-0000-4000-8000-000000000102',
        'c1710000-0000-4000-8000-000000000103'
      )
      order by job_id, reminder_type
    `).trim();
    expect(second).toBe(rows);
  } finally {
    localSql("update public.platform_settings set sms_enabled = false where id = 1;");
    localSql(reminderCleanup);
  }
});

test("the payment deadline cron reopens an unpaid job", async ({ browser }) => {
  const { customer, driver, admin, jobId } = await assignedJob(browser, "driver", lane(4));
  localSql(`update public.jobs set payment_due_at = now() - interval '1 minute' where id = '${jobId}';`);
  const body = await cron("/api/cron/payment-deadlines");
  expect(body).toContain('"ok":true');
  const status = localSql(`select status from public.jobs where id = '${jobId}'`).trim();
  expect(status).toBe("open");
  await cron("/api/cron/auto-complete");
  await customer.context.close();
  await driver.context.close();
  await admin.context.close();
});

test("a card approved after the job reopens is released", async ({ browser }) => {
  const { customer, driver, admin, jobId } = await assignedJob(browser, "driver", lane(5));
  await customer.page.getByRole("button", { name: "Continue to payment" }).click();
  await customer.page.waitForURL(/checkout\.stripe\.com/, { timeout: 60_000 });
  const sessionId = localSql(`select checkout_session_id from public.job_payments where job_id = '${jobId}'`).trim();
  localSql(`update public.jobs set payment_due_at = now() - interval '1 minute' where id = '${jobId}';`);
  localSql(`select public.release_overdue_job('${jobId}'::uuid);`);
  await confirmSession(sessionId, "4242424242424242");
  const outcome = await waitForRow(
    `select outcome from public.payment_attempts where job_id = '${jobId}' and outcome = 'released_late'`,
    /released_late/,
  );
  expect(outcome.split("\n").filter(Boolean).every((row) => row === "released_late")).toBe(true);
  const payment = localSql(`select payment_status from public.jobs where id = '${jobId}'`).trim();
  expect(payment).not.toBe("authorized");
  expect(sessionId.startsWith("cs_")).toBe(true);
  await customer.context.close();
  await driver.context.close();
  await admin.context.close();
});

test("loading the item continues the trip and does not capture a penalty", async ({ browser }) => {
  const { customer, driver, admin, jobId } = await paidJob(browser, "4242424242424242", lane(6));
  await driver.page.goto(`/driver/jobs/${jobId}`);
  await driver.page.getByRole("button", { name: "Start trip", exact: true }).click();
  await driver.page.getByRole("button", { name: "Arrived at pickup" }).click();
  await saveProof(driver.page, "pickup");
  await driver.page.getByRole("button", { name: "Item loaded — head to drop-off" }).click();
  await waitForRow(`select status from public.jobs where id = '${jobId}'`, /^in_transit$/);
  await customer.page.goto(`/jobs/${jobId}`);
  await expect(customer.page.getByRole("button", { name: "Reject item" })).toHaveCount(0);
  const row = await waitForRow(
    `select j.payment_status || '|' || coalesce(j.captured_cents::text, 'none') || '|' || coalesce(j.trip_fee_cents::text, 'none') || '|' || (select count(*) from public.ledger_entries where job_id = '${jobId}') from public.jobs j where j.id = '${jobId}'`,
    /authorized\|none\|none\|0/,
  );
  expect(row).toBe("authorized|none|none|0");
  await customer.context.close();
  await driver.context.close();
  await admin.context.close();
});

test("a disputed job is not captured or transferred", async ({ browser }) => {
  const { customer, driver, admin, jobId } = await paidJob(browser, "4242424242424242", lane(7));
  await driveToDelivery(customer.page, driver.page, jobId);
  await dismissCookies(customer.page);
  await customer.page.getByRole("button", { name: "Report an Issue" }).click();
  await customer.page.locator("#report-category").selectOption("damaged");
  await customer.page.locator("#report-description").fill("The desk corner is cracked.");
  await customer.page.locator("#report-outcome").selectOption("repair");
  await customer.page.getByRole("button", { name: "Send report" }).click();
  await expect(customer.page.getByText("Report saved.")).toBeVisible();
  await customer.page.getByRole("button", { name: "Confirm delivery" }).click();
  await new Promise((resolve) => setTimeout(resolve, 3000));
  const payment = localSql(`select payment_status from public.jobs where id = '${jobId}'`).trim();
  expect(payment).not.toBe("captured");
  const transfers = localSql(`select count(*) from public.ledger_entries where job_id = '${jobId}' and stripe_transfer_id is not null`).trim();
  expect(transfers).toBe("0");
  await customer.context.close();
  await driver.context.close();
  await admin.context.close();
});

test("a refund before capture releases the card hold", async ({ browser }) => {
  const { customer, driver, admin, jobId } = await paidJob(browser, "4242424242424242", lane(8));
  const dollars = (Number(localSql(`select price_cents from public.jobs where id = '${jobId}'`).trim()) / 100).toFixed(2);
  await admin.page.goto(`/admin/requests/${jobId}`);
  await admin.page.locator("#refund-amount").fill(dollars);
  await admin.page.locator("#refund-reason").fill("Release the hold before capture");
  await admin.page.getByRole("button", { name: "Refund" }).click();
  await admin.page.waitForURL(/saved=1/);
  const payment = localSql(`select payment_status from public.jobs where id = '${jobId}'`).trim();
  expect(payment).toBe("canceled");
  await customer.context.close();
  await driver.context.close();
  await admin.context.close();
});

test("earnings stay held until payout setup, and an outside payment is labeled", async ({ browser }) => {
  const session = await assignedJob(browser, "driver2", lane(9));
  await session.customer.page.getByRole("button", { name: "Continue to payment" }).click();
  await payOnStripe(session.customer.page, "4242424242424242");
  await driveToDelivery(session.customer.page, session.driver.page, session.jobId);
  await session.customer.page.getByRole("button", { name: "Confirm delivery" }).click();
  const held = await waitForRow(
    `select status || '|' || coalesce(hold_reason, '') from public.ledger_entries where job_id = '${session.jobId}'`,
    /held_until_onboarding\|/,
  );
  expect(held).toContain("Needs payout setup");
  await session.driver.page.goto("/driver/earnings");
  await expect(session.driver.page.getByText("Earnings stay held until Stripe can pay you, unless an admin records an outside payment.")).toBeVisible();
  await session.admin.page.goto("/admin/payouts");
  const card = session.admin.page.locator("li").filter({ hasText: "held until onboarding" }).first();
  await card.getByLabel("Method").fill("cash");
  await card.getByLabel("Reference").fill("hand-1");
  await card.getByLabel("Reason").fill("Paid in person for this test");
  await card.getByRole("button", { name: "Record external payment" }).click();
  await expect(session.admin.page.getByText("Paid outside Stripe").first()).toBeVisible();
  await session.customer.context.close();
  await session.driver.context.close();
  await session.admin.context.close();
});

test("a refund before transfer reduces the ledger", async ({ browser }) => {
  const { customer, driver, admin, jobId } = await paidJob(browser, "4242424242424242", lane(10));
  await driveToDelivery(customer.page, driver.page, jobId);
  await customer.page.getByRole("button", { name: "Confirm delivery" }).click();
  await waitForRow(`select payment_status from public.jobs where id = '${jobId}'`, /captured/);
  const before = Number(localSql(`select amount_cents from public.ledger_entries where job_id = '${jobId}'`).trim());
  await admin.page.goto(`/admin/requests/${jobId}`);
  await admin.page.locator("#refund-amount").fill("10");
  await admin.page.locator("#refund-reason").fill("Partial refund before transfer");
  await admin.page.getByRole("button", { name: "Refund" }).click();
  await admin.page.waitForURL(/saved=1/);
  const after = Number(localSql(`select amount_cents from public.ledger_entries where job_id = '${jobId}'`).trim());
  expect(after).toBe(before - 1000);
  const recovery = localSql(`select count(*) from public.recovery_obligations where job_id = '${jobId}'`).trim();
  expect(recovery).toBe("0");
  await customer.context.close();
  await driver.context.close();
  await admin.context.close();
});

test("a refund after transfer records a recovery and does not deduct it", async ({ browser }) => {
  const { customer, driver, admin, jobId } = await paidJob(browser, "4242424242424242", lane(11));
  await driveToDelivery(customer.page, driver.page, jobId);
  await customer.page.getByRole("button", { name: "Confirm delivery" }).click();
  await waitForRow(`select payment_status from public.jobs where id = '${jobId}'`, /captured/);
  localSql(`
    update public.ledger_entries
    set status = 'transferred', transfer_status = 'created', stripe_transfer_id = 'tr_teststep5refund', available_on = now()
    where job_id = '${jobId}';
  `);
  const before = Number(localSql(`select amount_cents from public.ledger_entries where job_id = '${jobId}'`).trim());
  await admin.page.goto(`/admin/requests/${jobId}`);
  await admin.page.locator("#refund-amount").fill("10");
  await admin.page.locator("#refund-reason").fill("Refund after the transfer");
  await admin.page.getByRole("button", { name: "Refund" }).click();
  await admin.page.waitForURL(/saved=1/);
  const after = localSql(
    `select amount_cents || '|' || status from public.ledger_entries where job_id = '${jobId}'`,
  ).trim();
  expect(after).toBe(`${before}|recovery_due`);
  const recovery = localSql(
    `select status || '|' || amount_cents from public.recovery_obligations where job_id = '${jobId}'`,
  ).trim();
  expect(recovery).toBe("recovery_due|1000");
  await customer.context.close();
  await driver.context.close();
  await admin.context.close();
});

test("a test chargeback holds the ledger", async ({ browser }) => {
  const { customer, driver, admin, jobId } = await paidJob(browser, "4000000000000259", lane(12));
  await driveToDelivery(customer.page, driver.page, jobId);
  await customer.page.getByRole("button", { name: "Confirm delivery" }).click();
  const held = await waitForRow(
    `select l.status from public.ledger_entries l join public.card_disputes d on d.job_id = l.job_id where l.job_id = '${jobId}'`,
    /held|recovery_due/,
    90_000,
  );
  expect(held).toMatch(/held|recovery_due/);
  await admin.page.goto("/admin/payments");
  await expect(admin.page.getByRole("heading", { name: "Card disputes" })).toBeVisible();
  await customer.context.close();
  await driver.context.close();
  await admin.context.close();
});

test("an expired Checkout session can be started again", async ({ browser }) => {
  const { customer, driver, admin, jobId } = await assignedJob(browser, "driver", lane(13));
  await customer.page.getByRole("button", { name: "Continue to payment" }).click();
  await customer.page.waitForURL(/checkout\.stripe\.com/, { timeout: 60_000 });
  const first = localSql(`select checkout_session_id from public.job_payments where job_id = '${jobId}'`).trim();
  await stripe.checkout.sessions.expire(first);
  await customer.page.goto(`/jobs/${jobId}`);
  await customer.page.getByRole("button", { name: "Continue to payment" }).click();
  await customer.page.waitForURL(/checkout\.stripe\.com/, { timeout: 60_000 });
  const second = localSql(`select checkout_session_id from public.job_payments where job_id = '${jobId}'`).trim();
  expect(second.startsWith("cs_")).toBe(true);
  expect(second).not.toBe(first);
  await customer.context.close();
  await driver.context.close();
  await admin.context.close();
});

test("admin returned funds and conversation history stay isolated", async ({ browser }) => {
  const syntheticJob = "c5e50000-0000-4000-8000-000000000099";
  const syntheticThread = "c5e50000-0000-4000-8000-000000000098";
  const payoutId = "po_localreturncheck";
  localSql(`
    begin;
    insert into public.driver_bank_payouts (
      stripe_payout_id, driver_id, amount_cents, status, previous_status,
      failure_balance_transaction, failure_message, livemode, source, automatic, notify
    ) values (
      'po_localreturnfn',
      '1329f574-7068-4d02-b13b-8050505b87b1',
      111, 'failed', 'paid', 'txn_localreturnfn',
      'Rolled-back return check.', false, 'webhook', false, false
    );
    do $$
    declare
      admin_id uuid;
      customer_id uuid;
      seen text;
      audits integer;
    begin
      select id into admin_id from auth.users where right(regexp_replace(phone, '\\D', '', 'g'), 4) = '0126';
      select id into customer_id from auth.users where right(regexp_replace(phone, '\\D', '', 'g'), 4) = '0123';
      perform set_config('request.jwt.claim.sub', admin_id::text, true);
      perform set_config('request.jwt.claim.role', 'authenticated', true);
      perform set_config('request.jwt.claims', json_build_object('sub', admin_id::text, 'role', 'authenticated')::text, true);
      perform public.confirm_returned_funds('po_localreturnfn', 'txn_localreturnfn', false);
      select coalesce(return_funds_available::text, 'null') || '|' || status || '|' || amount_cents::text || '|' || previous_status
        into seen from public.driver_bank_payouts where stripe_payout_id = 'po_localreturnfn';
      if seen <> 'false|failed|111|paid' then
        raise exception 'unavailable result was %', seen;
      end if;
      perform public.confirm_returned_funds('po_localreturnfn', 'txn_localreturnfn', true);
      select coalesce(return_funds_available::text, 'null') || '|' || status || '|' || amount_cents::text || '|' || previous_status
        into seen from public.driver_bank_payouts where stripe_payout_id = 'po_localreturnfn';
      if seen <> 'true|failed|111|paid' then
        raise exception 'available result was %', seen;
      end if;
      select count(*) into audits from public.audit_log where action = 'confirm_returned_funds' and data->>'stripe_payout_id' = 'po_localreturnfn';
      if audits <> 2 then
        raise exception 'expected two audit rows, saw %', audits;
      end if;
      perform set_config('request.jwt.claim.sub', customer_id::text, true);
      perform set_config('request.jwt.claims', json_build_object('sub', customer_id::text, 'role', 'authenticated')::text, true);
      begin
        perform public.confirm_returned_funds('po_localreturnfn', 'txn_localreturnfn', false);
        raise exception 'a customer was allowed to check returned funds';
      exception
        when others then
          if sqlerrm <> 'only an admin can check returned funds' then
            raise;
          end if;
      end;
      select coalesce(return_funds_available::text, 'null') || '|' || status || '|' || amount_cents::text || '|' || previous_status
        into seen from public.driver_bank_payouts where stripe_payout_id = 'po_localreturnfn';
      if seen <> 'true|failed|111|paid' then
        raise exception 'unauthorized call changed the payout to %', seen;
      end if;
    end $$;
    rollback;
  `);
  const rolledBack = localSql(`select count(*) from public.driver_bank_payouts where stripe_payout_id = 'po_localreturnfn'`).trim();
  expect(rolledBack).toBe("0");

  const payoutsBefore = localSql(`select count(*) from public.driver_bank_payouts`).trim();
  const transfersBefore = localSql(`select count(*) from public.ledger_entries where stripe_transfer_id is not null`).trim();
  localSql(`
    insert into public.driver_bank_payouts (
      stripe_payout_id, driver_id, amount_cents, status, previous_status,
      failure_balance_transaction, failure_message, livemode, source, automatic, notify
    ) values (
      '${payoutId}',
      '1329f574-7068-4d02-b13b-8050505b87b1',
      111, 'failed', 'paid', 'txn_localreturncheck',
      'Synthetic return for the local check.', false, 'webhook', false, false
    );
  `);
  try {
    const admin = await signedIn(browser, people.admin);
    await admin.page.setViewportSize({ width: 1280, height: 900 });
    await admin.page.goto("/admin/payouts?includeTest=1");
    await expect(admin.page.getByText("Loading.")).toHaveCount(0);
    await expect(admin.page.getByText("$157.25 · Bank payout paid")).toBeVisible();
    await expect(admin.page.getByText("$40.00 · Bank payout pending")).toBeVisible();
    const card = admin.page.locator("li").filter({ hasText: payoutId });
    await expect(card.getByRole("button", { name: "Check returned funds" })).toBeVisible();
    await expect(card.getByText("It does not start a payout.")).toBeVisible();
    await admin.page.screenshot({ path: "test-results/admin-returned-funds-desktop.png", fullPage: true });
    await card.getByRole("button", { name: "Check returned funds" }).click();
    await expect(admin.page.getByText("Stripe could not confirm the returned funds. Nothing was changed.")).toBeVisible();
    const unchanged = localSql(
      `select status || '|' || previous_status || '|' || amount_cents::text || '|' || coalesce(return_funds_available::text, 'null') from public.driver_bank_payouts where stripe_payout_id = '${payoutId}'`,
    ).trim();
    expect(unchanged).toBe("failed|paid|111|null");
    const audits = localSql(
      `select count(*) from public.audit_log where action = 'confirm_returned_funds' and data->>'stripe_payout_id' = '${payoutId}'`,
    ).trim();
    expect(audits).toBe("0");
    expect(localSql(`select count(*) from public.driver_bank_payouts`).trim()).toBe(String(Number(payoutsBefore) + 1));
    expect(localSql(`select count(*) from public.ledger_entries where stripe_transfer_id is not null`).trim()).toBe(transfersBefore);
    const originals = localSql(
      `select stripe_payout_id || '|' || status || '|' || amount_cents::text || '|' || coalesce(previous_status, 'null') from public.driver_bank_payouts where stripe_payout_id in ('po_localshotpaid', 'po_localshotpend') order by stripe_payout_id`,
    ).trim();
    expect(originals).toBe("po_localshotpaid|paid|15725|null\npo_localshotpend|pending|4000|null");
    await admin.page.setViewportSize({ width: 390, height: 844 });
    await admin.page.goto("/admin/payouts?includeTest=1");
    await expect(admin.page.getByText("Loading.")).toHaveCount(0);
    await expect(admin.page.locator("li").filter({ hasText: payoutId }).getByRole("button", { name: "Check returned funds" })).toBeVisible();
    await admin.page.screenshot({ path: "test-results/admin-returned-funds-mobile.png", fullPage: true });

    const customer = await signedIn(browser, people.customer);
    await customer.page.goto("/admin/payouts?includeTest=1");
    await expect(customer.page.getByRole("button", { name: "Check returned funds" })).toHaveCount(0);
    await customer.context.close();

    localSql(`
      insert into public.jobs (
        id, customer_id, service, pickup_area, dropoff_area, description,
        stairs_pickup, elevator, help_loading, preferred_date, pricing_method, status, assigned_driver_id
      )
      select
        '${syntheticJob}', customer.id, 'delivery', 'Austell 30168', 'Lithia Springs 30122',
        'Synthetic closed conversation', 0, false, false, 'asap', 'fixed', 'cancelled', current_driver.id
      from auth.users customer
      join auth.users current_driver on right(regexp_replace(current_driver.phone, '\\D', '', 'g'), 4) = '0199'
      where right(regexp_replace(customer.phone, '\\D', '', 'g'), 10) = '5555550301';
      insert into public.message_threads (id, requester_id, driver_id, job_id, kind, closes_at)
      select '${syntheticThread}', j.customer_id, j.assigned_driver_id, j.id, 'job', now() - interval '1 hour'
      from public.jobs j where j.id = '${syntheticJob}';
      insert into public.messages (thread_id, sender_id, body)
      select '${syntheticThread}', j.customer_id, 'The desk is ready.'
      from public.jobs j where j.id = '${syntheticJob}';
      insert into public.messages (thread_id, sender_id, body)
      select '${syntheticThread}', earlier.id, 'I can take this one.'
      from auth.users earlier
      where right(regexp_replace(earlier.phone, '\\D', '', 'g'), 4) = '0125';
      insert into public.message_attachments (thread_id, storage_path, created_by)
      select '${syntheticThread}', '${syntheticThread}/photo.png', j.customer_id
      from public.jobs j where j.id = '${syntheticJob}';
    `);
    trackCleanupJob(cleanupRun, syntheticJob);

    await admin.page.setViewportSize({ width: 1280, height: 900 });
    await admin.page.goto("/admin/messages?includeTest=1");
    await expect(admin.page.getByRole("heading", { name: "All conversations" })).toBeVisible();
    await expect(admin.page.getByText("Loading.")).toHaveCount(0);
    await expect(admin.page.getByText("Conversations could not be loaded.")).toHaveCount(0);
    await admin.page.getByRole("link", { name: "Active", exact: true }).click();
    await admin.page.waitForURL(/filter=active/);
    await expect(admin.page.getByText("Loading.")).toHaveCount(0);
    await expect(admin.page.getByText("active").first()).toBeVisible();
    await expect(admin.page.getByText("Cancelled by")).toHaveCount(0);
    await admin.page.screenshot({ path: "test-results/admin-conversations-active-desktop.png", fullPage: true });
    await admin.page.getByRole("link", { name: "Completed", exact: true }).click();
    await admin.page.waitForURL(/filter=completed/);
    await expect(admin.page.getByText("Loading.")).toHaveCount(0);
    await expect(admin.page.getByText("completed").first()).toBeVisible();
    await expect(admin.page.getByText("Atlanta, 30306")).toBeVisible();
    await admin.page.screenshot({ path: "test-results/admin-conversations-completed-desktop.png", fullPage: true });
    await admin.page.getByRole("link", { name: "Cancelled", exact: true }).click();
    await admin.page.waitForURL(/filter=cancelled/);
    await expect(admin.page.getByText("Loading.")).toHaveCount(0);
    await expect(admin.page.getByText("earlier driver Bea")).toBeVisible();
    await expect(admin.page.getByText("Cancelled by Pickuply")).toBeVisible();
    await admin.page.screenshot({ path: "test-results/admin-conversations-cancelled-desktop.png", fullPage: true });
    await admin.page.setViewportSize({ width: 390, height: 844 });
    await admin.page.screenshot({ path: "test-results/admin-conversations-cancelled-mobile.png", fullPage: true });
    await admin.page.getByRole("link", { name: /Job in Austell 30168/ }).click();
    await admin.page.waitForURL(new RegExp(`/admin/messages/${syntheticThread}`));
    await expect(admin.page.getByText("Loading.")).toHaveCount(0);
    await expect(admin.page.getByText("The desk is ready.")).toBeVisible();
    await expect(admin.page.getByText("I can take this one.")).toBeVisible();
    await expect(admin.page.getByText("Earlier driver: Bea")).toBeVisible();
    await expect(admin.page.getByText("PNG image")).toBeVisible();
    await expect(admin.page.getByText("This conversation is closed.")).toBeVisible();
    await expect(admin.page.getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
    await expect(admin.page.getByRole("link", { name: "Deleted messages" })).toBeVisible();
    await admin.page.getByRole("button", { name: /Message actions for/ }).first().click();
    await expect(admin.page.getByRole("menuitem", { name: "Delete message" })).toBeVisible();
    await admin.page.screenshot({ path: "test-results/admin-thread-loaded-mobile.png", fullPage: true });
    await admin.page.setViewportSize({ width: 1280, height: 900 });
    await admin.page.screenshot({ path: "test-results/admin-thread-loaded-desktop.png", fullPage: true });
    await admin.context.close();
  } finally {
    localSql(`delete from public.driver_bank_payouts where stripe_payout_id = '${payoutId}';`);
  }
});

test("a confirmed booking sends one optional detail message and leaves the price alone", async ({ browser }) => {
  const session = await paidJob(browser, "4242424242424242", people.customer);
  const page = session.customer.page;
  const booking = `select status || '|' || coalesce(price_cents::text, 'none') || '|' || coalesce(payment_status, 'none') from public.jobs where id = '${session.jobId}'`;
  const before = localSql(booking).trim();
  await page.goto(`/jobs/${session.jobId}?paid=return`);
  const dialog = page.getByRole("dialog", { name: "Booking confirmed" });
  await expect(dialog).toBeVisible();
  const send = dialog.getByRole("button", { name: "Send message" });
  await expect(send).toBeDisabled();
  await dialog.getByRole("button", { name: "Not now" }).click();
  await expect(dialog).toHaveCount(0);
  expect(localSql(booking).trim()).toBe(before);
  await page.evaluate((jobId) => sessionStorage.removeItem(`pickuply-booking-chat:${jobId}`), session.jobId);
  await page.goto(`/jobs/${session.jobId}?paid=return`);
  await expect(dialog).toBeVisible();
  const box = dialog.getByRole("textbox", { name: "Message to your driver" });
  const template = await box.inputValue();
  expect(template).toContain("Pickup address:");
  expect(template).not.toContain("30168");
  await box.fill(template.replace("Pickup address:", "Pickup address: 100 Main Street"));
  await expect(send).toBeEnabled();
  let posts = 0;
  await page.route(/\/api\/messages\/[0-9a-f-]+$/i, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts += 1;
    if (posts === 1) {
      return route.fulfill({ status: 400, contentType: "application/json", body: "{\"ok\":false}" });
    }
    if (posts === 2) await new Promise((resolve) => setTimeout(resolve, 700));
    return route.continue();
  });
  await send.click();
  await expect(dialog.getByText("That message could not be sent. You can try again.")).toBeVisible();
  expect(localSql(booking).trim()).toBe(before);
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('[role="dialog"] button')].find((item) =>
      item.textContent?.includes("Send message"),
    );
    if (!(button instanceof HTMLButtonElement)) return;
    button.click();
    button.click();
  });
  await expect(dialog).toHaveCount(0, { timeout: 20_000 });
  await expect(page).toHaveURL(/#messages/);
  await expect(page.getByText("100 Main Street")).toBeVisible();
  expect(posts).toBe(2);
  expect(localSql(booking).trim()).toBe(before);
  const saved = localSql(
    `select count(*) from public.messages message join public.message_threads thread on thread.id = message.thread_id where thread.job_id = '${session.jobId}' and message.body like '%100 Main Street%'`,
  ).trim();
  expect(saved).toBe("1");
  const notice = localSql(
    `select case when settings.message_sms_enabled_at is null then 'off' else 'on' end || '|' || (select count(*)::text from public.transactional_sms sms where sms.job_id = '${session.jobId}' and sms.kind = 'message_alert') from public.platform_settings settings where settings.id = 1`,
  ).trim();
  if (notice.startsWith("on|")) expect(Number(notice.slice(3))).toBeGreaterThan(0);
  await session.driver.page.goto(`/driver/jobs/${session.jobId}`);
  await expect(session.driver.page.getByText("100 Main Street")).toBeVisible();
  await expect(session.driver.page.getByText("Confirm the pickup and drop-off")).toBeVisible();
  expect(localSql(booking).trim()).toBe(before);
  await session.customer.context.close();
  await session.driver.context.close();
  await session.admin.context.close();
});

async function paidJob(browser: Browser, card: string, customer: Person, expectAuthorized = true) {
  const session = await assignedJob(browser, "driver", customer);
  await session.customer.page.getByRole("button", { name: "Continue to payment" }).click();
  await payOnStripe(session.customer.page, card);
  if (expectAuthorized) {
    await waitForRow(`select payment_status from public.jobs where id = '${session.jobId}'`, /authorized/);
    await session.driver.page.goto(`/driver/jobs/${session.jobId}`);
    await expect(session.driver.page.getByText("Payment secured — you can start the trip.")).toBeVisible();
  }
  return session;
}

async function assignedJob(browser: Browser, who: "driver" | "driver2", customerPerson: Person) {
  const customer = await signedIn(browser, customerPerson);
  markTestCustomer(customerPerson.phone);
  const driverPerson = people[who];
  const driver = await signedIn(browser, driverPerson);
  const admin = await signedIn(browser, people.admin);
  await onboard(driver.page, driverPerson.name);
  promoteAdmin();
  await admin.page.goto("/admin/drivers");
  await admin.page.getByRole("link", { name: new RegExp(driverPerson.name) }).click();
  await expect(admin.page.getByRole("button", { name: "Approve driver" })).toBeVisible();
  const approveAnyway = admin.page.getByRole("checkbox", { name: "Approve anyway" });
  if (await approveAnyway.isVisible()) await approveAnyway.check();
  await admin.page.getByRole("button", { name: "Approve driver" }).click();
  await admin.page.waitForURL(/saved=1/, { timeout: 30_000 });
  if (who === "driver") await connectDriver(driver.page, driverPerson.phone);
  const jobId = await createRequest(customer.context, customerPerson);
  await publish(admin.page, jobId);
  await goOnline(driver.page);
  await driver.page.goto("/driver");
  const posted = driver.page
    .getByRole("listitem")
    .filter({ hasText: "Austell 30168 to Lithia Springs" });
  await expect(posted.first()).toBeVisible();
  await posted.first().getByRole("link", { name: "View Details & Send Offer" }).click();
  await expect(driver.page.getByRole("button", { name: "Accept posted price" })).toBeVisible();
  await driver.page.getByRole("button", { name: "Accept posted price" }).click();
  await expect(driver.page.getByText("Offer submitted successfully.")).toBeVisible();
  await customer.page.goto(`/jobs/${jobId}`);
  await customer.page.getByRole("button", { name: "Select & continue to payment" }).click();
  await customer.page.waitForURL(/checkout\.stripe\.com|[?&]error=/, { timeout: 60_000 });
  if (customer.page.url().includes("stripe.com")) await customer.page.goto(`/jobs/${jobId}`);
  await expect(customer.page.getByRole("heading", { name: "Driver assigned" })).toBeVisible();
  await expect(customer.page.getByRole("button", { name: "Continue to payment" })).toBeVisible();
  return { customer, driver, admin, jobId };
}

async function openPayoutSetup(page: Page) {
  await dismissCookies(page);
  const setup = page.getByRole("button", { name: /^(Set up payouts|Finish payout setup|Review payout setup)$/ });
  await Promise.all([
    page.waitForURL((url) => url.hostname.endsWith("stripe.com"), { timeout: 60_000, waitUntil: "commit" }),
    setup.click({ noWaitAfter: true, timeout: 30_000 }),
  ]);
  await expect(page.getByRole("button", { name: "Use test phone number" })).toBeVisible({ timeout: 60_000 });
}

async function connectDriver(page: Page, phone: string) {
  await page.goto("/driver/earnings");
  await openPayoutSetup(page);
  const digits = phone.replace(/\D/g, "");
  const accountId = localSql(
    `select stripe_account_id from public.driver_connect_accounts where livemode = false and driver_id in (select id from auth.users where right(regexp_replace(phone, '\\D', '', 'g'), 10) = '${digits}')`,
  ).trim();
  expect(accountId.startsWith("acct_")).toBe(true);
  await page.goto("/driver/earnings");
  await expect(page.getByRole("heading", { name: "Finish payout setup" })).toBeVisible();
}

async function driveToDelivery(customer: Page, driver: Page, jobId: string) {
  await driver.goto(`/driver/jobs/${jobId}`);
  await expect(driver.getByRole("button", { name: "Start trip", exact: true })).toBeVisible();
  await driver.getByRole("button", { name: "Start trip", exact: true }).click();
  await expect(driver.getByRole("button", { name: "Arrived at pickup" })).toBeVisible();
  await driver.getByRole("button", { name: "Arrived at pickup" }).click();
  await saveProof(driver, "pickup");
  await driver.getByRole("button", { name: "Item loaded — head to drop-off" }).click();
  await waitForRow(`select status from public.jobs where id = '${jobId}'`, /^(item_check|in_transit)$/);
  await driver.goto(`/driver/jobs/${jobId}`);
  const proceed = driver.getByRole("button", { name: "Proceed to drop-off" });
  if (await proceed.isVisible().catch(() => false)) {
    await proceed.click();
    await waitForRow(`select status from public.jobs where id = '${jobId}'`, /^in_transit$/);
    await driver.goto(`/driver/jobs/${jobId}`);
  }
  await driver.getByRole("button", { name: "Arrived at drop-off" }).click();
  await saveProof(driver, "dropoff");
  await driver.getByRole("button", { name: "Delivered" }).click();
  await waitForRow(`select status from public.jobs where id = '${jobId}'`, /^delivered$/);
  await customer.goto(`/jobs/${jobId}`);
  await expect(customer.getByRole("button", { name: "Confirm Delivery" })).toBeVisible();
}

async function saveProof(page: Page, stage: "pickup" | "dropoff") {
  await page.locator("#proof-stage").selectOption(stage);
  await page.locator("#proof-photo-library").setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: png });
  await expect(page.getByRole("status").filter({ hasText: "Preparing your photo" })).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole("button", { name: "Save proof" }).click();
  await expect(page.getByText("Proof saved. It cannot be replaced.")).toBeVisible();
}

async function payOnStripe(page: Page, card: string) {
  await page.waitForURL(/checkout\.stripe\.com/, { timeout: 60_000 });
  const sessionId = new URL(page.url()).pathname.split("/").find((part) => part.startsWith("cs_"));
  if (!sessionId) throw new Error("The Checkout page did not include a session id.");
  await confirmSession(sessionId, card);
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  if (session.success_url) await page.goto(session.success_url);
}

async function confirmSession(sessionId: string, card: string) {
  const method = await stripe.paymentMethods.create({
    type: "card",
    card: { token: testToken(card) },
    billing_details: {
      name: "Casey Customer",
      email: "casey.customer@example.com",
      phone: "2015550123",
      address: { country: "US", postal_code: "30168" },
    },
  });
  try {
    await stripe.rawRequest("POST", `/v1/payment_pages/${sessionId}/confirm`, { payment_method: method.id });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (!/declined|card_error/i.test(message)) throw error;
  }
}

function testToken(card: string): string {
  if (card.startsWith("4000000000000002")) return "tok_chargeDeclined";
  if (card.startsWith("4000000000000259")) return "tok_createDispute";
  return "tok_visa";
}

async function cron(pathname: string) {
  const response = await fetch(`http://127.0.0.1:3000${pathname}`, {
    headers: { authorization: `Bearer ${process.env.CRON_SECRET ?? ""}` },
  });
  const body = await response.text();
  expect(response.ok, body).toBe(true);
  return body;
}

async function waitForRow(sql: string, pattern: RegExp, timeout = 45_000) {
  const started = Date.now();
  let last = "";
  while (Date.now() - started < timeout) {
    last = localSql(sql).trim();
    if (pattern.test(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error(`Timed out. Last row: ${last}`);
}

async function dismissCookies(page: Page) {
  const cookies = page.getByRole("button", { name: "Reject optional cookies" });
  if (await cookies.isVisible({ timeout: 3_000 }).catch(() => false)) await cookies.click();
}

function savedSession(phone: string): string {
  const directory = path.join(os.tmpdir(), "pickuply-e2e-auth");
  mkdirSync(directory, { recursive: true });
  return path.join(directory, `${phone.slice(-4)}.json`);
}

async function signedIn(browser: Browser, person: Person) {
  await ensureLocalTestSession(person);
  const sessionFile = savedSession(person.phone);
  const context = await browser.newContext(existsSync(sessionFile) ? { storageState: sessionFile } : {});
  const page = await context.newPage();
  page.setDefaultTimeout(45_000);
  page.setDefaultNavigationTimeout(45_000);
  if (existsSync(sessionFile)) {
    await page.goto("/account");
    await dismissCookies(page);
    if (page.url().includes("/login/name")) {
      await finishName(page, person);
      await context.storageState({ path: sessionFile });
    }
    if (!page.url().includes("/login")) return { context, page };
  }
  await page.goto("/login");
  await dismissCookies(page);
  await page.getByLabel("Mobile number").fill(person.phone);
  await page.getByRole("button", { name: "Text me a code" }).click();
  await page.getByLabel("6-digit code").fill(person.code, { timeout: 20_000 });
  await dismissCookies(page);
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await page.waitForURL((url) => url.pathname !== "/login", { timeout: 20_000 });
  if (page.url().includes("/login/name")) await finishName(page, person);
  await context.storageState({ path: sessionFile });
  return { context, page };
}

async function onboard(page: Page, name: string) {
  await page.goto("/driver/onboarding", { waitUntil: "commit", timeout: 30_000 });
  const destination = await Promise.race([
    page.waitForURL((url) => url.pathname === "/driver", { timeout: 20_000, waitUntil: "commit" }).then(() => "home" as const),
    page.getByLabel("Your name").waitFor({ state: "visible", timeout: 20_000 }).then(() => "form" as const),
  ]).catch(() => "unknown" as const);
  if (destination !== "form" || !page.url().includes("/driver/onboarding")) return;
  await dismissCookies(page);
  await page.getByLabel("Your name").fill(name, { timeout: 20_000 });
  const email = page.getByLabel("Email address");
  if ((await email.inputValue()) === "") {
    const nameParts = name.trim().split(/\s+/);
    await email.fill(`${(nameParts[0] ?? "driver").toLowerCase()}.${(nameParts[1] ?? "driver").toLowerCase()}@pickuply.test`);
  }
  await page.getByLabel("Street", { exact: true }).fill("10 Test Street");
  await page.getByLabel("Home ZIP code", { exact: true }).fill("30106");
  await expect(page.getByLabel("City", { exact: true })).toHaveValue("Austell");
  await page.locator("#coverage-city").fill("Austell", { timeout: 20_000 });
  await page.locator("#coverage-city-results").getByRole("button", { name: "Austell", exact: true }).click();
  await page.locator("#vehicleType").selectOption("pickup");
  await page.getByRole("radio", { name: "Light load" }).check();
  await page.locator("#licenseExpires").fill("2027-12-31");
  const photo = { name: "photo.png", mimeType: "image/png", buffer: png };
  await page.locator("#profilePhoto-library").setInputFiles(photo);
  await page.locator("#licensePhoto-library").setInputFiles(photo);
  await expect(page.getByRole("status").filter({ hasText: "Preparing your photo" })).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole("checkbox", { name: "Pickuply can contact me about this application." }).check();
  await page.getByRole("checkbox", { name: /Pickuply Driver Terms/ }).check();
  await expect(page.getByText("Required photos and terms are ready.")).toBeVisible();
  await page.getByRole("button", { name: "Submit application" }).click();
  await page.waitForURL(/\/driver\?saved=applied/);
}

function promoteAdmin() {
  localSql(
    "update public.profiles p set role = 'admin' from auth.users u where p.id = u.id and u.phone in ('15555550126', '+15555550126');",
  );
}

async function finishName(page: Page, person: Person) {
  await dismissCookies(page);
  const nameParts = person.name.trim().split(/\s+/);
  await page.getByLabel("First name").fill(nameParts[0] ?? "");
  const lastName = page.getByLabel("Last name");
  if (await lastName.count()) await lastName.fill(nameParts.slice(1).join(" "));
  await page.getByRole("checkbox", { name: /Terms and Privacy/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL((url) => !url.pathname.includes("/login"), { timeout: 20_000 });
}

function markTestCustomer(phone: string) {
  const digits = phone.replace(/\D/g, "");
  const marked = localSql(`
    update public.profiles p set is_test = true
    from auth.users u
    where p.id = u.id and right(regexp_replace(u.phone, '\\D', '', 'g'), 10) = '${digits}';
    select p.is_test::text
    from public.profiles p
    join auth.users u on u.id = p.id
    where right(regexp_replace(u.phone, '\\D', '', 'g'), 10) = '${digits}';
  `).trim();
  if (marked !== "true") throw new Error("The scenario customer was not marked as a local test account.");
}

async function ensureLocalTestSession(person: Person) {
  const sessionFile = savedSession(person.phone);
  if (existsSync(sessionFile) || !person.phone.startsWith("55555503")) return;
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
  const phone = `+1${person.phone}`;
  const headers = { apikey: anon, Authorization: `Bearer ${anon}`, "Content-Type": "application/json" };
  const sent = await fetch(`${base}/auth/v1/otp`, { method: "POST", headers, body: JSON.stringify({ phone }) });
  if (!sent.ok) throw new Error(`Local test sign-in could not start (${sent.status}).`);
  const verified = await fetch(`${base}/auth/v1/verify`, {
    method: "POST",
    headers,
    body: JSON.stringify({ type: "sms", phone, token: person.code }),
  });
  const session = (await verified.json()) as { access_token?: string };
  if (!verified.ok || !session.access_token) throw new Error(`Local test sign-in was rejected (${verified.status}).`);
  const value = `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
  writeFileSync(
    sessionFile,
    JSON.stringify({
      cookies: [
        {
          name: "sb-127-auth-token",
          value,
          domain: "127.0.0.1",
          path: "/",
          expires: Math.floor(Date.now() / 1000) + 60 * 60 * 24,
          httpOnly: false,
          secure: false,
          sameSite: "Lax",
        },
      ],
      origins: [],
    }),
  );
}

async function createRequest(context: BrowserContext, person: Person) {
  const requestId = crypto.randomUUID();
  trackCleanupJob(cleanupRun, requestId);
  const response = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/create_customer_request`, {
    method: "POST",
    headers: {
      apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
      Authorization: `Bearer ${await accessToken(context)}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      request_id: requestId,
      payload: {
        service: "delivery",
        description: "TEST stripe desk",
        pieces: "1",
        size: "medium",
        item_value_cents: "0",
        already_paid: false,
        seller_holding: true,
        wants_item_check: false,
        stairs_pickup: "0",
        stairs_dropoff: "0",
        elevator: false,
        help_loading: false,
        preferred_date: "asap",
        pricing_method: "fixed",
        offer_cents: "15000",
        budget_min_cents: null,
        budget_max_cents: null,
        source: "other",
        zone_slug: "west_metro",
        pickup_area: "Austell 30168",
        dropoff_area: "Lithia Springs 30122",
        pickup_address: "100 Market Street, Austell, GA 30168",
        dropoff_address: "200 Oak Street, Lithia Springs, GA 30122",
        customer_name: person.name,
        customer_phone: `+1${person.phone}`,
      },
    }),
  });
  const body = await response.text();
  expect(response.ok, body).toBe(true);
  return requestId;
}

async function accessToken(context: BrowserContext) {
  const cookies = await context.cookies();
  const raw = cookies
    .filter((cookie) => cookie.name.includes("auth-token"))
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }))
    .map((cookie) => cookie.value)
    .join("");
  if (!raw) throw new Error("The local session cookie is missing.");
  const decoded = raw.startsWith("base64-")
    ? Buffer.from(raw.slice("base64-".length), "base64url").toString("utf8")
    : decodeURIComponent(raw);
  const session = JSON.parse(
    decoded.startsWith("base64-") ? Buffer.from(decoded.slice("base64-".length), "base64url").toString("utf8") : decoded,
  ) as { access_token?: string };
  if (!session.access_token) throw new Error("The local session has no access token.");
  return session.access_token;
}

async function publish(_page: Page, jobId: string) {
  const status = localSql(`select status from public.jobs where id = '${jobId}'`).trim();
  expect(status).toBe("open");
}

async function goOnline(page: Page) {
  await page.goto("/driver");
  const terms = page.getByRole("button", { name: "Review and accept the updated Driver Terms" });
  if (await terms.isVisible().catch(() => false)) await terms.click();
  const online = page.getByRole("switch", { name: "You are Online" });
  if (!(await online.isVisible().catch(() => false))) {
    await page.getByRole("switch", { name: "You are Offline" }).click();
    await expect(online).toBeVisible();
  }
}

function localSql(sql: string) {
  return execFileSync("node", ["scripts/local-psql.mjs"], { encoding: "utf8", input: sql });
}
