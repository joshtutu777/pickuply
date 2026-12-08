-- Local Supabase only. Do not run this against the hosted project.

begin;

create extension if not exists pgtap with schema extensions;

set local search_path to public, extensions;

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
  perform set_config('role', 'authenticated', true);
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

select pg_temp.make_user('c1640000-0000-4000-8000-000000000001', 'admin-164h@pickuply.test');
select pg_temp.make_user('c1640000-0000-4000-8000-000000000002', 'customer-164h@pickuply.test');
select pg_temp.make_user('c1640000-0000-4000-8000-000000000003', 'driver-164h@pickuply.test');
select pg_temp.make_user('c1640000-0000-4000-8000-000000000004', 'earlier-164h@pickuply.test');
select pg_temp.make_user('c1640000-0000-4000-8000-000000000006', 'test-customer-164h@pickuply.test');
select pg_temp.make_user('c1640000-0000-4000-8000-000000000007', 'test-driver-164h@pickuply.test');

update public.profiles set role = 'admin', full_name = 'Review Admin' where id = 'c1640000-0000-4000-8000-000000000001';
update public.profiles set role = 'customer', full_name = 'History Customer' where id = 'c1640000-0000-4000-8000-000000000002';
update public.profiles set role = 'driver', full_name = 'Current Driver' where id = 'c1640000-0000-4000-8000-000000000003';
update public.profiles set role = 'driver', full_name = 'Earlier Driver' where id = 'c1640000-0000-4000-8000-000000000004';
update public.profiles set role = 'customer', full_name = 'Test Customer', is_test = true where id = 'c1640000-0000-4000-8000-000000000006';
update public.profiles set role = 'driver', full_name = 'Test Driver', is_test = true where id = 'c1640000-0000-4000-8000-000000000007';

insert into public.drivers (profile_id, status, zone_id, is_online)
values
  ('c1640000-0000-4000-8000-000000000003', 'active', (select id from public.zones limit 1), true),
  ('c1640000-0000-4000-8000-000000000004', 'active', (select id from public.zones limit 1), true),
  ('c1640000-0000-4000-8000-000000000007', 'active', (select id from public.zones limit 1), true);

insert into public.jobs (
  id, customer_id, service, status, pickup_area, description, pieces, size, item_value_cents,
  stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents
) values
  ('c1640000-0000-4000-8000-000000000101', 'c1640000-0000-4000-8000-000000000002', 'delivery', 'open', 'Buford, 30519', 'active history', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000),
  ('c1640000-0000-4000-8000-000000000107', 'c1640000-0000-4000-8000-000000000002', 'delivery', 'open', 'Atlanta, 30306', 'closed history', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000),
  ('c1640000-0000-4000-8000-000000000108', 'c1640000-0000-4000-8000-000000000006', 'delivery', 'open', 'Atlanta, 30306', 'test history', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000),
  ('c1640000-0000-4000-8000-000000000109', 'c1640000-0000-4000-8000-000000000002', 'delivery', 'open', 'Atlanta, 30305', 'cancelled history', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000);

update public.jobs
set status = 'assigned',
    assigned_driver_id = 'c1640000-0000-4000-8000-000000000003',
    price_cents = 5000
where id in (
  'c1640000-0000-4000-8000-000000000101',
  'c1640000-0000-4000-8000-000000000107',
  'c1640000-0000-4000-8000-000000000109'
);
update public.jobs
set status = 'assigned',
    assigned_driver_id = 'c1640000-0000-4000-8000-000000000007',
    price_cents = 5000
where id = 'c1640000-0000-4000-8000-000000000108';
update public.jobs
set status = 'completed', payment_status = 'captured', captured_cents = 5000
where id = 'c1640000-0000-4000-8000-000000000107';
update public.jobs set status = 'cancelled' where id = 'c1640000-0000-4000-8000-000000000109';
insert into public.job_events (job_id, actor_id, type, data, created_at)
values (
  'c1640000-0000-4000-8000-000000000109',
  'c1640000-0000-4000-8000-000000000002',
  'customer_cancel',
  jsonb_build_object('to', 'cancelled', 'fee', 'none', 'reason', 'Seller cancelled'),
  now() + interval '1 minute'
);

insert into public.messages (id, thread_id, sender_id, body, body_original)
select
  'c1640000-0000-4000-8000-000000000121',
  threads.id,
  'c1640000-0000-4000-8000-000000000004',
  'I can pick this up.',
  'I can pick this up.'
from public.message_threads threads
where threads.job_id = 'c1640000-0000-4000-8000-000000000107';
insert into public.messages (id, thread_id, sender_id, body, body_original)
select
  'c1640000-0000-4000-8000-000000000122',
  threads.id,
  'c1640000-0000-4000-8000-000000000003',
  'I am the current driver.',
  'I am the current driver.'
from public.message_threads threads
where threads.job_id = 'c1640000-0000-4000-8000-000000000107';
insert into public.message_attachments (id, thread_id, message_id, storage_path, created_by)
select
  'c1640000-0000-4000-8000-000000000131',
  threads.id,
  'c1640000-0000-4000-8000-000000000122',
  threads.id::text || '/photo.jpg',
  'c1640000-0000-4000-8000-000000000003'
from public.message_threads threads
where threads.job_id = 'c1640000-0000-4000-8000-000000000107';

select pg_temp.as_user('c1640000-0000-4000-8000-000000000002');
select is(
  (select count(*) from public.admin_conversation_history(false, 'all', '', '', 1, 25))::integer,
  0,
  'a customer cannot read the admin history'
);

select pg_temp.as_user('c1640000-0000-4000-8000-000000000001');
select ok(
  exists (
    select 1 from public.admin_conversation_history(false, 'all', 'History Customer', '', 1, 25)
    where job_id = 'c1640000-0000-4000-8000-000000000107'
      and group_name = 'completed'
      and message_count = 2
      and attachment_count = 1
      and earlier_drivers = 'Earlier'
  ),
  'a closed real conversation stays in All conversations'
);
select is(
  (
    select group_name from public.admin_conversation_history(false, 'all', 'History Customer', '', 1, 25)
    order by case when group_name = 'active' then 0 else 1 end
    limit 1
  ),
  'active',
  'an active conversation stays above a closed one'
);
select is(
  (select count(*) from public.admin_conversation_history(false, 'all', '', '', 1, 25)
    where job_id = 'c1640000-0000-4000-8000-000000000108')::integer,
  0,
  'test conversations stay hidden by default'
);
select is(
  (select count(*) from public.admin_conversation_history(true, 'all', '', '', 1, 25)
    where job_id = 'c1640000-0000-4000-8000-000000000108')::integer,
  1,
  'an admin can include test conversations'
);
select is(
  (select cancel_reason from public.admin_conversation_history(false, 'cancelled', 'c1640000-0000-4000-8000-000000000109', '', 1, 25)
    where job_id = 'c1640000-0000-4000-8000-000000000109'),
  'Seller cancelled',
  'a recorded cancellation reason stays with the conversation'
);
select is(
  (select count(*) from public.admin_open_threads(false) open_threads
    join public.message_threads source on source.id = open_threads.thread_id
    where source.job_id = 'c1640000-0000-4000-8000-000000000107')::integer,
  0,
  'the open-message badge still hides a closed conversation'
);
select is(
  (select total_count from public.admin_conversation_history(false, 'all', 'History Customer', '', 1, 1) limit 1),
  3,
  'the first page reports the full match count'
);
select is(
  (select count(*) from public.admin_conversation_history(false, 'all', 'History Customer', '', 1, 1))::integer,
  1,
  'a page returns only the requested number of rows'
);
select is(
  (select thread_id from public.admin_conversation_history(false, 'all', 'History Customer', '', 2, 1) limit 1)
    is distinct from
  (select thread_id from public.admin_conversation_history(false, 'all', 'History Customer', '', 1, 1) limit 1),
  true,
  'the next page is a different conversation'
);
select ok(
  exists (
    select 1 from public.admin_conversation_history(false, 'all', 'c1640000-0000-4000-8000-000000000107', '', 1, 25)
    where job_id = 'c1640000-0000-4000-8000-000000000107'
  ),
  'search by request id finds the conversation'
);
select lives_ok(
  $$select public.admin_delete_message('c1640000-0000-4000-8000-000000000122')$$,
  'an admin can still hide a message'
);
select is(
  (select message_count from public.admin_conversation_history(false, 'completed', 'History Customer', '', 1, 25)
    where job_id = 'c1640000-0000-4000-8000-000000000107'),
  1,
  'a hidden message stays out of the history count'
);
select ok(
  exists (
    select 1 from public.audit_log
    where action = 'message_deleted'
      and target_id = 'c1640000-0000-4000-8000-000000000122'
  ),
  'hiding a message is still written to the audit log'
);
select ok(
  position('submit a cancellation request' in pg_get_functiondef('public.begin_customer_cancel(uuid)'::regprocedure)) = 0,
  'customer cancellation is unchanged'
);
select ok(
  position('a cancellation request is open' in pg_get_functiondef('public.record_capture(uuid, integer, text, integer)'::regprocedure)) = 0,
  'payment capture is unchanged'
);
select ok(
  to_regclass('public.cancellation_requests') is null,
  'the deferred cancellation table is not installed'
);
select ok(
  to_regprocedure('public.request_cancellation(uuid, text)') is null,
  'the deferred cancellation request is not installed'
);

select * from finish();
rollback;
