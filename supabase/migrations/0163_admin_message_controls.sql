-- An admin can preview conversation files and hide one customer or driver message.
-- The message row stays. Participants no longer see it or open its file.
-- Proof photos stay in the job-photos bucket. This file does not send a text.
-- It does not replace 0155_reminder_schedules.sql. The next free number after 0162 is 0163.
-- Rollback: supabase/rollbacks/0163_restore_message_visibility.sql

alter table public.messages
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid references public.profiles (id);

alter table public.messages
  drop constraint if exists messages_deleted_pair;

alter table public.messages
  add constraint messages_deleted_pair check (
    (deleted_at is null and deleted_by is null)
    or (deleted_at is not null and deleted_by is not null)
  );

create index if not exists messages_visible_thread_idx
  on public.messages (thread_id, created_at)
  where deleted_at is null;

-- Customers and drivers read only messages that are still visible.
-- An admin can still read a hidden row for the audit record.
drop policy if exists messages_select_participant on public.messages;
create policy messages_select_participant on public.messages
  for select to authenticated
  using (
    public.message_participant(thread_id)
    and (public.is_admin() or deleted_at is null)
  );

-- Participants cannot select the messages table directly. This helper keeps
-- the attachment policy from needing that grant.
create or replace function public.message_is_visible(target_message uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.messages
    where messages.id = target_message
      and messages.deleted_at is null
  );
$$;

revoke all on function public.message_is_visible(uuid) from public, anon, service_role;
grant execute on function public.message_is_visible(uuid) to authenticated;

-- A hidden message's file stays in the private bucket, but only an admin can list it.
drop policy if exists message_attachments_select on public.message_attachments;
create policy message_attachments_select on public.message_attachments
  for select to authenticated
  using (
    public.is_admin()
    or (
      public.message_participant(thread_id)
      and (
        message_id is null
        or public.message_is_visible(message_id)
      )
    )
  );

-- A stored conversation file is readable by a participant until its message is hidden.
-- After that, only an admin can create a new link. The bucket stays private.
create or replace function public.message_file_allowed(object_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  folder text;
begin
  folder := (storage.foldername(object_name))[1];
  if folder is null or folder !~ '^[0-9a-f-]{36}$' then
    return false;
  end if;
  if exists (
    select 1
    from public.message_attachments
    join public.messages on messages.id = message_attachments.message_id
    where message_attachments.storage_path = object_name
      and messages.deleted_at is not null
  ) then
    return public.is_admin();
  end if;
  return public.message_participant(folder::uuid);
exception
  when invalid_text_representation then
    return false;
end;
$$;

revoke all on function public.message_file_allowed(text) from public, anon, service_role;
grant execute on function public.message_file_allowed(text) to authenticated;

create or replace function public.thread_messages(target_thread uuid)
returns table (
  id uuid,
  body text,
  created_at timestamptz,
  mine boolean,
  sender_name text,
  seen boolean,
  action_href text
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.message_participant(target_thread) then
    return;
  end if;

  return query
  select
    messages.id,
    case
      when public.is_admin() then coalesce(messages.body_original, messages.body)
      else messages.body
    end,
    messages.created_at,
    messages.sender_id = auth.uid(),
    case
      when messages.sender_id = auth.uid() then 'You'
      when profiles.role = 'admin' then 'Pickuply'
      else split_part(coalesce(profiles.full_name, 'Pickuply'), ' ', 1)
    end,
    messages.sender_id = auth.uid()
      and exists (
        select 1
        from public.message_reads
        where message_reads.thread_id = target_thread
          and message_reads.profile_id is distinct from auth.uid()
          and message_reads.last_read_at >= messages.created_at
      ),
    messages.action_href
  from public.messages
  join public.profiles on profiles.id = messages.sender_id
  where messages.thread_id = target_thread
    and messages.deleted_at is null
  order by messages.created_at;
end;
$$;

revoke all on function public.thread_messages(uuid) from public, anon, service_role;
grant execute on function public.thread_messages(uuid) to authenticated;

-- Keep the current inbox and job-summary shapes. Only skip hidden messages.
do $$
declare
  fn regprocedure;
  src text;
  next text;
begin
  foreach fn in array array[
    'public.my_inbox()'::regprocedure,
    'public.job_message_summary(uuid)'::regprocedure
  ]
  loop
    src := pg_get_functiondef(fn);
    if src ilike '%messages.deleted_at is null%' then
      continue;
    end if;
    next := replace(
      src,
      'where messages.thread_id = threads.id',
      'where messages.thread_id = threads.id and messages.deleted_at is null'
    );
    if next = src then
      raise exception '% message filter was not found', fn::text;
    end if;
    execute next;
  end loop;
end $$;

revoke all on function public.my_inbox() from public, anon, service_role;
grant execute on function public.my_inbox() to authenticated;

revoke all on function public.job_message_summary(uuid) from public, anon, service_role;
grant execute on function public.job_message_summary(uuid) to authenticated;

create or replace function public.admin_open_threads(include_test boolean)
returns table (
  thread_id uuid,
  kind text,
  label text,
  unread integer,
  last_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  lane boolean := public.actor_is_test();
  show_all boolean := coalesce(include_test, false) and public.is_admin() and not lane;
begin
  if not public.is_admin() then
    return;
  end if;

  return query
  select
    threads.id,
    threads.kind,
    case
      when threads.kind = 'support' then 'Support · ' || split_part(coalesce(profiles.full_name, 'Pickuply'), ' ', 1)
      else 'Job in ' || left(coalesce(jobs.pickup_area, 'the service area'), 80)
    end,
    (
      select count(*)::integer
      from public.messages
      where messages.thread_id = threads.id
        and messages.deleted_at is null
        and messages.sender_id is distinct from auth.uid()
        and messages.created_at > coalesce(
          (
            select message_reads.last_read_at
            from public.message_reads
            where message_reads.thread_id = threads.id
              and message_reads.profile_id = auth.uid()
          ),
          '-infinity'::timestamptz
        )
    ),
    (
      select max(messages.created_at)
      from public.messages
      where messages.thread_id = threads.id
        and messages.deleted_at is null
    )
  from public.message_threads threads
  left join public.jobs on jobs.id = threads.job_id
  left join public.profiles on profiles.id = threads.requester_id
  where (threads.closes_at is null or threads.closes_at > now())
    and (
      show_all
      or coalesce(jobs.is_test, profiles.is_test, false) = lane
    )
  order by 5 desc nulls last;
end;
$$;

revoke all on function public.admin_open_threads(boolean) from public, anon, service_role;
grant execute on function public.admin_open_threads(boolean) to authenticated;

-- Hides one customer or driver message. The row, file, and audit copy remain.
-- Unread counts skip the hidden message. An unsent alert or text for that message
-- is closed without sending a text, email, or push.
create or replace function public.admin_delete_message(target_message uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  message_row public.messages%rowtype;
  sender_role text;
  sender_name text;
  files jsonb;
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;

  select * into message_row
  from public.messages
  where id = target_message
  for update;

  if message_row.id is null then
    raise exception 'that message was not found';
  end if;
  if message_row.deleted_at is not null then
    raise exception 'that message is already deleted';
  end if;

  select profiles.role::text,
    case
      when profiles.role = 'admin' then 'Pickuply'
      else split_part(coalesce(profiles.full_name, 'Pickuply'), ' ', 1)
    end
  into sender_role, sender_name
  from public.profiles
  where profiles.id = message_row.sender_id;

  if sender_role is distinct from 'customer' and sender_role is distinct from 'driver' then
    raise exception 'only a customer or driver message can be deleted';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', message_attachments.id,
    'storage_path', message_attachments.storage_path
  )), '[]'::jsonb)
  into files
  from public.message_attachments
  where message_attachments.message_id = message_row.id;

  update public.messages
  set deleted_at = now(),
      deleted_by = auth.uid()
  where id = message_row.id;

  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (
    auth.uid(),
    'message_deleted',
    'message',
    message_row.id,
    jsonb_build_object(
      'message_id', message_row.id,
      'thread_id', message_row.thread_id,
      'sender_id', message_row.sender_id,
      'sender_name', sender_name,
      'sender_role', sender_role,
      'body', message_row.body,
      'body_original', message_row.body_original,
      'message_created_at', message_row.created_at,
      'attachments', files
    )
  );

  update public.notifications
  set read_at = coalesce(read_at, now()),
      push_sent_at = coalesce(push_sent_at, now()),
      email_sent_at = coalesce(email_sent_at, now()),
      sms_sent_at = coalesce(sms_sent_at, now())
  where dedupe_key = 'message:' || message_row.id::text
     or dedupe_key like 'message:' || message_row.id::text || ':%';

  update public.transactional_sms
  set status = 'skipped',
      skip_reason = 'message_deleted',
      claimed_at = coalesce(claimed_at, now()),
      retryable = false,
      updated_at = now()
  where provider_sid is null
    and status = 'queued'
    and dedupe_key ~ (
      '^(message|unread):[0-9a-f-]{36}:[0-9a-f-]{36}:' || message_row.id::text || '$'
    );
end;
$$;

revoke all on function public.admin_delete_message(uuid) from public, anon, service_role;
grant execute on function public.admin_delete_message(uuid) to authenticated;

create or replace function public.message_controls_ready()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'messages'
      and column_name = 'deleted_at'
  ) and exists (
    select 1
    from pg_proc proc
    join pg_namespace namespace on namespace.oid = proc.pronamespace
    where namespace.nspname = 'public'
      and proc.proname = 'admin_delete_message'
  );
$$;

revoke all on function public.message_controls_ready() from public, anon, authenticated;
grant execute on function public.message_controls_ready() to service_role;
