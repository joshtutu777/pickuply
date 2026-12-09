-- Synthetic historical allocation. The procedure is loaded in this same transaction.
-- Every change rolls back. This does not call Stripe.

begin;

create extension if not exists pgtap with schema extensions;
set local search_path to public, extensions;
select plan(23);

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

select pg_temp.make_user('c1690000-0000-4000-8000-000000000001', 'hist-customer@pickuply.test');
select pg_temp.make_user('c1690000-0000-4000-8000-000000000002', 'hist-driver@pickuply.test');
select pg_temp.make_user('c1690000-0000-4000-8000-000000000003', 'hist-admin@pickuply.test');
select pg_temp.make_user('c1690000-0000-4000-8000-000000000004', 'hist-other@pickuply.test');
select pg_temp.make_user('c1690000-0000-4000-8000-000000000005', 'hist-partial@pickuply.test');

update public.profiles set role = 'customer', full_name = 'Hist Customer', is_test = true where id = 'c1690000-0000-4000-8000-000000000001';
update public.profiles set role = 'driver', full_name = 'Hist Driver', is_test = true where id = 'c1690000-0000-4000-8000-000000000002';
update public.profiles set role = 'admin', full_name = 'Hist Admin', is_test = false where id = 'c1690000-0000-4000-8000-000000000003';
update public.profiles set role = 'driver', full_name = 'Other Driver', is_test = true where id = 'c1690000-0000-4000-8000-000000000004';
update public.profiles set role = 'driver', full_name = 'Partial Driver', is_test = true where id = 'c1690000-0000-4000-8000-000000000005';

insert into public.drivers (profile_id, status, zone_id, is_online)
values
  ('c1690000-0000-4000-8000-000000000002', 'active', (select id from public.zones limit 1), true),
  ('c1690000-0000-4000-8000-000000000004', 'active', (select id from public.zones limit 1), true),
  ('c1690000-0000-4000-8000-000000000005', 'active', (select id from public.zones limit 1), true);

insert into public.driver_connect_accounts (driver_id, stripe_account_id, payouts_enabled, details_submitted, livemode, transfers_active)
values
  ('c1690000-0000-4000-8000-000000000002', 'acct_histdriver', true, true, false, true),
  ('c1690000-0000-4000-8000-000000000004', 'acct_histother', true, true, false, true),
  ('c1690000-0000-4000-8000-000000000005', 'acct_histpartial', true, true, false, true);

insert into public.jobs (
  id, customer_id, service, status, pickup_area, description, pieces, size, item_value_cents,
  stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents
) values
  ('c1690000-0000-4000-8000-000000000101', 'c1690000-0000-4000-8000-000000000001', 'delivery', 'open', 'Atlanta, 30306', 'one', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 12000),
  ('c1690000-0000-4000-8000-000000000102', 'c1690000-0000-4000-8000-000000000001', 'delivery', 'open', 'Suwanee, 30024', 'two', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 10000),
  ('c1690000-0000-4000-8000-000000000103', 'c1690000-0000-4000-8000-000000000001', 'delivery', 'open', 'Stone Mountain, 30083', 'three', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 7000),
  ('c1690000-0000-4000-8000-000000000104', 'c1690000-0000-4000-8000-000000000001', 'junk', 'open', 'Atlanta, 30306', 'four', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000),
  ('c1690000-0000-4000-8000-000000000105', 'c1690000-0000-4000-8000-000000000001', 'junk', 'open', 'Atlanta, 30306', 'five', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000),
  ('c1690000-0000-4000-8000-000000000106', 'c1690000-0000-4000-8000-000000000001', 'delivery', 'open', 'Atlanta, 30306', 'six', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 12000);

update public.jobs set status = 'completed', payment_status = 'captured', captured_cents = offer_cents, assigned_driver_id = 'c1690000-0000-4000-8000-000000000002'
where id in ('c1690000-0000-4000-8000-000000000101', 'c1690000-0000-4000-8000-000000000102', 'c1690000-0000-4000-8000-000000000103');
update public.jobs set status = 'completed', payment_status = 'captured', captured_cents = offer_cents, assigned_driver_id = 'c1690000-0000-4000-8000-000000000004'
where id in ('c1690000-0000-4000-8000-000000000104', 'c1690000-0000-4000-8000-000000000105');
update public.jobs set status = 'completed', payment_status = 'captured', captured_cents = offer_cents, assigned_driver_id = 'c1690000-0000-4000-8000-000000000005'
where id = 'c1690000-0000-4000-8000-000000000106';

insert into public.ledger_entries (id, job_id, driver_id, amount_cents, status, stripe_transfer_id, transfer_status, available_on)
values
  ('c1690000-0000-4000-8000-000000000201', 'c1690000-0000-4000-8000-000000000101', 'c1690000-0000-4000-8000-000000000002', 10200, 'transferred', 'tr_hist102', 'created', now() - interval '3 hours'),
  ('c1690000-0000-4000-8000-000000000202', 'c1690000-0000-4000-8000-000000000102', 'c1690000-0000-4000-8000-000000000002', 8500, 'transferred', 'tr_hist85', 'created', now() - interval '2 hours'),
  ('c1690000-0000-4000-8000-000000000203', 'c1690000-0000-4000-8000-000000000103', 'c1690000-0000-4000-8000-000000000002', 5950, 'transferred', 'tr_hist595', 'created', now() - interval '1 hour'),
  ('c1690000-0000-4000-8000-000000000204', 'c1690000-0000-4000-8000-000000000104', 'c1690000-0000-4000-8000-000000000004', 4250, 'transferred', 'tr_hista', 'created', now() - interval '2 hours'),
  ('c1690000-0000-4000-8000-000000000205', 'c1690000-0000-4000-8000-000000000105', 'c1690000-0000-4000-8000-000000000004', 4250, 'transferred', 'tr_histb', 'created', now() - interval '1 hour'),
  ('c1690000-0000-4000-8000-000000000206', 'c1690000-0000-4000-8000-000000000106', 'c1690000-0000-4000-8000-000000000005', 10000, 'transferred', 'tr_histpart', 'created', now() - interval '1 hour');

insert into public.driver_bank_payouts (stripe_payout_id, driver_id, amount_cents, status, currency, livemode, source, automatic)
values
  ('po_hist187', 'c1690000-0000-4000-8000-000000000002', 18700, 'paid', 'usd', false, 'historical', false),
  ('po_hist59', 'c1690000-0000-4000-8000-000000000002', 5950, 'paid', 'usd', false, 'historical', false),
  ('po_histamb', 'c1690000-0000-4000-8000-000000000004', 4250, 'paid', 'usd', false, 'historical', false),
  ('po_histpart', 'c1690000-0000-4000-8000-000000000005', 5950, 'paid', 'usd', false, 'historical', false),
  ('po_histcur', 'c1690000-0000-4000-8000-000000000002', 10200, 'paid', 'usd', false, 'historical', false);

select pg_temp.as_user('c1690000-0000-4000-8000-000000000003');
set local role authenticated;

select is(
  (public.allocate_verified_historical_payout(
    'po_hist187',
    array['c1690000-0000-4000-8000-000000000201', 'c1690000-0000-4000-8000-000000000202']::uuid[],
    array[10200, 8500],
    array['tr_hist102', 'tr_hist85'],
    'acct_histdriver', 18700, false, false
  )->>'outcome'),
  'dry_run',
  'a verified 187.00 payout can be planned without writing'
);
select is(
  (select count(*)::int from public.driver_payout_allocations where stripe_payout_id = 'po_hist187'),
  0,
  'a dry run does not allocate'
);
select is(
  (select count(*)::int from public.audit_log where action = 'historical_payout_allocated'),
  0,
  'a dry run is not audited as a change'
);
select is(
  (public.allocate_verified_historical_payout(
    'po_hist187',
    array['c1690000-0000-4000-8000-000000000201', 'c1690000-0000-4000-8000-000000000202']::uuid[],
    array[10200, 8500],
    array['tr_hist102', 'tr_hist85'],
    'acct_histdriver', 18700, false, true
  )->>'outcome'),
  'allocated',
  'the 187.00 payout is allocated to the 102.00 and 85.00 earnings'
);
select is(
  (select count(*)::int from public.driver_payout_allocations where stripe_payout_id = 'po_hist187'),
  2,
  'both verified earnings are attached once'
);
reset role;
select is(
  public.ledger_payout_remaining('c1690000-0000-4000-8000-000000000203'),
  5950,
  'the separate 59.50 earning stays unallocated'
);
set local role authenticated;
select is(
  (select amount_cents from public.driver_bank_payouts where stripe_payout_id = 'po_hist187'),
  18700,
  'allocation does not change the original payout'
);
select is(
  (select amount_cents from public.ledger_entries where id = 'c1690000-0000-4000-8000-000000000201'),
  10200,
  'allocation does not change the original earning'
);
select is(
  (public.allocate_verified_historical_payout(
    'po_hist187',
    array['c1690000-0000-4000-8000-000000000201', 'c1690000-0000-4000-8000-000000000202']::uuid[],
    array[10200, 8500],
    array['tr_hist102', 'tr_hist85'],
    'acct_histdriver', 18700, false, true
  )->>'outcome'),
  'already_allocated',
  'repeating reconciliation does not allocate again'
);
select is(
  (select count(*)::int from public.driver_payout_allocations where stripe_payout_id = 'po_hist187'),
  2,
  'the repeat leaves the same two rows'
);
select is(
  (public.allocate_verified_historical_payout(
    'po_hist59',
    array['c1690000-0000-4000-8000-000000000201']::uuid[],
    array[5950],
    array['tr_hist102'],
    'acct_histdriver', 5950, false, true
  )->>'outcome'),
  'refused',
  'an already allocated earning cannot be selected for another payout'
);

select is(
  (public.allocate_verified_historical_payout(
    'po_histpart',
    array['c1690000-0000-4000-8000-000000000206']::uuid[],
    array[5950],
    array['tr_histpart'],
    'acct_histpartial', 5950, false, true
  )->>'outcome'),
  'allocated',
  'a payout can use part of a larger earning'
);
reset role;
select is(
  public.ledger_payout_remaining('c1690000-0000-4000-8000-000000000206'),
  4050,
  'the rest of that earning stays open'
);
set local role authenticated;
select is(
  (public.allocate_verified_historical_payout(
    'po_histpart',
    array['c1690000-0000-4000-8000-000000000206']::uuid[],
    array[5950],
    array['tr_histpart'],
    'acct_histpartial', 5950, false, true
  )->>'outcome'),
  'already_allocated',
  'a partial allocation is not repeated'
);

select is(
  (public.allocate_verified_historical_payout(
    'po_histamb',
    array['c1690000-0000-4000-8000-000000000204']::uuid[],
    array[4250],
    array['tr_hista'],
    'acct_histother', 4250, false, true
  )->>'outcome'),
  'ambiguous',
  'an ambiguous payout stays blocked for review'
);
select is(
  (select count(*)::int from public.driver_payout_allocations where stripe_payout_id = 'po_histamb'),
  0,
  'an ambiguous payout is not allocated'
);
select is(
  (public.allocate_verified_historical_payout(
    'po_hist59',
    array['c1690000-0000-4000-8000-000000000204']::uuid[],
    array[5950],
    array['tr_hista'],
    'acct_histdriver', 5950, false, true
  )->>'outcome'),
  'refused',
  'an earning from another driver is rejected'
);
select is(
  (public.allocate_verified_historical_payout(
    'po_hist59',
    array['c1690000-0000-4000-8000-000000000203']::uuid[],
    array[5950],
    array['tr_hist595'],
    'acct_wrong', 5950, false, true
  )->>'outcome'),
  'refused',
  'the wrong Stripe account is rejected'
);
select is(
  (public.allocate_verified_historical_payout(
    'po_hist59',
    array['c1690000-0000-4000-8000-000000000203']::uuid[],
    array[5950],
    array['tr_hist595'],
    'acct_histdriver', 5950, true, true
  )->>'outcome'),
  'refused',
  'the wrong payment mode is rejected'
);

reset role;
alter table public.driver_bank_payouts drop constraint driver_bank_payouts_currency;
update public.driver_bank_payouts set currency = 'eur' where stripe_payout_id = 'po_histcur';
select is(
  (public.allocate_verified_historical_payout(
    'po_histcur',
    array['c1690000-0000-4000-8000-000000000203']::uuid[],
    array[10200],
    array['tr_hist595'],
    'acct_histdriver', 10200, false, true
  )->>'outcome'),
  'refused',
  'the wrong currency is rejected'
);

select is(
  (select count(*)::int from public.driver_bank_payouts where stripe_payout_id like 'po_hist%'),
  5,
  'reconciliation does not create a bank payout'
);
select is(
  (select status from public.driver_bank_payouts where stripe_payout_id = 'po_hist187'),
  'paid',
  'the original payout status stays paid'
);

reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', '', true);
select set_config('request.jwt.claims', '', true);
select pg_temp.as_user('c1690000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $$select public.allocate_verified_historical_payout(
    'po_hist59',
    array['c1690000-0000-4000-8000-000000000203']::uuid[],
    array[5950],
    array['tr_hist595'],
    'acct_histdriver', 5950, false, true
  )$$,
  'only a real admin can allocate a historical payout',
  'a customer cannot allocate a historical payout'
);

select * from finish();
rollback;
