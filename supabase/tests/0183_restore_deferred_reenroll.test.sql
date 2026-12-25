-- Pariz-style restore_deferred enrollment. Synthetic rows only. The transaction rolls back.

begin;

create extension if not exists pgtap with schema extensions;
set local search_path to public, extensions;
select plan(30);

do $$
declare
  sch text;
begin
  for sch in
    select n.nspname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname = 'ok'
  loop
    execute format('grant usage on schema %I to anon, authenticated, service_role', sch);
    execute format('grant execute on all functions in schema %I to anon, authenticated, service_role', sch);
  end loop;
end $$;

create or replace function pg_temp.make_user(uid uuid, email text)
returns void language plpgsql as $$
begin
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
  ) values (
    '00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated',
    email, 'test-hash', now(), '{"provider":"email","providers":["email"]}'::jsonb,
    '{}'::jsonb, now(), now(), uid::text, '', uid::text || '-email', uid::text || '-recovery'
  );
end;
$$;

select pg_temp.make_user('c1830000-0000-4000-8000-000000000001', 'defer-admin@pickuply.test');
select pg_temp.make_user('c1830000-0000-4000-8000-000000000002', 'defer-driver@pickuply.test');
select pg_temp.make_user('c1830000-0000-4000-8000-000000000003', 'defer-customer@pickuply.test');

update public.profiles set role = 'admin', full_name = 'Defer Admin', is_test = false where id = 'c1830000-0000-4000-8000-000000000001';
update public.profiles set role = 'driver', full_name = 'Defer Driver', is_test = false where id = 'c1830000-0000-4000-8000-000000000002';
update public.profiles set role = 'customer', full_name = 'Defer Customer', is_test = false where id = 'c1830000-0000-4000-8000-000000000003';

insert into public.drivers (profile_id, status, zone_id, is_online)
values ('c1830000-0000-4000-8000-000000000002', 'active', (select id from public.zones limit 1), true);

insert into public.driver_connect_accounts (driver_id, stripe_account_id, payouts_enabled, details_submitted, livemode, transfers_active)
values ('c1830000-0000-4000-8000-000000000002', 'acct_defer183', true, true, true, true);

insert into public.jobs (
  id, customer_id, service, status, pickup_area, description, pieces, size, item_value_cents,
  stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents
) values (
  'c1830000-0000-4000-8000-000000000101', 'c1830000-0000-4000-8000-000000000003', 'delivery', 'open',
  'Atlanta, 30306', 'one', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 17500
);

insert into public.ledger_entries (id, job_id, driver_id, amount_cents, status, stripe_transfer_id, transfer_status, available_on)
values (
  'c1830000-0000-4000-8000-000000000201', 'c1830000-0000-4000-8000-000000000101',
  'c1830000-0000-4000-8000-000000000002', 14875, 'transferred', 'tr_defer183', 'created', now()
);

insert into public.driver_payout_enrollments (
  driver_id, livemode, state, original_interval, original_delay_days, restore_pending, restore_error, restore_attempts, updated_at
) values (
  'c1830000-0000-4000-8000-000000000002', true, 'restore_deferred', 'daily', 2, true,
  'The pilot payout is still open. Restore the daily schedule only after it finishes.', 0,
  '2026-12-09T02:25:55.310Z'
);

create temporary table fee_snapshot as
select service_fee_bps, late_cancel_fee_cents, trip_fee_cents
from public.platform_settings
where id = 1;

update public.platform_settings
set automated_payouts_enabled = true,
    payout_operating_mode = 'all'
where id = 1;

select is(
  (select state from public.driver_payout_enrollments where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  'restore_deferred',
  'the pilot leftover stays restore_deferred'
);
select ok(
  not public.payout_rollout_allows('c1830000-0000-4000-8000-000000000002', true),
  'full mode does not pay a restore_deferred driver'
);
select is(
  (select count(*)::int from public.payout_candidates(true) where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  0,
  'the payout job skips a restore_deferred driver'
);
select is(
  (select count(*)::int from public.payout_enrollment_queue(true) where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  1,
  'full mode reconsiders a restore_deferred driver after the payout finished'
);

insert into public.driver_bank_payouts (stripe_payout_id, driver_id, amount_cents, status, currency, livemode, source)
values ('po_defer183open', 'c1830000-0000-4000-8000-000000000002', 14875, 'pending', 'usd', true, 'api');
select is(
  (select count(*)::int from public.payout_enrollment_queue(true) where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  0,
  'an open payout still blocks reenrollment'
);
select public.complete_payout_enrollment('c1830000-0000-4000-8000-000000000002');
select is(
  (select state from public.driver_payout_enrollments where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  'restore_deferred',
  'an open payout keeps the driver deferred'
);
delete from public.driver_bank_payouts where stripe_payout_id = 'po_defer183open';

insert into public.stripe_payout_claims (
  id, driver_id, livemode, amount_cents, idempotency_key, attempt_token, destination_last4, state
) values (
  'c1830000-0000-4000-8000-000000000301', 'c1830000-0000-4000-8000-000000000002', true, 14875,
  'payout:defer183', 'payatt_defer183', '8527', 'sending'
);
select is(
  (select count(*)::int from public.payout_enrollment_queue(true) where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  0,
  'an open claim still blocks reenrollment'
);
delete from public.stripe_payout_claims where id = 'c1830000-0000-4000-8000-000000000301';

select public.complete_payout_enrollment('c1830000-0000-4000-8000-000000000002');
select is(
  (select state from public.driver_payout_enrollments where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  'enrolled',
  'a cleared restore_deferred driver returns to enrolled'
);
select ok(
  public.payout_rollout_allows('c1830000-0000-4000-8000-000000000002', true),
  'full mode can pay the reenrolled driver'
);
select is(
  (select remaining_cents from public.payout_candidates(true) where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  14875,
  'the unpaid transferred earning is eligible after reenrollment'
);
select is(
  (public.begin_payout_send('c1830000-0000-4000-8000-000000000002', true, 14875, '8527', 'card_defer183', false)->>'action'),
  'send',
  'the existing claim path can start one payout'
);
select is(
  (public.begin_payout_send('c1830000-0000-4000-8000-000000000002', true, 14875, '8527', 'card_defer183', false)->>'action'),
  'lookup',
  'a second execution does not open another claim'
);

delete from public.stripe_payout_claims where driver_id = 'c1830000-0000-4000-8000-000000000002';

update public.driver_payout_enrollments
set state = 'restore_deferred',
    restore_pending = true,
    restore_error = 'The pilot payout is still open. Restore the daily schedule only after it finishes.',
    restore_attempts = 0,
    updated_at = now() - interval '31 minutes'
where driver_id = 'c1830000-0000-4000-8000-000000000002';
select public.payout_watchdog();
select is(
  (select restore_error from public.driver_payout_enrollments where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  'The deferred payout has finished. Enrollment or schedule restoration still needs to run.',
  'a stale deferral is surfaced after the payout finished'
);

select public.note_payout_restore_failure(
  'c1830000-0000-4000-8000-000000000002',
  'Stripe schedule restoration failed.'
);
select is(
  (select restore_attempts from public.driver_payout_enrollments where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  1,
  'a recovery failure increments restore attempts'
);
select is(
  (select restore_error from public.driver_payout_enrollments where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  'Stripe schedule restoration failed.',
  'a recovery failure is saved for the admin'
);

select pg_temp.make_user('c1830000-0000-4000-8000-000000000004', 'defer-excluded@pickuply.test');
select pg_temp.make_user('c1830000-0000-4000-8000-000000000005', 'defer-disabled@pickuply.test');
select pg_temp.make_user('c1830000-0000-4000-8000-000000000006', 'defer-pilot@pickuply.test');
update public.profiles set role = 'driver', full_name = 'Excluded Driver', is_test = false where id = 'c1830000-0000-4000-8000-000000000004';
update public.profiles set role = 'driver', full_name = 'Disabled Driver', is_test = false where id = 'c1830000-0000-4000-8000-000000000005';
update public.profiles set role = 'driver', full_name = 'Pilot Driver', is_test = false where id = 'c1830000-0000-4000-8000-000000000006';
insert into public.drivers (profile_id, status, zone_id, is_online)
values
  ('c1830000-0000-4000-8000-000000000004', 'active', (select id from public.zones limit 1), true),
  ('c1830000-0000-4000-8000-000000000005', 'active', (select id from public.zones limit 1), true),
  ('c1830000-0000-4000-8000-000000000006', 'active', (select id from public.zones limit 1), true);
insert into public.driver_connect_accounts (driver_id, stripe_account_id, payouts_enabled, details_submitted, livemode, transfers_active, disabled_reason)
values
  ('c1830000-0000-4000-8000-000000000004', 'acct_defer183ex', true, true, true, true, null),
  ('c1830000-0000-4000-8000-000000000005', 'acct_defer183dis', true, true, true, true, 'requirements.past_due'),
  ('c1830000-0000-4000-8000-000000000006', 'acct_defer183pilot', true, true, true, true, null);
insert into public.driver_payout_enrollments (
  driver_id, livemode, state, original_interval, original_delay_days, restore_pending, excluded_at, exclusion_reason
) values
  ('c1830000-0000-4000-8000-000000000004', true, 'excluded', 'daily', 2, false, now(), 'review'),
  ('c1830000-0000-4000-8000-000000000005', true, 'restore_deferred', 'daily', 2, true, null, null),
  ('c1830000-0000-4000-8000-000000000006', true, 'enrolled', 'daily', 2, false, null, null);

insert into public.driver_bank_payouts (stripe_payout_id, driver_id, amount_cents, status, currency, livemode, source)
values ('po_defer183pilot', 'c1830000-0000-4000-8000-000000000006', 5950, 'pending', 'usd', true, 'api');
select public.queue_payout_restorations();
select is(
  (select state from public.driver_payout_enrollments where driver_id = 'c1830000-0000-4000-8000-000000000006'),
  'restore_deferred',
  'a completed pilot payout path leaves restoration deferred while the payout is open'
);
update public.driver_bank_payouts set status = 'paid' where stripe_payout_id = 'po_defer183pilot';
select is(
  (select count(*)::int from public.payout_enrollment_queue(true) where driver_id = 'c1830000-0000-4000-8000-000000000006'),
  1,
  'full mode reconsiders the pilot leftover after that payout is paid'
);
select public.complete_payout_enrollment('c1830000-0000-4000-8000-000000000006');
select is(
  (select state from public.driver_payout_enrollments where driver_id = 'c1830000-0000-4000-8000-000000000006'),
  'enrolled',
  'the pilot leftover returns to enrolled after the payout finishes'
);

insert into public.driver_bank_payouts (stripe_payout_id, driver_id, amount_cents, status, currency, livemode, source)
values ('po_defer183failed', 'c1830000-0000-4000-8000-000000000002', 14875, 'failed', 'usd', true, 'api');
update public.driver_payout_enrollments
set state = 'restore_deferred', restore_pending = true, restore_error = null, updated_at = now()
where driver_id = 'c1830000-0000-4000-8000-000000000002';
select is(
  (select count(*)::int from public.payout_enrollment_queue(true) where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  1,
  'a failed payout does not block reenrollment'
);
delete from public.driver_bank_payouts where stripe_payout_id = 'po_defer183failed';

select is(
  (select count(*)::int from public.payout_enrollment_queue(true) where driver_id = 'c1830000-0000-4000-8000-000000000005'),
  0,
  'a disabled connected account is not reenrolled'
);
select is(
  (select count(*)::int from public.payout_enrollment_queue(true) where driver_id = 'c1830000-0000-4000-8000-000000000004'),
  0,
  'an intentionally excluded driver stays out of the enrollment queue'
);
select public.complete_payout_enrollment('c1830000-0000-4000-8000-000000000004');
select is(
  (select state from public.driver_payout_enrollments where driver_id = 'c1830000-0000-4000-8000-000000000004'),
  'excluded',
  'recovery does not enroll an excluded driver'
);

select public.complete_payout_enrollment('c1830000-0000-4000-8000-000000000002');
select is(
  (select remaining_cents from public.payout_candidates(true) where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  14875,
  'reenrolling does not change the unpaid transferred amount'
);
select is(
  (select service_fee_bps || ':' || late_cancel_fee_cents || ':' || trip_fee_cents from public.platform_settings where id = 1),
  (select service_fee_bps || ':' || late_cancel_fee_cents || ':' || trip_fee_cents from fee_snapshot),
  'the stored fees are unchanged'
);
insert into public.job_tips (id, job_id, customer_id, driver_id, amount_cents, status, paid_at)
values (
  'c1830000-0000-4000-8000-000000000401',
  'c1830000-0000-4000-8000-000000000101',
  'c1830000-0000-4000-8000-000000000003',
  'c1830000-0000-4000-8000-000000000002',
  5000,
  'succeeded',
  now()
);
select public.complete_payout_enrollment('c1830000-0000-4000-8000-000000000002');
select is(
  (select amount_cents from public.job_tips where id = 'c1830000-0000-4000-8000-000000000401'),
  5000,
  'reenrollment does not change a recorded tip'
);
select is(
  (select amount_cents from public.ledger_entries where id = 'c1830000-0000-4000-8000-000000000201'),
  14875,
  'reenrollment does not rewrite the transferred earning'
);

update public.driver_payout_enrollments
set state = 'enrolled', restore_pending = false, restore_error = null, updated_at = '2026-12-24T12:00:00Z'
where driver_id = 'c1830000-0000-4000-8000-000000000002';
select public.complete_payout_enrollment('c1830000-0000-4000-8000-000000000002');
select is(
  (select updated_at from public.driver_payout_enrollments where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  '2026-12-24T12:00:00Z'::timestamptz,
  'a second recovery does not rewrite an already enrolled row'
);

update public.driver_payout_enrollments
set state = 'restore_deferred',
    restore_pending = true,
    restore_error = 'The pilot payout is still open. Restore the daily schedule only after it finishes.',
    updated_at = now() - interval '10 minutes'
where driver_id = 'c1830000-0000-4000-8000-000000000002';
select public.payout_watchdog();
select is(
  (select restore_error from public.driver_payout_enrollments where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  'The pilot payout is still open. Restore the daily schedule only after it finishes.',
  'the admin alert stays quiet before 30 minutes'
);
update public.driver_payout_enrollments
set updated_at = now() - interval '31 minutes'
where driver_id = 'c1830000-0000-4000-8000-000000000002';
select public.payout_watchdog();
select is(
  (select restore_error from public.driver_payout_enrollments where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  'The deferred payout has finished. Enrollment or schedule restoration still needs to run.',
  'the 30-minute admin alert appears after the payout finished'
);
select public.complete_payout_enrollment('c1830000-0000-4000-8000-000000000002');
select ok(
  (select restore_error is null and state = 'enrolled' from public.driver_payout_enrollments where driver_id = 'c1830000-0000-4000-8000-000000000002'),
  'reenrolling clears the stale enrollment alert'
);

select * from finish();
rollback;
