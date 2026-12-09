-- Rollout modes, enrollment, and recovery state. Synthetic rows only. The transaction rolls back.

begin;

create extension if not exists pgtap with schema extensions;
set local search_path to public, extensions;
select plan(27);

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

select pg_temp.make_user('c1690000-0000-4000-8000-000000000001', 'rollout-admin@pickuply.test');
select pg_temp.make_user('c1690000-0000-4000-8000-000000000002', 'rollout-test-admin@pickuply.test');
select pg_temp.make_user('c1690000-0000-4000-8000-000000000003', 'rollout-live@pickuply.test');
select pg_temp.make_user('c1690000-0000-4000-8000-000000000004', 'rollout-second@pickuply.test');
select pg_temp.make_user('c1690000-0000-4000-8000-000000000005', 'rollout-sandbox@pickuply.test');
select pg_temp.make_user('c1690000-0000-4000-8000-000000000006', 'rollout-customer@pickuply.test');

update public.profiles set role = 'admin', full_name = 'Rollout Admin', is_test = false where id = 'c1690000-0000-4000-8000-000000000001';
update public.profiles set role = 'admin', full_name = 'Rollout Test Admin', is_test = true where id = 'c1690000-0000-4000-8000-000000000002';
update public.profiles set role = 'driver', full_name = 'Rollout Live', is_test = false where id = 'c1690000-0000-4000-8000-000000000003';
update public.profiles set role = 'driver', full_name = 'Rollout Second', is_test = false where id = 'c1690000-0000-4000-8000-000000000004';
update public.profiles set role = 'driver', full_name = 'Rollout Sandbox', is_test = true where id = 'c1690000-0000-4000-8000-000000000005';
update public.profiles set role = 'customer', full_name = 'Rollout Customer', is_test = false where id = 'c1690000-0000-4000-8000-000000000006';

insert into public.drivers (profile_id, status, zone_id, is_online)
values
  ('c1690000-0000-4000-8000-000000000003', 'active', (select id from public.zones limit 1), true),
  ('c1690000-0000-4000-8000-000000000004', 'active', (select id from public.zones limit 1), true),
  ('c1690000-0000-4000-8000-000000000005', 'active', (select id from public.zones limit 1), true);

insert into public.driver_connect_accounts (driver_id, stripe_account_id, payouts_enabled, details_submitted, livemode, transfers_active)
values
  ('c1690000-0000-4000-8000-000000000003', 'acct_rollout169a', true, true, true, true),
  ('c1690000-0000-4000-8000-000000000004', 'acct_rollout169b', true, true, true, true),
  ('c1690000-0000-4000-8000-000000000005', 'acct_rollout169c', true, true, false, true);

insert into public.jobs (
  id, customer_id, service, status, pickup_area, description, pieces, size, item_value_cents,
  stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents
) values
  ('c1690000-0000-4000-8000-000000000101', 'c1690000-0000-4000-8000-000000000006', 'delivery', 'open', 'Atlanta, 30306', 'one', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000),
  ('c1690000-0000-4000-8000-000000000102', 'c1690000-0000-4000-8000-000000000006', 'delivery', 'open', 'Decatur, 30030', 'two', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 6000);

insert into public.ledger_entries (id, job_id, driver_id, amount_cents, status, stripe_transfer_id, transfer_status, available_on)
values
  ('c1690000-0000-4000-8000-000000000201', 'c1690000-0000-4000-8000-000000000101', 'c1690000-0000-4000-8000-000000000003', 4250, 'transferred', 'tr_rollout169a', 'created', now()),
  ('c1690000-0000-4000-8000-000000000202', 'c1690000-0000-4000-8000-000000000102', 'c1690000-0000-4000-8000-000000000004', 5100, 'transferred', 'tr_rollout169b', 'created', now());

select is(
  (select payout_operating_mode from public.platform_settings where id = 1),
  'disabled',
  'the rollout starts disabled'
);

update public.platform_settings
set automated_payouts_enabled = true,
    payout_pilot_driver_id = 'c1690000-0000-4000-8000-000000000003'
where id = 1;
select is(
  (public.begin_payout_send('c1690000-0000-4000-8000-000000000003', true, 4250, '8527', 'card_rollout', false)->>'action'),
  'disabled',
  'disabled mode pays nobody even when the switch is on'
);

select pg_temp.as_user('c1690000-0000-4000-8000-000000000002');
set local role authenticated;
select throws_ok(
  $$select public.set_payout_operating_mode('pilot')$$,
  'only a real admin can change the payout mode',
  'a test admin cannot change the payout mode'
);
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', '', true);
select set_config('request.jwt.claims', '', true);

update public.platform_settings set automated_payouts_enabled = false where id = 1;
select pg_temp.as_user('c1690000-0000-4000-8000-000000000001');
set local role authenticated;
select lives_ok($$select public.set_payout_operating_mode('pilot')$$, 'a real admin can choose pilot mode');
select lives_ok($$select public.set_automated_payouts(true)$$, 'a real admin can turn payouts on in pilot mode');
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', '', true);
select set_config('request.jwt.claims', '', true);

select is(
  (select driver_id from public.payout_candidates(true)),
  'c1690000-0000-4000-8000-000000000003'::uuid,
  'pilot mode returns only the selected driver'
);
select is(
  (select count(*)::int from public.payout_candidates(false)),
  0,
  'pilot mode does not pay a sandbox driver from production'
);

update public.platform_settings set automated_payouts_enabled = false where id = 1;
select pg_temp.as_user('c1690000-0000-4000-8000-000000000001');
set local role authenticated;
select lives_ok($$select public.set_payout_operating_mode('all')$$, 'a real admin can choose full rollout');
select lives_ok($$select public.set_automated_payouts(true)$$, 'full mode can then be turned on');
select throws_ok(
  $$select public.set_payout_operating_mode('pilot')$$,
  'turn automated payouts off before changing the payout mode',
  'the mode cannot change while automation is on'
);
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', '', true);
select set_config('request.jwt.claims', '', true);

select is(
  (select count(*)::int from public.payout_candidates(true)),
  0,
  'full mode pays nobody before enrollment'
);

select public.save_payout_enrollment('c1690000-0000-4000-8000-000000000003', true, 'daily', 2);
select public.complete_payout_enrollment('c1690000-0000-4000-8000-000000000003');
select public.save_payout_enrollment('c1690000-0000-4000-8000-000000000004', true, 'daily', 2);
select public.complete_payout_enrollment('c1690000-0000-4000-8000-000000000004');
select is(
  (select count(*)::int from public.payout_candidates(true)),
  2,
  'full mode returns every enrolled live driver'
);
select is(
  (select count(*)::int from public.payout_candidates(false)),
  0,
  'full production mode excludes sandbox drivers'
);

insert into public.driver_bank_payouts (stripe_payout_id, driver_id, amount_cents, status, currency, livemode, source)
values ('po_rollout169paid', 'c1690000-0000-4000-8000-000000000005', 1000, 'paid', 'usd', false, 'historical');
select ok(
  not public.payout_history_is_clear('c1690000-0000-4000-8000-000000000005'),
  'an unallocated paid payout blocks enrollment'
);

insert into public.driver_bank_payouts (stripe_payout_id, driver_id, amount_cents, status, currency, livemode, source)
values ('po_rollout169open', 'c1690000-0000-4000-8000-000000000003', 4250, 'pending', 'usd', true, 'api');
select is(
  (public.begin_payout_send('c1690000-0000-4000-8000-000000000003', true, 4250, '8527', 'card_rollout', false)->>'action'),
  'blocked',
  'a pending payout blocks a duplicate'
);
delete from public.driver_bank_payouts where stripe_payout_id = 'po_rollout169open';

select is(
  (public.begin_payout_send('c1690000-0000-4000-8000-000000000003', true, 4250, '8527', 'card_rollout', false)->>'action'),
  'send',
  'an enrolled driver can start one payout'
);
select is(
  (public.begin_payout_send('c1690000-0000-4000-8000-000000000003', true, 4250, '8527', 'card_rollout', false)->>'action'),
  'lookup',
  'a second execution does not open another claim'
);

update public.platform_settings set automated_payouts_enabled = false where id = 1;
select is(
  (select state from public.driver_payout_enrollments where driver_id = 'c1690000-0000-4000-8000-000000000004'),
  'enrolled',
  'turning the switch off directly does not restore until the function runs'
);
select pg_temp.as_user('c1690000-0000-4000-8000-000000000001');
set local role authenticated;
select lives_ok($$select public.set_automated_payouts(false)$$, 'turning payouts off queues schedule restoration');
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', '', true);
select set_config('request.jwt.claims', '', true);
select is(
  (select state from public.driver_payout_enrollments where driver_id = 'c1690000-0000-4000-8000-000000000004'),
  'restore_pending',
  'an enrolled driver is marked for restoration when automation stops'
);

insert into public.driver_bank_payouts (stripe_payout_id, driver_id, amount_cents, status, currency, livemode, source)
values ('po_rollout169defer', 'c1690000-0000-4000-8000-000000000004', 5100, 'in_transit', 'usd', true, 'api');
select public.payout_watchdog();
select is(
  (select state from public.driver_payout_enrollments where driver_id = 'c1690000-0000-4000-8000-000000000004'),
  'restore_deferred',
  'an in-transit payout defers schedule restoration'
);
select ok(
  (select payout_watchdog_at is not null from public.platform_settings where id = 1),
  'the database watch records its own heartbeat'
);
select is(
  (select count(*)::int from public.audit_log where action = 'set_payout_operating_mode' and actor_id = 'c1690000-0000-4000-8000-000000000001'),
  2,
  'mode changes are audited'
);

select pg_temp.as_user('c1690000-0000-4000-8000-000000000001');
set local role authenticated;
select lives_ok(
  $$select public.set_payout_exclusion('c1690000-0000-4000-8000-000000000005', true, 'review')$$,
  'a real admin can exclude a driver'
);
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', '', true);
select set_config('request.jwt.claims', '', true);
select is(
  (select state from public.driver_payout_enrollments where driver_id = 'c1690000-0000-4000-8000-000000000005'),
  'excluded',
  'a driver who was never enrolled is excluded without changing Stripe'
);
select is(
  (select restore_pending from public.driver_payout_enrollments where driver_id = 'c1690000-0000-4000-8000-000000000005'),
  false,
  'an exclusion does not invent a schedule restoration'
);
select is(
  (select original_interval from public.driver_payout_enrollments where driver_id = 'c1690000-0000-4000-8000-000000000004'),
  'daily',
  'an open payout keeps the recorded original schedule'
);

select * from finish();
rollback;
