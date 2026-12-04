-- Local Supabase only. Do not run this against the hosted project.

begin;

create extension if not exists pgtap with schema extensions;

set local search_path to public, extensions;

select plan(23);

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
    execute format(
      'grant execute on all functions in schema %I to anon, authenticated, service_role',
      sch
    );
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

select pg_temp.make_user('a1630000-0000-4000-8000-000000000001', 'delete-customer@pickuply.test');
select pg_temp.make_user('a1630000-0000-4000-8000-000000000002', 'delete-admin@pickuply.test');
select pg_temp.make_user('a1630000-0000-4000-8000-000000000003', 'delete-driver@pickuply.test');
update public.profiles set role = 'admin', full_name = 'Delete Admin' where id = 'a1630000-0000-4000-8000-000000000002';
update public.profiles set role = 'customer', full_name = 'Victoria Test' where id = 'a1630000-0000-4000-8000-000000000001';
update public.profiles set role = 'driver', full_name = 'Driver Test' where id = 'a1630000-0000-4000-8000-000000000003';

insert into public.message_threads (id, requester_id, kind)
values ('a1630000-0000-4000-8000-000000000010', 'a1630000-0000-4000-8000-000000000001', 'support');

insert into public.messages (id, thread_id, sender_id, body, body_original)
values
  (
    'a1630000-0000-4000-8000-000000000021',
    'a1630000-0000-4000-8000-000000000010',
    'a1630000-0000-4000-8000-000000000001',
    'Sent a file.',
    'Sent a file.'
  ),
  (
    'a1630000-0000-4000-8000-000000000022',
    'a1630000-0000-4000-8000-000000000010',
    'a1630000-0000-4000-8000-000000000001',
    'The mattress is upstairs.',
    'The mattress is upstairs.'
  ),
  (
    'a1630000-0000-4000-8000-000000000023',
    'a1630000-0000-4000-8000-000000000010',
    'a1630000-0000-4000-8000-000000000002',
    'Pickuply note',
    'Pickuply note'
  ),
  (
    'a1630000-0000-4000-8000-000000000024',
    'a1630000-0000-4000-8000-000000000010',
    'a1630000-0000-4000-8000-000000000003',
    'I can take the frame.',
    'I can take the frame.'
  );

insert into public.message_attachments (id, thread_id, message_id, storage_path, created_by)
values (
  'a1630000-0000-4000-8000-000000000031',
  'a1630000-0000-4000-8000-000000000010',
  'a1630000-0000-4000-8000-000000000021',
  'a1630000-0000-4000-8000-000000000010/mattress.jpg',
  'a1630000-0000-4000-8000-000000000001'
);

grant select on public.messages to authenticated;
grant select on public.message_attachments to authenticated;

insert into public.notifications (profile_id, kind, title, body, href, dedupe_key)
values
  (
    'a1630000-0000-4000-8000-000000000003',
    'new_message',
    'New message',
    'You have a new message.',
    '/driver/messages',
    'message:a1630000-0000-4000-8000-000000000021'
  ),
  (
    'a1630000-0000-4000-8000-000000000003',
    'new_message',
    'New message',
    'You have a new message.',
    '/driver/messages',
    'message:a1630000-0000-4000-8000-000000000022'
  );

insert into public.transactional_sms (dedupe_key, profile_id, thread_id, kind, body, status)
values
  (
    'message:a1630000-0000-4000-8000-000000000010:a1630000-0000-4000-8000-000000000003:a1630000-0000-4000-8000-000000000021',
    'a1630000-0000-4000-8000-000000000003',
    'a1630000-0000-4000-8000-000000000010',
    'message_alert',
    'Pickuply: You have a new message.',
    'queued'
  ),
  (
    'unread:a1630000-0000-4000-8000-000000000010:a1630000-0000-4000-8000-000000000003:a1630000-0000-4000-8000-000000000021',
    'a1630000-0000-4000-8000-000000000003',
    'a1630000-0000-4000-8000-000000000010',
    'unread_message',
    'Pickuply: You have an unread message.',
    'queued'
  ),
  (
    'message:a1630000-0000-4000-8000-000000000010:a1630000-0000-4000-8000-000000000003:a1630000-0000-4000-8000-000000000022',
    'a1630000-0000-4000-8000-000000000003',
    'a1630000-0000-4000-8000-000000000010',
    'message_alert',
    'Pickuply: You have a new message.',
    'queued'
  );

select pg_temp.as_user('a1630000-0000-4000-8000-000000000001');
select throws_ok(
  $$select public.admin_delete_message('a1630000-0000-4000-8000-000000000021')$$,
  'admin required',
  'a customer cannot delete a message'
);

select pg_temp.as_user('a1630000-0000-4000-8000-000000000002');
select throws_ok(
  $$select public.admin_delete_message('a1630000-0000-4000-8000-000000000023')$$,
  'only a customer or driver message can be deleted',
  'an admin message cannot be deleted'
);

select is(
  (select unread from public.admin_open_threads(false) where thread_id = 'a1630000-0000-4000-8000-000000000010'),
  3,
  'three participant messages start unread'
);

select lives_ok(
  $$select public.admin_delete_message('a1630000-0000-4000-8000-000000000021')$$,
  'an admin can hide a customer message'
);

select throws_ok(
  $$select public.admin_delete_message('a1630000-0000-4000-8000-000000000021')$$,
  'that message is already deleted',
  'the same message cannot be deleted twice'
);

select is(
  (select count(*) from public.thread_messages('a1630000-0000-4000-8000-000000000010')
    where id = 'a1630000-0000-4000-8000-000000000021')::integer,
  0,
  'the hidden message leaves the admin conversation'
);

select is(
  (select count(*) from public.thread_messages('a1630000-0000-4000-8000-000000000010')
    where id = 'a1630000-0000-4000-8000-000000000022')::integer,
  1,
  'the other message stays'
);

select is(
  (select unread from public.admin_open_threads(false) where thread_id = 'a1630000-0000-4000-8000-000000000010'),
  2,
  'a hidden message is no longer unread'
);

select ok(
  (select deleted_at is not null and deleted_by = 'a1630000-0000-4000-8000-000000000002'
    from public.messages where id = 'a1630000-0000-4000-8000-000000000021'),
  'the message row is kept and marked hidden'
);

select is(
  (select data->>'body' from public.audit_log
    where action = 'message_deleted' and target_id = 'a1630000-0000-4000-8000-000000000021'),
  'Sent a file.',
  'the audit record keeps the message text'
);

select is(
  (select data->>'sender_name' from public.audit_log
    where action = 'message_deleted' and target_id = 'a1630000-0000-4000-8000-000000000021'),
  'Victoria',
  'the audit record names the sender'
);

select is(
  (select count(*) from public.audit_log where action = 'message_deleted')::integer,
  1,
  'a repeated delete does not write a second audit row'
);

select set_config('role', 'postgres', true);
select ok(
  (select push_sent_at is not null and email_sent_at is not null and sms_sent_at is not null and read_at is not null
    from public.notifications
    where dedupe_key = 'message:a1630000-0000-4000-8000-000000000021'),
  'the unsent alert for the hidden message is closed'
);

select ok(
  (select push_sent_at is null and sms_sent_at is null
    from public.notifications
    where dedupe_key = 'message:a1630000-0000-4000-8000-000000000022'),
  'an alert for another message is left alone'
);

select is(
  (select status from public.transactional_sms
    where dedupe_key = 'message:a1630000-0000-4000-8000-000000000010:a1630000-0000-4000-8000-000000000003:a1630000-0000-4000-8000-000000000021'),
  'skipped',
  'the unsent message text is not sent'
);

select is(
  (select status from public.transactional_sms
    where dedupe_key = 'unread:a1630000-0000-4000-8000-000000000010:a1630000-0000-4000-8000-000000000003:a1630000-0000-4000-8000-000000000021'),
  'skipped',
  'the unread reminder for the hidden message is not sent'
);

select is(
  (select status from public.transactional_sms
    where dedupe_key = 'message:a1630000-0000-4000-8000-000000000010:a1630000-0000-4000-8000-000000000003:a1630000-0000-4000-8000-000000000022'),
  'queued',
  'a text for another message stays queued'
);

select pg_temp.as_user('a1630000-0000-4000-8000-000000000002');

select lives_ok(
  $$select public.admin_delete_message('a1630000-0000-4000-8000-000000000024')$$,
  'an admin can hide a driver message'
);

select pg_temp.as_user('a1630000-0000-4000-8000-000000000001');
select is(
  (select count(*) from public.messages where id = 'a1630000-0000-4000-8000-000000000021')::integer,
  0,
  'the customer cannot read the hidden message'
);
revoke select on public.messages from authenticated;
select is(
  (select count(*) from public.message_attachments where id = 'a1630000-0000-4000-8000-000000000031')::integer,
  0,
  'the customer cannot list the hidden file'
);
select ok(
  not public.message_file_allowed('a1630000-0000-4000-8000-000000000010/mattress.jpg'),
  'the customer cannot open the hidden file'
);

select pg_temp.as_user('a1630000-0000-4000-8000-000000000002');
select is(
  (select count(*) from public.message_attachments where id = 'a1630000-0000-4000-8000-000000000031')::integer,
  1,
  'an admin can still list the hidden file'
);
select ok(
  public.message_file_allowed('a1630000-0000-4000-8000-000000000010/mattress.jpg'),
  'an admin can open the hidden file from the audit record'
);

select * from finish();
rollback;
