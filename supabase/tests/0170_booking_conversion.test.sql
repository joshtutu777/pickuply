-- Local Supabase only. Quote offers come back after a payment window closes.
-- Withdrawn and expired offers stay closed. The saved booking price is cleared.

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

select plan(17);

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

create or replace function pg_temp.as_user(uid uuid)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', uid::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', uid::text, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;

select pg_temp.make_user('c1700000-0000-4000-8000-000000000001', 'quote-customer@pickuply.test');
select pg_temp.make_user('c1700000-0000-4000-8000-000000000002', 'quote-driver-a@pickuply.test');
select pg_temp.make_user('c1700000-0000-4000-8000-000000000003', 'quote-driver-b@pickuply.test');
select pg_temp.make_user('c1700000-0000-4000-8000-000000000004', 'quote-driver-c@pickuply.test');
select pg_temp.make_user('c1700000-0000-4000-8000-000000000005', 'quote-driver-d@pickuply.test');
select pg_temp.make_user('c1700000-0000-4000-8000-000000000006', 'quote-admin@pickuply.test');

update public.profiles set role = 'driver', full_name = 'Driver A' where id = 'c1700000-0000-4000-8000-000000000002';
update public.profiles set role = 'driver', full_name = 'Driver B' where id = 'c1700000-0000-4000-8000-000000000003';
update public.profiles set role = 'driver', full_name = 'Driver C' where id = 'c1700000-0000-4000-8000-000000000004';
update public.profiles set role = 'driver', full_name = 'Driver D' where id = 'c1700000-0000-4000-8000-000000000005';
update public.profiles set role = 'admin', full_name = 'Quote Admin' where id = 'c1700000-0000-4000-8000-000000000006';

insert into public.drivers (profile_id, status, zone_id, is_online)
select profile_id, 'active', (select id from public.zones limit 1), false
from (values
  ('c1700000-0000-4000-8000-000000000002'::uuid),
  ('c1700000-0000-4000-8000-000000000003'::uuid),
  ('c1700000-0000-4000-8000-000000000004'::uuid),
  ('c1700000-0000-4000-8000-000000000005'::uuid)
) as seeds(profile_id);

insert into public.jobs (
  id, customer_id, service, status, pickup_area, description, pieces, size, item_value_cents,
  stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents
) values (
  'c1700000-0000-4000-8000-000000000101',
  'c1700000-0000-4000-8000-000000000001',
  'delivery', 'open', 'Fairburn, 30213', 'quote booking', 1, 'medium', 0,
  0, false, false, 'today', 'quote', null
);

select set_config('pickuply.offer_priced', 'yes', true);
select set_config('pickuply.offer_chosen', 'yes', true);

insert into public.job_offers (
  id, job_id, driver_id, kind, driver_amount_cents, platform_fee_cents, service_fee_cents,
  customer_total_cents, commission_bps, status, expires_at, outside_range
)
select
  seed.id,
  'c1700000-0000-4000-8000-000000000101',
  seed.driver_id,
  'offer',
  (priced.breakdown->>'driver_earnings_cents')::integer,
  (priced.breakdown->>'platform_fee_cents')::integer,
  (priced.breakdown->>'service_fee_cents')::integer,
  (priced.breakdown->>'customer_total_cents')::integer,
  (priced.breakdown->>'commission_bps')::integer,
  seed.status,
  seed.expires_at,
  false
from (
  values
    ('c1700000-0000-4000-8000-000000000201'::uuid, 'c1700000-0000-4000-8000-000000000002'::uuid, 'active'::public.offer_status, null::timestamptz, 6500),
    ('c1700000-0000-4000-8000-000000000202'::uuid, 'c1700000-0000-4000-8000-000000000003'::uuid, 'active'::public.offer_status, null::timestamptz, 8000),
    ('c1700000-0000-4000-8000-000000000203'::uuid, 'c1700000-0000-4000-8000-000000000004'::uuid, 'withdrawn'::public.offer_status, null::timestamptz, 10000),
    ('c1700000-0000-4000-8000-000000000204'::uuid, 'c1700000-0000-4000-8000-000000000005'::uuid, 'active'::public.offer_status, now() - interval '1 hour', 7000)
) as seed(id, driver_id, status, expires_at, amount)
cross join lateral (select public.price_breakdown('forward', seed.amount) as breakdown) priced;

select set_config('pickuply.offer_priced', 'no', true);
select set_config('pickuply.offer_chosen', 'no', true);

select pg_temp.as_user('c1700000-0000-4000-8000-000000000001');
select lives_ok(
  $$select public.choose_offer('c1700000-0000-4000-8000-000000000201')$$,
  'the customer can choose a quote offer'
);
select throws_ok(
  $$select public.choose_offer('c1700000-0000-4000-8000-000000000202')$$,
  'that offer is no longer available',
  'an offer set aside for another driver cannot be booked from the old link'
);

select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
set local role service_role;

update public.jobs
set payment_due_at = now() - interval '1 minute'
where id = 'c1700000-0000-4000-8000-000000000101';

select is(
  public.release_overdue_job('c1700000-0000-4000-8000-000000000101'),
  true,
  'a quote request is released when the payment window closes'
);
select is(
  public.release_overdue_job('c1700000-0000-4000-8000-000000000101'),
  false,
  'a released request is not released again'
);
reset role;

select is(
  (select status from public.job_offers where id = 'c1700000-0000-4000-8000-000000000201'),
  'active'::public.offer_status,
  'the selected quote offer is available again'
);
select is(
  (select status from public.job_offers where id = 'c1700000-0000-4000-8000-000000000202'),
  'active'::public.offer_status,
  'an offer set aside only because another driver was chosen is available again'
);
select is(
  (select status from public.job_offers where id = 'c1700000-0000-4000-8000-000000000203'),
  'withdrawn'::public.offer_status,
  'a withdrawn offer stays withdrawn'
);
select is(
  (select status from public.job_offers where id = 'c1700000-0000-4000-8000-000000000204'),
  'declined'::public.offer_status,
  'an expired offer stays closed'
);
select ok(
  (select price_cents is null and driver_pay_cents is null and platform_fee_cents is null
     and service_fee_cents is null and assigned_driver_id is null and status = 'open'
   from public.jobs where id = 'c1700000-0000-4000-8000-000000000101'),
  'the released request does not keep the old price or driver'
);
select is(
  (select count(*)::integer from public.booking_events
   where job_id = 'c1700000-0000-4000-8000-000000000101' and event = 'payment_window_expired'),
  1,
  'the closed payment window is recorded'
);
select is(
  (select status from public.payment_sms_reminders
   where job_id = 'c1700000-0000-4000-8000-000000000101' and reminder_type = 'expired'),
  'pending',
  'the expiration text is scheduled once'
);

select set_config('request.jwt.claim.sub', 'c1700000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claims', '{"sub":"c1700000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;

select throws_ok(
  $$select public.record_booking_event('c1700000-0000-4000-8000-000000000101', 'request_created', '{}'::jsonb)$$,
  'event is not valid',
  'a customer cannot write the request-created step'
);
select lives_ok(
  $$select public.record_booking_event('c1700000-0000-4000-8000-000000000101', 'checkout_failed', '{"reason":"create_session","attempt":"1"}'::jsonb)$$,
  'a customer can record a failed checkout'
);
select throws_ok(
  $$select public.choose_offer('c1700000-0000-4000-8000-000000000204')$$,
  'that offer is no longer available',
  'an expired offer cannot be booked from an old link'
);
select lives_ok(
  $$select public.choose_offer('c1700000-0000-4000-8000-000000000201')$$,
  'the restored quote offer can be chosen again'
);

reset role;

insert into public.sms_threads (id, phone, profile_id)
values ('c1700000-0000-4000-8000-000000000301', '+15555501700', 'c1700000-0000-4000-8000-000000000001');
insert into public.sms_messages (id, thread_id, profile_id, direction, body, segments, status)
values (
  'c1700000-0000-4000-8000-000000000401',
  'c1700000-0000-4000-8000-000000000301',
  'c1700000-0000-4000-8000-000000000001',
  'in', 'I need help with this request', 1, 'delivered'
);
select is(
  (select job_id from public.sms_threads where id = 'c1700000-0000-4000-8000-000000000301'),
  'c1700000-0000-4000-8000-000000000101'::uuid,
  'a customer reply is linked to the open request'
);
select ok(
  exists (
    select 1 from public.notifications
    where profile_id = 'c1700000-0000-4000-8000-000000000006'
      and kind = 'sms_help'
      and href = '/admin/sms/c1700000-0000-4000-8000-000000000301'
  ),
  'an admin is alerted when a customer asks for help by text'
);

select * from finish();
rollback;
