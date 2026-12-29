-- Local only. An expired payment notice stays pending after the due-reminder claim runs.

select set_config(
  'search_path',
  'public, ' || n.nspname,
  false
)
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where p.proname = 'plan'
limit 1;

begin;

select plan(6);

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

select pg_temp.make_user('c1840000-0000-4000-8000-000000000001', 'expired-customer@pickuply.test');
select pg_temp.make_user('c1840000-0000-4000-8000-000000000002', 'expired-driver@pickuply.test');

update public.profiles
set role = 'customer', full_name = 'Expired Customer'
where id = 'c1840000-0000-4000-8000-000000000001';
update public.profiles
set role = 'driver', full_name = 'Expired Driver'
where id = 'c1840000-0000-4000-8000-000000000002';

insert into public.drivers (profile_id, status, zone_id, is_online)
values (
  'c1840000-0000-4000-8000-000000000002',
  'active',
  (select id from public.zones limit 1),
  false
);

insert into public.jobs (
  id, customer_id, service, status, pickup_area, description, pieces, size, item_value_cents,
  stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents
) values (
  'c1840000-0000-4000-8000-000000000101',
  'c1840000-0000-4000-8000-000000000001',
  'delivery', 'open', 'Atlanta, 30311', 'expired payment notice', 1, 'medium', 0,
  0, false, false, 'today', 'quote', null
);

select set_config('pickuply.offer_priced', 'yes', true);
select set_config('pickuply.offer_chosen', 'yes', true);

insert into public.job_offers (
  id, job_id, driver_id, kind, driver_amount_cents, platform_fee_cents, service_fee_cents,
  customer_total_cents, commission_bps, status, expires_at, outside_range
)
select
  'c1840000-0000-4000-8000-000000000201',
  'c1840000-0000-4000-8000-000000000101',
  'c1840000-0000-4000-8000-000000000002',
  'offer',
  (priced.breakdown->>'driver_earnings_cents')::integer,
  (priced.breakdown->>'platform_fee_cents')::integer,
  (priced.breakdown->>'service_fee_cents')::integer,
  (priced.breakdown->>'customer_total_cents')::integer,
  (priced.breakdown->>'commission_bps')::integer,
  'active',
  null,
  false
from (select public.price_breakdown('forward', 6500) as breakdown) priced;

select set_config('pickuply.offer_priced', 'no', true);
select set_config('pickuply.offer_chosen', 'no', true);

select set_config('request.jwt.claim.sub', 'c1840000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claims', '{"sub":"c1840000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select lives_ok(
  $$select public.choose_offer('c1840000-0000-4000-8000-000000000201')$$,
  'the customer can choose the offer before the payment window closes'
);
reset role;

select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
set local role service_role;

update public.jobs
set payment_due_at = now() - interval '1 minute'
where id = 'c1840000-0000-4000-8000-000000000101';

select is(
  public.release_overdue_job('c1840000-0000-4000-8000-000000000101'),
  true,
  'the unpaid job is released when the payment window closes'
);
reset role;

select is(
  (select status from public.payment_sms_reminders
   where job_id = 'c1840000-0000-4000-8000-000000000101' and reminder_type = 'expired'),
  'pending',
  'the expiration text is scheduled once'
);

select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
set local role service_role;
select public.claim_due_payment_reminder();
reset role;

select is(
  (select status from public.payment_sms_reminders
   where job_id = 'c1840000-0000-4000-8000-000000000101' and reminder_type = 'expired'),
  'pending',
  'the due-reminder claim does not skip the expiration text'
);

select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
set local role service_role;
select is(
  public.claim_expired_payment_notice()->>'jobId',
  'c1840000-0000-4000-8000-000000000101',
  'the expiration text can still be claimed'
);
reset role;

select is(
  (select status from public.payment_sms_reminders
   where job_id = 'c1840000-0000-4000-8000-000000000101' and reminder_type = 'expired'),
  'sending',
  'the claimed expiration text is marked sending'
);

reset role;
select * from finish();
rollback;
