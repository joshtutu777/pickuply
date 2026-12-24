-- Local only. Post-delivery tips stay separate from the booking payment.

begin;

select plan(18);

do $$
declare
  sch text;
begin
  for sch in
    select n.nspname
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where p.proname = 'ok'
  loop
    execute format('grant usage on schema %I to anon, authenticated, service_role', sch);
    execute format('grant execute on all functions in schema %I to anon, authenticated, service_role', sch);
  end loop;
end $$;

create or replace function pg_temp.as_user(uid uuid)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claim.sub', uid::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', uid::text, 'role', 'authenticated')::text,
    true
  );
end;
$$;

create or replace function pg_temp.as_service()
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
end;
$$;

create or replace function pg_temp.as_migration()
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
end;
$$;

create or replace function pg_temp.make_user(uid uuid, email text)
returns void
language plpgsql
as $$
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

select pg_temp.make_user('c1800000-0000-4000-8000-000000000001', 'tip-customer@pickuply.test');
select pg_temp.make_user('c1800000-0000-4000-8000-000000000002', 'tip-driver@pickuply.test');
select pg_temp.make_user('c1800000-0000-4000-8000-000000000003', 'tip-other@pickuply.test');

update public.profiles set role = 'driver', full_name = 'Tip Driver' where id = 'c1800000-0000-4000-8000-000000000002';
update public.profiles set full_name = 'Tip Customer' where id = 'c1800000-0000-4000-8000-000000000001';

insert into public.drivers (profile_id, status, zone_id, service_level, services, is_online)
values (
  'c1800000-0000-4000-8000-000000000002', 'active',
  (select id from public.zones where slug = 'west_metro'),
  'full', array['delivery']::public.job_service[], true
);

insert into public.jobs (
  id, customer_id, service, status, zone_id, pickup_area, description, pieces, size,
  item_value_cents, stairs_pickup, elevator, help_loading, preferred_date, pricing_method
) values (
  'c1800000-0000-4000-8000-000000000011', 'c1800000-0000-4000-8000-000000000001',
  'delivery', 'open', (select id from public.zones where slug = 'west_metro'),
  'Austell 30168', 'tip job', 1, 'medium', 0, 0, false, false, 'asap', 'fixed'
);

select set_config('pickuply.system_payment', 'yes', true);
update public.jobs
set status = 'completed',
    assigned_driver_id = 'c1800000-0000-4000-8000-000000000002',
    payment_status = 'captured',
    customer_confirmed_at = now(),
    completed_at = now(),
    price_cents = 15750,
    driver_pay_cents = 12750,
    platform_fee_cents = 2250,
    service_fee_cents = 750,
    captured_cents = 15750
where id = 'c1800000-0000-4000-8000-000000000011';

insert into public.ledger_entries (job_id, driver_id, amount_cents, status, entry_kind)
values (
  'c1800000-0000-4000-8000-000000000011',
  'c1800000-0000-4000-8000-000000000002',
  12750,
  'pending',
  'base'
);

select pg_temp.as_user('c1800000-0000-4000-8000-000000000003');
set local role authenticated;
select throws_ok(
  $$select public.begin_tip('c1800000-0000-4000-8000-000000000011', 2000)$$,
  'only the customer can tip',
  'a stranger cannot start a tip'
);

reset role;
select pg_temp.as_user('c1800000-0000-4000-8000-000000000002');
set local role authenticated;
select throws_ok(
  $$select public.begin_tip('c1800000-0000-4000-8000-000000000011', 2000)$$,
  'only the customer can tip',
  'the driver cannot tip'
);

reset role;
select pg_temp.as_user('c1800000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $$select public.begin_tip('c1800000-0000-4000-8000-000000000011', 50)$$,
  'a tip must be from $1 to $200',
  'a tip under $1 is refused'
);

select is(
  (public.begin_tip('c1800000-0000-4000-8000-000000000011', 2000) ->> 'amount_cents'),
  '2000',
  'the customer can start a $20 tip'
);

select is(
  (public.begin_tip('c1800000-0000-4000-8000-000000000011', 2000) ->> 'amount_cents'),
  '2000',
  'repeating the same tip amount reuses the open tip'
);

reset role;
select pg_temp.as_service();
set local role service_role;

select is(
  public.confirm_tip_payment(
    (select id from public.job_tips where job_id = 'c1800000-0000-4000-8000-000000000011'),
    'pi_tip_test_1',
    'ch_tip_test_1',
    88,
    coalesce((select payments_mode = 'live' from public.platform_settings where id = 1), false),
    now() + interval '2 days'
  ),
  'paid',
  'a verified tip payment is recorded'
);

select is(
  public.confirm_tip_payment(
    (select id from public.job_tips where job_id = 'c1800000-0000-4000-8000-000000000011'),
    'pi_tip_test_1',
    'ch_tip_test_1',
    88,
    coalesce((select payments_mode = 'live' from public.platform_settings where id = 1), false),
    now() + interval '2 days'
  ),
  'duplicate',
  'a webhook retry does not credit the tip twice'
);

select is(
  (select count(*)::integer from public.ledger_entries where job_id = 'c1800000-0000-4000-8000-000000000011' and entry_kind = 'tip'),
  1,
  'the tip creates one ledger line'
);

select is(
  (select count(*)::integer from public.notifications where job_id = 'c1800000-0000-4000-8000-000000000011' and kind = 'tip'),
  1,
  'the driver is notified once'
);

select is(
  (select count(*)::integer from public.notifications where job_id = 'c1800000-0000-4000-8000-000000000011' and kind = 'tip_receipt'),
  1,
  'the customer is notified once'
);

select is(
  public.confirm_tip_payment(
    (select id from public.job_tips where job_id = 'c1800000-0000-4000-8000-000000000011'),
    'pi_tip_test_1',
    'ch_tip_test_1',
    88,
    coalesce((select payments_mode = 'live' from public.platform_settings where id = 1), false),
    now() + interval '2 days'
  ),
  'duplicate',
  'a second confirmation does not notify again'
);

select is(
  (select amount_cents from public.ledger_entries where job_id = 'c1800000-0000-4000-8000-000000000011' and entry_kind = 'tip'),
  2000,
  'the driver is credited 100% of the tip'
);

select is(
  (select amount_cents from public.ledger_entries where job_id = 'c1800000-0000-4000-8000-000000000011' and entry_kind = 'base'),
  12750,
  'base driver earnings stay unchanged'
);

select is(
  (select captured_cents from public.jobs where id = 'c1800000-0000-4000-8000-000000000011'),
  15750,
  'the original booking capture stays unchanged'
);

select isnt(
  (select status from public.ledger_entries where job_id = 'c1800000-0000-4000-8000-000000000011' and entry_kind = 'tip'),
  'ready',
  'unsettled tip funds are not marked ready'
);

reset role;
select pg_temp.as_user('c1800000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $$select public.begin_tip('c1800000-0000-4000-8000-000000000011', 1000)$$,
  'this job already has a tip',
  'a paid tip cannot be started again'
);

reset role;
select pg_temp.as_migration();
update public.jobs
set customer_confirmed_at = now() - interval '8 days'
where id = 'c1800000-0000-4000-8000-000000000011';

insert into public.jobs (
  id, customer_id, service, status, zone_id, pickup_area, description, pieces, size,
  item_value_cents, stairs_pickup, elevator, help_loading, preferred_date, pricing_method
) values (
  'c1800000-0000-4000-8000-000000000012', 'c1800000-0000-4000-8000-000000000001',
  'delivery', 'open', (select id from public.zones where slug = 'west_metro'),
  'Austell 30168', 'expired tip job', 1, 'medium', 0, 0, false, false, 'asap', 'fixed'
);
select set_config('pickuply.system_payment', 'yes', true);
update public.jobs
set status = 'completed',
    assigned_driver_id = 'c1800000-0000-4000-8000-000000000002',
    payment_status = 'captured',
    customer_confirmed_at = now() - interval '8 days',
    completed_at = now() - interval '8 days',
    price_cents = 5000,
    driver_pay_cents = 4250,
    platform_fee_cents = 750,
    service_fee_cents = 175,
    captured_cents = 5000
where id = 'c1800000-0000-4000-8000-000000000012';

select pg_temp.as_user('c1800000-0000-4000-8000-000000000001');
set local role authenticated;
select throws_ok(
  $$select public.begin_tip('c1800000-0000-4000-8000-000000000012', 1000)$$,
  'the tip window has closed',
  'a tip cannot start after 7 days'
);

reset role;
select pg_temp.as_service();
set local role service_role;
select lives_ok(
  $$select public.fail_tip('c1800000-0000-4000-8000-000000000099', 'pi_missing')$$,
  'failing a missing tip does not raise'
);

select * from finish();
rollback;
