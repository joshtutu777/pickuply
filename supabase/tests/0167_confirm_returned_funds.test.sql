-- Admin confirmation of returned funds. The transaction rolls back.

begin;

create extension if not exists pgtap with schema extensions;

set local search_path to public, extensions;

select plan(12);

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

select pg_temp.make_user('c1670000-0000-4000-8000-000000000001', 'return-admin@pickuply.test');
select pg_temp.make_user('c1670000-0000-4000-8000-000000000002', 'return-test-admin@pickuply.test');
update public.profiles set role = 'admin', full_name = 'Return Admin', is_test = false where id = 'c1670000-0000-4000-8000-000000000001';
update public.profiles set role = 'admin', full_name = 'Return Test Admin', is_test = true where id = 'c1670000-0000-4000-8000-000000000002';

select public.apply_payout_webhook(
  'acct_localshot', 'po_localshotpaid', 'failed', 15725, '2026-12-04', 'standard', false,
  'account_closed', 'The bank returned this payout.', null, 0, now(), null,
  'txn_localreturn157', 'txn_localpaid157', false
);

select pg_temp.as_user('c1670000-0000-4000-8000-000000000001');
select public.confirm_returned_funds('po_localshotpaid', 'txn_localreturn157', false);

select is(
  (select return_funds_available from public.driver_bank_payouts where stripe_payout_id = 'po_localshotpaid'),
  false,
  'pending returned funds are recorded as not available'
);
select is(
  (select status || ':' || previous_status || ':' || amount_cents::text from public.driver_bank_payouts where stripe_payout_id = 'po_localshotpaid'),
  'failed:paid:15725',
  'the original payout amount and failed status stay'
);
select is(
  (select count(*)::int from public.driver_payout_allocations where stripe_payout_id = 'po_localshotpaid' and reversed_at is not null),
  2,
  'both booking allocations stay reversed'
);

select public.confirm_returned_funds('po_localshotpaid', 'txn_localreturn157', true);
select is(
  (select return_funds_available from public.driver_bank_payouts where stripe_payout_id = 'po_localshotpaid'),
  true,
  'available returned funds are recorded'
);
select is(
  (select public.ledger_payout_remaining('a1650000-0000-4000-8000-000000000201')
        + public.ledger_payout_remaining('a1650000-0000-4000-8000-000000000202')),
  0,
  'an open return exception still blocks the earnings'
);

select public.confirm_returned_funds('po_localshotpaid', 'txn_localreturn157', false);
select is(
  (select return_funds_available from public.driver_bank_payouts where stripe_payout_id = 'po_localshotpaid'),
  true,
  'a later unavailable result does not clear funds already confirmed'
);
select is(
  (select count(*)::int from public.audit_log where action = 'confirm_returned_funds' and actor_id = 'c1670000-0000-4000-8000-000000000001'),
  3,
  'each check is written to the audit log'
);
select is(
  (select count(*)::int from public.driver_bank_payouts),
  2,
  'checking returned funds does not create a bank payout'
);
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', '', true);
select set_config('request.jwt.claims', '', true);
select is(
  (select (public.begin_payout_send('1329f574-7068-4d02-b13b-8050505b87b1', false, 15725, '9297', 'ba_localshot', false)->>'action')),
  'disabled',
  'the check does not start a payout while automation is off'
);

select pg_temp.as_user('c1670000-0000-4000-8000-000000000002');
update public.driver_bank_payouts set livemode = true where stripe_payout_id = 'po_localshotpaid';
select throws_ok(
  $$select public.confirm_returned_funds('po_localshotpaid', 'txn_localreturn157', true)$$,
  'a test admin cannot check a live payout',
  'a test admin cannot confirm a live payout'
);
update public.driver_bank_payouts set livemode = false where stripe_payout_id = 'po_localshotpaid';

select pg_temp.as_user('c1670000-0000-4000-8000-000000000001');
select throws_ok(
  $$select public.confirm_returned_funds('po_localshotpaid', 'txn_other', true)$$,
  'the returned funds could not be checked',
  'a different transaction id is rejected'
);
select throws_ok(
  $$select public.confirm_returned_funds('po_localshotpend', 'txn_localreturn157', true)$$,
  'the returned funds could not be checked',
  'a pending payout cannot be confirmed as returned'
);

select * from finish();
rollback;
