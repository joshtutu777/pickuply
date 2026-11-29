-- Local Supabase only. Do not run this against the hosted project.

begin;

select plan(24);

create or replace function pg_temp.as_user(uid uuid)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', uid::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', uid::text, 'role', 'authenticated')::text, true);
end;
$$;

create or replace function pg_temp.make_user(uid uuid, email text, user_phone text)
returns void language plpgsql as $$
begin
  insert into auth.users (
    instance_id, id, aud, role, email, phone, encrypted_password, email_confirmed_at, phone_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
  ) values (
    '00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated',
    email, user_phone, 'test-hash', now(), now(), '{"provider":"email","providers":["email"]}'::jsonb,
    '{}'::jsonb, now(), now(), uid::text, '', uid::text || '-email', uid::text || '-recovery'
  );
  update public.profiles
  set first_name = 'Test', last_name = 'Person', full_name = 'Test Person', phone = user_phone
  where id = uid;
end;
$$;

select pg_temp.make_user('c1470000-0000-4000-8000-000000000000', 'admin-147@pickuply.test', '+15555501470');
select pg_temp.make_user('c1470000-0000-4000-8000-000000000001', 'customer-147@pickuply.test', '+15555501471');
select pg_temp.make_user('c1470000-0000-4000-8000-000000000002', 'driver-147@pickuply.test', '+15555501472');
select pg_temp.make_user('c1470000-0000-4000-8000-000000000003', 'bystander-147@pickuply.test', '+15555501473');
select pg_temp.make_user('c1470000-0000-4000-8000-000000000004', 'driver-customer-147@pickuply.test', '+15555501474');
update public.profiles set role = 'admin' where id = 'c1470000-0000-4000-8000-000000000000';
update public.profiles set role = 'driver' where id = 'c1470000-0000-4000-8000-000000000004';
insert into public.drivers (profile_id, status, zone_id, is_online)
values (
  'c1470000-0000-4000-8000-000000000002',
  'active',
  (select id from public.zones limit 1),
  true
);

insert into public.jobs (
  id, customer_id, service, status, pickup_area, description, pieces, size, item_value_cents,
  stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents
) values
  ('c1470000-0000-4000-8000-000000000101', 'c1470000-0000-4000-8000-000000000001', 'junk', 'open', 'atlanta, 30324', 'old junk', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000),
  ('c1470000-0000-4000-8000-000000000102', 'c1470000-0000-4000-8000-000000000001', 'delivery', 'open', 'Buford, 30518', 'old pickup', 1, 'medium', 0, 0, false, false, 'today', 'fixed', 10000),
  ('c1470000-0000-4000-8000-000000000103', 'c1470000-0000-4000-8000-000000000001', 'delivery', 'open', 'Atlanta, 30305', 'assigned booking', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000),
  ('c1470000-0000-4000-8000-000000000104', 'c1470000-0000-4000-8000-000000000001', 'delivery', 'open', 'Atlanta, 30305', 'held card', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000),
  ('c1470000-0000-4000-8000-000000000105', 'c1470000-0000-4000-8000-000000000004', 'delivery', 'open', 'Buford, 30518', 'driver posted this', 1, 'medium', 0, 0, false, false, 'today', 'fixed', 5000),
  ('c1470000-0000-4000-8000-000000000106', 'c1470000-0000-4000-8000-000000000001', 'delivery', 'open', 'Buford, 30518', 'customer withdraws', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000),
  ('c1470000-0000-4000-8000-000000000107', 'c1470000-0000-4000-8000-000000000001', 'delivery', 'open', 'Buford, 30518', 'assigned cancel', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000);

insert into public.job_offers (
  job_id, driver_id, kind, driver_amount_cents, platform_fee_cents, service_fee_cents,
  customer_total_cents, status, expires_at
) values (
  'c1470000-0000-4000-8000-000000000101', 'c1470000-0000-4000-8000-000000000002',
  'accept', 5000, 0, 0, 5000, 'active', now() + interval '1 day'
);

update public.jobs
set status = 'assigned', assigned_driver_id = 'c1470000-0000-4000-8000-000000000002'
where id = 'c1470000-0000-4000-8000-000000000103';
update public.jobs
set status = 'assigned', assigned_driver_id = 'c1470000-0000-4000-8000-000000000002'
where id = 'c1470000-0000-4000-8000-000000000107';
update public.jobs set payment_status = 'authorized' where id = 'c1470000-0000-4000-8000-000000000104';

insert into public.transactional_sms (dedupe_key, profile_id, job_id, kind, body, status)
values
  ('sms:new_job:c147-101:bystander', 'c1470000-0000-4000-8000-000000000003', 'c1470000-0000-4000-8000-000000000101', 'new_job', 'New junk removal', 'queued'),
  ('followup:c147-101:bystander', 'c1470000-0000-4000-8000-000000000003', 'c1470000-0000-4000-8000-000000000101', 'admin_followup', 'Follow-up', 'queued'),
  ('sms:new_job:c147-101:sent', 'c1470000-0000-4000-8000-000000000003', 'c1470000-0000-4000-8000-000000000101', 'new_job', 'Already sent', 'accepted'),
  ('sms:new_job:c147-103:pending', 'c1470000-0000-4000-8000-000000000003', 'c1470000-0000-4000-8000-000000000103', 'new_job', 'Still assigned', 'queued'),
  ('sms:new_job:c147-104:pending', 'c1470000-0000-4000-8000-000000000003', 'c1470000-0000-4000-8000-000000000104', 'new_job', 'Card is held', 'queued'),
  ('sms:new_job:c147-106:pending', 'c1470000-0000-4000-8000-000000000003', 'c1470000-0000-4000-8000-000000000106', 'new_job', 'Customer may cancel', 'queued');
update public.transactional_sms
set provider_sid = 'SM0147sent'
where dedupe_key = 'sms:new_job:c147-101:sent';
insert into public.transactional_sms (dedupe_key, profile_id, job_id, kind, body, status, send_started_at)
values (
  'sms:new_job:c147-101:started',
  'c1470000-0000-4000-8000-000000000003',
  'c1470000-0000-4000-8000-000000000101',
  'new_job',
  'Already handed to the carrier',
  'queued',
  now()
);

select pg_temp.as_user('c1470000-0000-4000-8000-000000000000');
select is(
  public.admin_remove_from_marketplace('c1470000-0000-4000-8000-000000000101'),
  'removed',
  'an old unassigned request can still be removed'
);
select is(
  public.admin_remove_verified_marketplace(
    'c1470000-0000-4000-8000-000000000102',
    'c1470000-0000-4000-8000-000000000000',
    'none',
    array[]::text[],
    array[]::text[],
    array[]::text[]
  ),
  'removed',
  'an abandoned request can still be removed after the server check'
);
select is(
  public.admin_remove_from_marketplace('c1470000-0000-4000-8000-000000000103'),
  'has_driver',
  'an assigned booking still cannot be removed'
);
select is(
  public.admin_remove_from_marketplace('c1470000-0000-4000-8000-000000000104'),
  'has_payment',
  'a card hold still cannot be removed'
);
select is(
  public.admin_remove_from_marketplace('c1470000-0000-4000-8000-000000000105'),
  'removed',
  'a request posted by a driver account can be removed when it is unassigned'
);

select pg_temp.as_user('c1470000-0000-4000-8000-000000000001');
select is(
  (public.begin_customer_cancel('c1470000-0000-4000-8000-000000000106') ->> 'outcome'),
  'free',
  'a customer can still cancel an unassigned request'
);
select is(
  (public.begin_customer_cancel('c1470000-0000-4000-8000-000000000107') ->> 'outcome'),
  'free',
  'a customer can still cancel an assigned booking'
);

reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', '', true);
select set_config('request.jwt.claims', '', true);

select is(
  (select count(*)::int from public.notifications where job_id = 'c1470000-0000-4000-8000-000000000101' and kind = 'cancelled'),
  0,
  'removing an unassigned request does not create a cancellation alert'
);
select is(
  (select count(*)::int from public.notifications where job_id = 'c1470000-0000-4000-8000-000000000102' and kind = 'cancelled'),
  0,
  'removing an abandoned request does not create a cancellation alert'
);
select is(
  (select count(*)::int from public.notifications where job_id = 'c1470000-0000-4000-8000-000000000105' and kind = 'cancelled'),
  0,
  'removing a request posted by a driver account does not text that driver as if they were assigned'
);
select is(
  (select status from public.job_offers where job_id = 'c1470000-0000-4000-8000-000000000101'),
  'declined',
  'the open offer is still closed'
);
select is(
  (select status || '|' || coalesce(skip_reason, '') from public.transactional_sms where dedupe_key = 'sms:new_job:c147-101:bystander'),
  'skipped|job_unavailable',
  'a pending new-job text is stopped when the request is removed'
);
select is(
  (select status || '|' || coalesce(skip_reason, '') from public.transactional_sms where dedupe_key = 'followup:c147-101:bystander'),
  'skipped|job_unavailable',
  'a pending follow-up is stopped when the request is removed'
);
select is(
  (select status from public.transactional_sms where dedupe_key = 'sms:new_job:c147-101:sent'),
  'accepted',
  'a text that already reached the carrier is left alone'
);
select is(
  (select status from public.transactional_sms where dedupe_key = 'sms:new_job:c147-101:started'),
  'queued',
  'a text already handed to the carrier is not rewritten'
);
select is(
  (select status from public.jobs where id = 'c1470000-0000-4000-8000-000000000103'),
  'assigned',
  'the assigned booking stays assigned'
);
select is(
  (select status from public.transactional_sms where dedupe_key = 'sms:new_job:c147-103:pending'),
  'queued',
  'a blocked removal does not stop texts for a booking that stays assigned'
);
select is(
  (select status from public.jobs where id = 'c1470000-0000-4000-8000-000000000104'),
  'open',
  'a card hold still keeps the request open'
);
select is(
  (select status from public.transactional_sms where dedupe_key = 'sms:new_job:c147-104:pending'),
  'queued',
  'a blocked removal does not stop texts when the card hold stays'
);
select is(
  (select status || '|' || coalesce(skip_reason, '') from public.transactional_sms where dedupe_key = 'sms:new_job:c147-106:pending'),
  'skipped|job_unavailable',
  'a customer cancellation stops a pending new-job text'
);
select is(
  (select count(*)::int from public.notifications where job_id = 'c1470000-0000-4000-8000-000000000106' and kind = 'cancelled'),
  1,
  'cancelling an unassigned request alerts the customer only'
);
select is(
  (select title from public.notifications where job_id = 'c1470000-0000-4000-8000-000000000106' and kind = 'cancelled'),
  'Cancelled',
  'the customer alert does not say the driver was assigned'
);
select is(
  (select count(*)::int from public.notifications where job_id = 'c1470000-0000-4000-8000-000000000107' and kind = 'cancelled' and profile_id = 'c1470000-0000-4000-8000-000000000003'),
  0,
  'a driver who was only notified of the open request is not notified of the cancellation'
);
select is(
  (select count(*)::int from public.notifications
    where job_id = 'c1470000-0000-4000-8000-000000000107'
      and kind = 'cancelled'
      and profile_id in ('c1470000-0000-4000-8000-000000000001', 'c1470000-0000-4000-8000-000000000002')),
  2,
  'an assigned cancellation alerts the customer and the assigned driver'
);

select * from finish();
rollback;
