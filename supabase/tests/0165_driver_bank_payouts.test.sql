-- Bank payout claims, allocations, and the kill switch.
-- Synthetic rows only. The transaction rolls back.

begin;

update public.platform_settings set payout_operating_mode = 'pilot' where id = 1;

create extension if not exists pgtap with schema extensions;

set local search_path to public, extensions;

select plan(26);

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

create or replace function pg_temp.as_user(uid uuid)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', uid::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', uid::text, 'role', 'authenticated')::text, true);
end;
$$;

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

select pg_temp.make_user('c1650000-0000-4000-8000-000000000001', 'payout-customer@pickuply.test');
select pg_temp.make_user('c1650000-0000-4000-8000-000000000002', 'payout-driver@pickuply.test');
select pg_temp.make_user('c1650000-0000-4000-8000-000000000003', 'payout-admin@pickuply.test');
select pg_temp.make_user('c1650000-0000-4000-8000-000000000004', 'payout-driver-two@pickuply.test');
update public.profiles set role = 'customer', full_name = 'Payout Customer', is_test = true where id = 'c1650000-0000-4000-8000-000000000001';
update public.profiles set role = 'driver', full_name = 'Payout Driver', is_test = true where id = 'c1650000-0000-4000-8000-000000000002';
update public.profiles set role = 'admin', full_name = 'Payout Admin' where id = 'c1650000-0000-4000-8000-000000000003';
update public.profiles set role = 'driver', full_name = 'Second Driver', is_test = true where id = 'c1650000-0000-4000-8000-000000000004';

insert into public.drivers (profile_id, status, zone_id, is_online)
values
  ('c1650000-0000-4000-8000-000000000002', 'active', (select id from public.zones limit 1), true),
  ('c1650000-0000-4000-8000-000000000004', 'active', (select id from public.zones limit 1), true);

insert into public.driver_connect_accounts (driver_id, stripe_account_id, payouts_enabled, details_submitted, livemode, transfers_active)
values
  ('c1650000-0000-4000-8000-000000000002', 'acct_testpayout0165a', true, true, false, true),
  ('c1650000-0000-4000-8000-000000000004', 'acct_testpayout0165b', true, true, false, true);

insert into public.jobs (
  id, customer_id, service, status, pickup_area, description, pieces, size, item_value_cents,
  stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents
) values
  ('c1650000-0000-4000-8000-000000000101', 'c1650000-0000-4000-8000-000000000001', 'junk', 'open', 'Atlanta, 30306', 'one', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 8925),
  ('c1650000-0000-4000-8000-000000000102', 'c1650000-0000-4000-8000-000000000001', 'delivery', 'open', 'Suwanee, 30024', 'two', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 12389),
  ('c1650000-0000-4000-8000-000000000103', 'c1650000-0000-4000-8000-000000000001', 'delivery', 'open', 'Stone Mountain, 30083', 'three', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 10500),
  ('c1650000-0000-4000-8000-000000000104', 'c1650000-0000-4000-8000-000000000001', 'junk', 'open', 'Atlanta, 30306', 'dispute', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000);

update public.jobs
set status = 'completed', payment_status = 'captured', captured_cents = 8925, assigned_driver_id = 'c1650000-0000-4000-8000-000000000002'
where id = 'c1650000-0000-4000-8000-000000000101';
update public.jobs
set status = 'completed', payment_status = 'captured', captured_cents = 12389, assigned_driver_id = 'c1650000-0000-4000-8000-000000000004'
where id in ('c1650000-0000-4000-8000-000000000102', 'c1650000-0000-4000-8000-000000000103');
update public.jobs
set status = 'completed', payment_status = 'captured', captured_cents = 5000, assigned_driver_id = 'c1650000-0000-4000-8000-000000000002'
where id = 'c1650000-0000-4000-8000-000000000104';

insert into public.ledger_entries (id, job_id, driver_id, amount_cents, status, stripe_transfer_id, transfer_status, available_on)
values
  ('c1650000-0000-4000-8000-000000000201', 'c1650000-0000-4000-8000-000000000101', 'c1650000-0000-4000-8000-000000000002', 7225, 'transferred', 'tr_test0165victoria', 'created', now() - interval '1 hour'),
  ('c1650000-0000-4000-8000-000000000202', 'c1650000-0000-4000-8000-000000000102', 'c1650000-0000-4000-8000-000000000004', 10200, 'transferred', 'tr_test0165yvonne', 'created', now() - interval '2 hours'),
  ('c1650000-0000-4000-8000-000000000203', 'c1650000-0000-4000-8000-000000000103', 'c1650000-0000-4000-8000-000000000004', 8500, 'transferred', 'tr_test0165adeyemi', 'created', now() - interval '1 hour'),
  ('c1650000-0000-4000-8000-000000000204', 'c1650000-0000-4000-8000-000000000104', 'c1650000-0000-4000-8000-000000000002', 4000, 'transferred', 'tr_test0165dispute', 'created', now() - interval '1 hour');

insert into public.job_reports (id, job_id, reporter_id, category, description, outcome_wanted)
values ('c1650000-0000-4000-8000-000000000301', 'c1650000-0000-4000-8000-000000000104', 'c1650000-0000-4000-8000-000000000001', 'damaged', 'The item was damaged.', 'refund');
insert into public.job_disputes (job_id, report_id, payout_hold)
values ('c1650000-0000-4000-8000-000000000104', 'c1650000-0000-4000-8000-000000000301', true);

select ok(not public.payout_automation_enabled(), 'automated bank payouts start off');

select is(
  public.begin_payout_send('c1650000-0000-4000-8000-000000000002', false, 7225, '9297', 'ba_test165', false)->>'action',
  'disabled',
  'the kill switch blocks a new payout'
);

update public.platform_settings
set payout_pilot_driver_id = 'c1650000-0000-4000-8000-000000000002'
where id = 1;

select pg_temp.as_user('c1650000-0000-4000-8000-000000000003');
set local role authenticated;
select lives_ok($$select public.set_automated_payouts(true)$$, 'a real admin can turn payouts on');
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', '', true);
select set_config('request.jwt.claims', '', true);

select is(
  public.begin_payout_send('c1650000-0000-4000-8000-000000000002', false, 7225, '9297', 'ba_test165', false)->>'action',
  'send',
  'one job opens a single payout attempt'
);

select is(
  (select count(*)::int from public.stripe_payout_claims where driver_id = 'c1650000-0000-4000-8000-000000000002' and state = 'sending'),
  1,
  'a second concurrent attempt does not open another claim'
);

select is(
  public.begin_payout_send('c1650000-0000-4000-8000-000000000002', false, 7225, '9297', 'ba_test165', false)->>'action',
  'lookup',
  'the open attempt is resumed instead of duplicated'
);

select ok(
  public.payout_claim_is_clear((select id from public.stripe_payout_claims where driver_id = 'c1650000-0000-4000-8000-000000000002' and state = 'sending')),
  'the attempt is still clear immediately before sending'
);

select ok(
  public.record_claimed_payout(
    (select id from public.stripe_payout_claims where driver_id = 'c1650000-0000-4000-8000-000000000002' and state = 'sending'),
    'po_test0165victoria', 'pending', 7225, '2026-12-08', 'standard', false,
    'Capital One', '9297', null, null, 0, now(), 'Stripe''s expected arrival date is December 8, 2026.'
  ),
  'the payout is saved and allocated'
);

select is(
  public.ledger_payout_remaining('c1650000-0000-4000-8000-000000000201'),
  0,
  'allocated earnings are not waiting for another payout'
);

select public.apply_payout_webhook(
  'acct_testpayout0165a', 'po_test0165victoria', 'paid', 7225, '2026-12-08', 'standard', false,
  null, null, null, 0, now(), 'Stripe''s expected arrival date is December 8, 2026.'
);
select public.apply_payout_webhook(
  'acct_testpayout0165a', 'po_test0165victoria', 'pending', 7225, '2026-12-08', 'standard', false,
  null, null, null, 0, now() - interval '1 day', null
);
select is(
  (select status from public.driver_bank_payouts where stripe_payout_id = 'po_test0165victoria'),
  'paid',
  'a late pending event does not undo a paid payout'
);

select is(
  (public.classify_payout_match('c1650000-0000-4000-8000-000000000004', 18700)->>'outcome'),
  'unique',
  'two earnings that add up once match Pariz''s combined payout'
);

select is(
  (public.apply_historical_payout(
    'c1650000-0000-4000-8000-000000000004', 'po_test0165pariz', 18700, '2026-12-04', false, '8527', 'Visa'
  )->>'outcome'),
  'matched',
  'the historical match records both jobs and does not notify'
);

select is(
  (select count(*)::int from public.notifications where kind in ('payout_initiated', 'payout_paid', 'payout_failed') and profile_id = 'c1650000-0000-4000-8000-000000000004'),
  0,
  'a historical match does not text or notify the driver'
);

update public.job_disputes set resolved_at = now() where job_id = 'c1650000-0000-4000-8000-000000000104';
select is(
  public.begin_payout_send('c1650000-0000-4000-8000-000000000002', false, 4000, '9297', 'ba_test165', false)->>'action',
  'send',
  'a resolved dispute can be included'
);
update public.job_disputes set resolved_at = null where job_id = 'c1650000-0000-4000-8000-000000000104';
select public.cancel_payout_claim(
  (select id from public.stripe_payout_claims where driver_id = 'c1650000-0000-4000-8000-000000000002' and state = 'sending' order by created_at desc limit 1),
  'test cancel'
);

select is(
  public.begin_payout_send('c1650000-0000-4000-8000-000000000002', false, 4000, '9297', 'ba_test165', false)->>'action',
  'refused',
  'an open dispute blocks the payout'
);

select public.apply_payout_webhook(
  'acct_testpayout0165a', 'po_test0165failed', 'failed', 1000, null, 'standard', false,
  'account_closed', 'The bank account is closed.', null, 0, now(), null
);
select is(
  (select status from public.driver_bank_payouts where stripe_payout_id = 'po_test0165failed'),
  'failed',
  'a failed payout is stored as failed'
);
select is(
  (select count(*)::int from public.driver_payout_allocations where stripe_payout_id = 'po_test0165failed'),
  0,
  'a failed payout does not allocate earnings'
);

select public.apply_payout_webhook(
  'acct_testpayout0165a', 'po_test0165victoria', 'paid', 7225, '2026-12-08', 'standard', false,
  null, null, null, 0, now(), 'Stripe''s expected arrival date is December 8, 2026.'
);
select is(
  (select count(*)::int from public.driver_payout_allocations where stripe_payout_id = 'po_test0165victoria'),
  1,
  'a repeated paid webhook does not add another allocation'
);
select public.apply_payout_webhook(
  'acct_testpayout0165a', 'po_test0165victoria', 'failed', 7225, '2026-12-08', 'standard', false,
  'account_closed', 'The bank returned the payout.', null, 0, now(), null
);
select is(
  (select status from public.driver_bank_payouts where stripe_payout_id = 'po_test0165victoria'),
  'paid',
  'a failed event after paid stays paid under the current status rule'
);
select is(
  (select count(*)::int from public.driver_payout_allocations where stripe_payout_id = 'po_test0165victoria'),
  1,
  'a failed event after paid does not remove the existing allocation'
);

select public.apply_payout_webhook(
  'acct_testpayout0165a', 'po_test0165cancel', 'canceled', 1000, null, 'standard', false,
  null, null, null, 0, now(), null
);
select is(
  (select status from public.driver_bank_payouts where stripe_payout_id = 'po_test0165cancel'),
  'canceled',
  'a canceled payout is stored as canceled'
);
select is(
  (select count(*)::int from public.driver_payout_allocations where stripe_payout_id = 'po_test0165cancel'),
  0,
  'a canceled payout does not allocate earnings'
);

select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
set local role service_role;
select lives_ok(
  $$select public.record_cron_run('payouts', now() - interval '1 minute', now(), true, null)$$,
  'the payout job can record a run'
);
reset role;

select public.note_payout_exception(
  'c1650000-0000-4000-8000-000000000002', null, 1000, 'No usable bank account is on file.'
);
select public.note_payout_exception(
  'c1650000-0000-4000-8000-000000000002', null, 1000, 'No usable bank account is on file.'
);
select is(
  (select count(*) from public.payout_reconciliation_exceptions
    where driver_id = 'c1650000-0000-4000-8000-000000000002'
      and reason = 'No usable bank account is on file.'
      and resolved_at is null),
  1::bigint,
  'a repeated missing-bank notice stays one open exception'
);
select is(
  public.next_payout_status('failed', 'paid'),
  'failed',
  'a failed payout does not become paid'
);
select is(
  public.next_payout_status('paid', 'failed'),
  'paid',
  'a bank return after paid is not applied by the current status rule'
);

select * from finish();
rollback;
