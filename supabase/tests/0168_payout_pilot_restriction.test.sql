-- Single-driver payout pilot. Synthetic rows only. The transaction rolls back.

begin;

update public.platform_settings set payout_operating_mode = 'pilot' where id = 1;

create extension if not exists pgtap with schema extensions;
set local search_path to public, extensions;
select plan(41);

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

select pg_temp.make_user('c1680000-0000-4000-8000-000000000001', 'pilot-customer@pickuply.test');
select pg_temp.make_user('c1680000-0000-4000-8000-000000000002', 'pilot-sandbox@pickuply.test');
select pg_temp.make_user('c1680000-0000-4000-8000-000000000003', 'pilot-admin@pickuply.test');
select pg_temp.make_user('c1680000-0000-4000-8000-000000000004', 'pilot-second@pickuply.test');
select pg_temp.make_user('c1680000-0000-4000-8000-000000000005', 'pilot-live@pickuply.test');
select pg_temp.make_user('c1680000-0000-4000-8000-000000000006', 'pilot-test-admin@pickuply.test');
select pg_temp.make_user('c1680000-0000-4000-8000-000000000007', 'pilot-live-customer@pickuply.test');

update public.profiles set role = 'customer', full_name = 'Pilot Customer', is_test = true where id = 'c1680000-0000-4000-8000-000000000001';
update public.profiles set role = 'driver', full_name = 'Sandbox Driver', is_test = true where id = 'c1680000-0000-4000-8000-000000000002';
update public.profiles set role = 'admin', full_name = 'Pilot Admin', is_test = false where id = 'c1680000-0000-4000-8000-000000000003';
update public.profiles set role = 'driver', full_name = 'Second Sandbox', is_test = true where id = 'c1680000-0000-4000-8000-000000000004';
update public.profiles set role = 'driver', full_name = 'Live Driver', is_test = false where id = 'c1680000-0000-4000-8000-000000000005';
update public.profiles set role = 'admin', full_name = 'Test Admin', is_test = true where id = 'c1680000-0000-4000-8000-000000000006';
update public.profiles set role = 'customer', full_name = 'Live Customer', is_test = false where id = 'c1680000-0000-4000-8000-000000000007';

insert into public.drivers (profile_id, status, zone_id, is_online)
values
  ('c1680000-0000-4000-8000-000000000002', 'active', (select id from public.zones limit 1), true),
  ('c1680000-0000-4000-8000-000000000004', 'active', (select id from public.zones limit 1), true),
  ('c1680000-0000-4000-8000-000000000005', 'active', (select id from public.zones limit 1), true);

insert into public.driver_connect_accounts (driver_id, stripe_account_id, payouts_enabled, details_submitted, livemode, transfers_active)
values
  ('c1680000-0000-4000-8000-000000000002', 'acct_testpilot168a', true, true, false, true),
  ('c1680000-0000-4000-8000-000000000004', 'acct_testpilot168b', true, true, false, true),
  ('c1680000-0000-4000-8000-000000000005', 'acct_livepilot168c', true, true, true, true);

insert into public.jobs (
  id, customer_id, service, status, pickup_area, description, pieces, size, item_value_cents,
  stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents
) values
  ('c1680000-0000-4000-8000-000000000101', 'c1680000-0000-4000-8000-000000000001', 'junk', 'open', 'Atlanta, 30306', 'sandbox', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 8500),
  ('c1680000-0000-4000-8000-000000000102', 'c1680000-0000-4000-8000-000000000001', 'delivery', 'open', 'Suwanee, 30024', 'second', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 6000),
  ('c1680000-0000-4000-8000-000000000103', 'c1680000-0000-4000-8000-000000000007', 'delivery', 'open', 'Stone Mountain, 30083', 'live', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 6000);

update public.jobs
set status = 'completed', payment_status = 'captured', captured_cents = offer_cents, assigned_driver_id = 'c1680000-0000-4000-8000-000000000002'
where id = 'c1680000-0000-4000-8000-000000000101';
update public.jobs
set status = 'completed', payment_status = 'captured', captured_cents = offer_cents, assigned_driver_id = 'c1680000-0000-4000-8000-000000000004'
where id = 'c1680000-0000-4000-8000-000000000102';
update public.jobs
set status = 'completed', payment_status = 'captured', captured_cents = offer_cents, assigned_driver_id = 'c1680000-0000-4000-8000-000000000005'
where id = 'c1680000-0000-4000-8000-000000000103';

insert into public.ledger_entries (id, job_id, driver_id, amount_cents, status, stripe_transfer_id, transfer_status, available_on)
values
  ('c1680000-0000-4000-8000-000000000201', 'c1680000-0000-4000-8000-000000000101', 'c1680000-0000-4000-8000-000000000002', 7225, 'transferred', 'tr_pilot168a', 'created', now() - interval '1 hour'),
  ('c1680000-0000-4000-8000-000000000202', 'c1680000-0000-4000-8000-000000000102', 'c1680000-0000-4000-8000-000000000004', 5000, 'transferred', 'tr_pilot168b', 'created', now() - interval '1 hour'),
  ('c1680000-0000-4000-8000-000000000203', 'c1680000-0000-4000-8000-000000000103', 'c1680000-0000-4000-8000-000000000005', 5000, 'transferred', 'tr_pilot168c', 'created', now() - interval '1 hour');

insert into public.driver_bank_payouts (stripe_payout_id, driver_id, amount_cents, status, currency, livemode, source)
values ('po_pilot168keep', 'c1680000-0000-4000-8000-000000000002', 1000, 'paid', 'usd', false, 'historical');

select is(
  (select payout_pilot_driver_id from public.platform_settings where id = 1),
  null,
  'the pilot starts empty'
);
select ok(not public.payout_automation_enabled(), 'automated bank payouts stay off');
select is(
  (public.begin_payout_send('c1680000-0000-4000-8000-000000000002', false, 7225, '8527', 'ba_pilot168', false)->>'action'),
  'disabled',
  'automation off and no pilot pays nobody'
);
select is(
  (select count(*)::int from public.payout_candidates(false)),
  0,
  'an off switch with no pilot has no sandbox candidate'
);
select is(
  (select count(*)::int from public.payout_candidates(true)),
  0,
  'an off switch with no pilot has no live candidate'
);

select pg_temp.as_user('c1680000-0000-4000-8000-000000000003');
set local role authenticated;
select lives_ok(
  $$select public.set_payout_pilot('c1680000-0000-4000-8000-000000000005')$$,
  'a real admin can select one live driver'
);
select throws_ok(
  $$select public.set_payout_pilot('c1680000-0000-4000-8000-000000000002')$$,
  'that driver cannot be the payout pilot',
  'a production test account cannot be selected'
);
select pg_temp.as_user('c1680000-0000-4000-8000-000000000006');
select throws_ok(
  $$select public.set_payout_pilot('c1680000-0000-4000-8000-000000000005')$$,
  'only a real admin can choose the payout pilot',
  'a test admin cannot change the pilot'
);
select pg_temp.as_user('c1680000-0000-4000-8000-000000000001');
select throws_ok(
  $$select public.set_payout_pilot(null)$$,
  'only a real admin can choose the payout pilot',
  'a customer cannot change the pilot'
);
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', '', true);
select set_config('request.jwt.claims', '', true);

select is(
  (select count(*)::int from public.audit_log where action = 'set_payout_pilot' and actor_id = 'c1680000-0000-4000-8000-000000000003'),
  1,
  'selecting the pilot is audited'
);
select is(
  (public.begin_payout_send('c1680000-0000-4000-8000-000000000005', true, 5000, '8527', 'ba_pilot168', false)->>'action'),
  'disabled',
  'a selected pilot is not paid while automation is off'
);
select is(
  (select count(*)::int from public.payout_candidates(true)),
  0,
  'candidates stay empty while automation is off'
);

select pg_temp.as_user('c1680000-0000-4000-8000-000000000003');
set local role authenticated;
select lives_ok($$select public.set_automated_payouts(true)$$, 'a real admin can turn payouts on');
select throws_ok(
  $$select public.set_payout_pilot('c1680000-0000-4000-8000-000000000005')$$,
  'turn automated payouts off before changing the pilot driver',
  'the pilot cannot be changed while automation is on'
);
select throws_ok(
  $$select public.set_payout_pilot(null)$$,
  'turn automated payouts off before changing the pilot driver',
  'the pilot cannot be cleared while automation is on'
);
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', '', true);
select set_config('request.jwt.claims', '', true);

select is(
  (select driver_id from public.payout_candidates(true)),
  'c1680000-0000-4000-8000-000000000005'::uuid,
  'automation on with a pilot returns only that driver'
);
select is(
  (select count(*)::int from public.payout_candidates(false)),
  0,
  'a live pilot is not eligible in the sandbox mode'
);
select is(
  (public.begin_payout_send('c1680000-0000-4000-8000-000000000002', false, 7225, '8527', 'ba_pilot168', false)->>'action'),
  'refused',
  'a second driver stays excluded'
);
select is(
  (public.begin_payout_send('c1680000-0000-4000-8000-000000000004', false, 5000, '8527', 'ba_pilot168', false)->>'action'),
  'refused',
  'another manual-schedule driver is still excluded'
);
select is(
  (public.begin_payout_send('c1680000-0000-4000-8000-000000000005', false, 5000, '8527', 'ba_pilot168', false)->>'action'),
  'refused',
  'a live driver cannot be paid in sandbox mode'
);
select is(
  (public.begin_payout_send('c1680000-0000-4000-8000-000000000002', true, 7225, '8527', 'ba_pilot168', false)->>'action'),
  'refused',
  'a test account cannot be paid in production mode'
);

insert into public.driver_bank_payouts (stripe_payout_id, driver_id, amount_cents, status, currency, livemode, source)
values ('po_pilot168pend', 'c1680000-0000-4000-8000-000000000005', 5000, 'pending', 'usd', true, 'webhook');
select is(
  (public.begin_payout_send('c1680000-0000-4000-8000-000000000005', true, 5000, '8527', 'ba_pilot168', false)->>'action'),
  'blocked',
  'a pending payout blocks a second payout'
);
delete from public.driver_bank_payouts where stripe_payout_id = 'po_pilot168pend';

insert into public.driver_bank_payouts (stripe_payout_id, driver_id, amount_cents, status, currency, livemode, source)
values ('po_pilot168move', 'c1680000-0000-4000-8000-000000000005', 5000, 'in_transit', 'usd', true, 'webhook');
select is(
  (public.begin_payout_send('c1680000-0000-4000-8000-000000000005', true, 5000, '8527', 'ba_pilot168', false)->>'action'),
  'blocked',
  'an in-transit payout blocks a second payout'
);
delete from public.driver_bank_payouts where stripe_payout_id = 'po_pilot168move';

insert into public.payout_reconciliation_exceptions (driver_id, stripe_payout_id, amount_cents, reason)
values ('c1680000-0000-4000-8000-000000000005', 'po_pilot168keep', 5000, 'The pilot payout needs review.');
select is(
  (public.begin_payout_send('c1680000-0000-4000-8000-000000000005', true, 5000, '8527', 'ba_pilot168', false)->>'action'),
  'blocked',
  'an unresolved exception blocks a payout'
);
update public.payout_reconciliation_exceptions
set resolved_at = now()
where driver_id = 'c1680000-0000-4000-8000-000000000005' and resolved_at is null;

select is(
  (public.begin_payout_send('c1680000-0000-4000-8000-000000000005', true, 5000, '8527', 'ba_pilot168', false)->>'action'),
  'send',
  'the selected pilot can start one payout'
);
select is(
  (public.begin_payout_send('c1680000-0000-4000-8000-000000000005', true, 5000, '8527', 'ba_pilot168', false)->>'action'),
  'lookup',
  'a second attempt does not open another claim'
);
select is(
  (select count(*)::int from public.stripe_payout_claims where driver_id = 'c1680000-0000-4000-8000-000000000005' and state = 'sending'),
  1,
  'concurrent attempts leave one open claim'
);
select ok(
  public.payout_claim_is_clear((select id from public.stripe_payout_claims where driver_id = 'c1680000-0000-4000-8000-000000000005' and state = 'sending')),
  'the attempt is clear immediately before sending'
);

update public.platform_settings set automated_payouts_enabled = false where id = 1;
select ok(
  not public.payout_claim_is_clear((select id from public.stripe_payout_claims where driver_id = 'c1680000-0000-4000-8000-000000000005' and state = 'sending')),
  'turning automation off blocks the payout immediately before sending'
);
update public.platform_settings set automated_payouts_enabled = true where id = 1;

select pg_temp.as_user('c1680000-0000-4000-8000-000000000003');
set local role authenticated;
select lives_ok($$select public.set_automated_payouts(false)$$, 'a real admin can turn payouts off');
select lives_ok($$select public.set_payout_pilot(null)$$, 'a real admin can clear the pilot while automation is off');
select lives_ok($$select public.set_automated_payouts(true)$$, 'automation can be turned on after the pilot is cleared');
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', '', true);
select set_config('request.jwt.claims', '', true);

select is(
  (public.begin_payout_send('c1680000-0000-4000-8000-000000000005', true, 5000, '8527', 'ba_pilot168', true)->>'action'),
  'refused',
  'clearing the pilot cancels an unsent attempt'
);
select is(
  (select count(*)::int from public.stripe_payout_claims where driver_id = 'c1680000-0000-4000-8000-000000000005' and state = 'sending'),
  0,
  'the canceled attempt cannot be sent again'
);
select is(
  (public.begin_payout_send('c1680000-0000-4000-8000-000000000005', true, 5000, '8527', 'ba_pilot168', false)->>'action'),
  'refused',
  'automation on with no pilot pays nobody'
);
select is(
  (select count(*)::int from public.driver_bank_payouts where stripe_payout_id = 'po_pilot168keep'),
  1,
  'the pilot restriction does not delete an existing payout'
);
select is(
  (select amount_cents from public.ledger_entries where id = 'c1680000-0000-4000-8000-000000000201'),
  7225,
  'the pilot restriction does not change an earning'
);

update public.platform_settings
set automated_payouts_enabled = false,
    payout_pilot_driver_id = 'c1680000-0000-4000-8000-000000000002'
where id = 1;
update public.platform_settings set automated_payouts_enabled = true where id = 1;
select is(
  (select driver_id from public.payout_candidates(false)),
  'c1680000-0000-4000-8000-000000000002'::uuid,
  'a sandbox pilot is eligible only in sandbox mode'
);
select is(
  (select count(*)::int from public.payout_candidates(true)),
  0,
  'a sandbox pilot is excluded from production mode'
);
select is(
  (public.begin_payout_send('c1680000-0000-4000-8000-000000000002', false, 7225, '8527', 'ba_pilot168', false)->>'action'),
  'send',
  'the sandbox pilot can start one payout'
);
select is(
  (public.begin_payout_send('c1680000-0000-4000-8000-000000000004', false, 5000, '8527', 'ba_pilot168', false)->>'action'),
  'refused',
  'a second sandbox driver stays excluded'
);

select * from finish();
rollback;
