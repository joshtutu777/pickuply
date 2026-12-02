-- Message texts use the booking-text outbox. The in-app alert stays.
-- message_sms_enabled_at stays empty until the new application is serving.
-- Messages saved before that time are not queued and are not reminded.

alter table public.platform_settings
  add column if not exists message_sms_enabled_at timestamptz;

alter table public.transactional_sms
  add column if not exists thread_id uuid references public.message_threads (id) on delete set null;

create index if not exists transactional_sms_message_window_idx
  on public.transactional_sms (thread_id, profile_id, created_at desc)
  where kind = 'message_alert' and status <> 'skipped';

-- One worker records the text. A second try for the same message does nothing.
-- A text inside five minutes of the last real text is stored as throttled and does not move that window.
create or replace function public.enqueue_message_alert(
  target_message uuid,
  target_thread uuid,
  target_profile uuid,
  target_job uuid,
  target_body text,
  target_phone text,
  target_status text,
  target_reason text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  dedupe text;
  anchor timestamptz;
  stored_status text;
  stored_reason text;
  stored_phone text;
  inserted uuid;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  if target_status not in ('queued', 'skipped') then
    raise exception 'status is not valid';
  end if;
  if not exists (
    select 1
    from public.messages message
    join public.platform_settings settings on settings.id = 1
    where message.id = target_message
      and message.thread_id = target_thread
      and message.sender_id is distinct from target_profile
      and settings.message_sms_enabled_at is not null
      and message.created_at >= settings.message_sms_enabled_at
  ) then
    return 'inactive';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(target_thread::text || ':' || target_profile::text, 0));
  dedupe := 'message:' || target_thread::text || ':' || target_profile::text || ':' || target_message::text;
  stored_status := target_status;
  stored_reason := nullif(target_reason, '');
  stored_phone := nullif(target_phone, '');
  if stored_status = 'queued' and (stored_phone is null or stored_phone !~ '^\+1[2-9][0-9]{2}[2-9][0-9]{6}$') then
    stored_status := 'skipped';
    stored_reason := 'invalid_phone';
    stored_phone := null;
  end if;
  if stored_status = 'queued' then
    select created_at into anchor
    from public.transactional_sms
    where kind = 'message_alert'
      and thread_id = target_thread
      and profile_id = target_profile
      and status <> 'skipped'
    order by created_at desc
    limit 1;
    if anchor is not null and anchor > now() - interval '5 minutes' then
      stored_status := 'skipped';
      stored_reason := 'throttled';
      stored_phone := null;
    end if;
  end if;

  insert into public.transactional_sms (
    dedupe_key, profile_id, job_id, thread_id, kind, body, to_phone, status, skip_reason, claimed_at, attempt_count, retryable
  )
  values (
    dedupe,
    target_profile,
    target_job,
    target_thread,
    'message_alert',
    left(coalesce(target_body, ''), 640),
    stored_phone,
    stored_status,
    case when stored_status = 'skipped' then coalesce(stored_reason, 'skipped') else null end,
    case when stored_status = 'skipped' then now() else null end,
    0,
    false
  )
  on conflict (dedupe_key) do nothing
  returning id into inserted;
  if inserted is null then
    return 'exists';
  end if;
  return stored_status;
end;
$$;

revoke all on function public.enqueue_message_alert(uuid, uuid, uuid, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.enqueue_message_alert(uuid, uuid, uuid, uuid, text, text, text, text) to service_role;

drop function if exists public.post_message(uuid, text);

create function public.post_message(target_thread uuid, message_body text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  thread public.message_threads%rowtype;
  clean text := btrim(coalesce(message_body, ''));
  shown text;
  message_id uuid;
  area text;
begin
  if uid is null then
    raise exception 'sign in required';
  end if;
  if not public.message_participant(target_thread) then
    raise exception 'you cannot post in this thread';
  end if;
  if char_length(clean) < 1 or char_length(clean) > 1000 then
    raise exception 'enter a message';
  end if;

  select * into thread from public.message_threads where id = target_thread;
  if thread.resolved_at is not null or (thread.closes_at is not null and thread.closes_at <= now()) then
    raise exception 'this conversation is closed';
  end if;

  shown := public.redact_contact(clean);
  insert into public.messages (thread_id, sender_id, body, body_original)
  values (target_thread, uid, shown, clean)
  returning id into message_id;

  perform public.mark_thread_read(target_thread);

  if thread.job_id is not null then
    select left(pickup_area, 80) into area from public.jobs where id = thread.job_id;
  end if;

  if thread.requester_id is distinct from uid then
    perform public.enqueue_notification(
      thread.requester_id, thread.job_id, 'new_message', 'New message',
      'You have a new message.',
      public.message_href(target_thread, thread.requester_id),
      'message:' || message_id
    );
  end if;

  if thread.driver_id is not null and thread.driver_id is distinct from uid then
    perform public.enqueue_notification(
      thread.driver_id, thread.job_id, 'new_message', 'New message',
      'You have a new message.',
      public.message_href(target_thread, thread.driver_id),
      'message:' || message_id
    );
  end if;

  if not public.is_admin() then
    perform public.enqueue_notification(
      admin_row.id, thread.job_id, 'new_message', 'New message',
      case
        when thread.kind = 'support' then 'New support message.'
        else 'New message on a job in ' || coalesce(area, 'the service area') || '.'
      end,
      public.message_href(target_thread, admin_row.id),
      'message:' || message_id || ':' || admin_row.id
    )
    from public.profiles admin_row
    where admin_row.role = 'admin' and admin_row.id is distinct from uid;
  end if;
  return message_id;
end;
$$;

revoke all on function public.post_message(uuid, text) from public, anon, service_role;
grant execute on function public.post_message(uuid, text) to authenticated;

create or replace function public.message_sms_ready()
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
      and table_name = 'platform_settings'
      and column_name = 'message_sms_enabled_at'
  ) and exists (
    select 1
    from pg_proc proc
    join pg_namespace namespace on namespace.oid = proc.pronamespace
    where namespace.nspname = 'public'
      and proc.proname = 'enqueue_message_alert'
  );
$$;

revoke all on function public.message_sms_ready() from public, anon, authenticated;
grant execute on function public.message_sms_ready() to service_role;
