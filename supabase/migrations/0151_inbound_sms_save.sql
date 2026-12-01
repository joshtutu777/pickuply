-- Save an inbound text in the existing Texts inbox.
-- The previous function failed because provider_sid was both a parameter and a column.
-- A normal reply is stored and is not answered. STOP, START, and HELP keep their replies.
-- This file does not send a text.

create or replace function public.record_inbound_sms(target_phone text, body text, provider_sid text, keyword text)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
#variable_conflict use_column
declare
  e164 text := public.sms_e164(record_inbound_sms.target_phone);
  owner uuid;
  owner_name text;
  owner_role text;
  thread uuid;
  saved uuid;
  reply_body text;
  incoming_sid text := record_inbound_sms.provider_sid;
  incoming_body text := record_inbound_sms.body;
  incoming_keyword text := record_inbound_sms.keyword;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  if e164 is null or incoming_sid is null or char_length(incoming_sid) < 4 or char_length(incoming_sid) > 64 then
    raise exception 'message is not valid';
  end if;
  if incoming_keyword not in ('stop', 'start', 'help', 'message') then
    raise exception 'message is not valid';
  end if;
  if btrim(coalesce(incoming_body, '')) = '' then
    raise exception 'message is not valid';
  end if;
  select users.id, coalesce(nullif(btrim(profiles.full_name), ''), 'Pickuply'), profiles.role::text
  into owner, owner_name, owner_role
  from auth.users
  left join public.profiles on profiles.id = users.id
  where public.sms_e164(users.phone) = e164
  limit 1;

  insert into public.sms_threads (phone, profile_id, contact_name, contact_role, last_body, last_at)
  values (e164, owner, owner_name, owner_role, left(btrim(incoming_body), 160), now())
  on conflict (phone) do update
  set profile_id = coalesce(excluded.profile_id, sms_threads.profile_id),
      contact_name = coalesce(excluded.contact_name, sms_threads.contact_name),
      contact_role = coalesce(excluded.contact_role, sms_threads.contact_role),
      last_body = excluded.last_body,
      last_at = now()
  returning id into thread;

  insert into public.sms_messages (
    thread_id, profile_id, direction, body, segments, provider_sid, status, dedupe_key, sent_at
  ) values (
    thread, owner, 'in', left(btrim(incoming_body), 1000), 1, incoming_sid, 'delivered', 'in:' || incoming_sid, now()
  )
  on conflict (provider_sid) do nothing
  returning id into saved;

  if saved is null then
    return true;
  end if;

  update public.sms_threads
  set unread_count = unread_count + 1
  where id = thread;

  if incoming_keyword = 'message' then
    return false;
  end if;

  if incoming_keyword = 'stop' then
    perform public.record_sms_opt_out(e164);
    reply_body := 'You are unsubscribed from optional Pickuply texts. Sign-in codes are separate.';
  elsif incoming_keyword = 'start' then
    perform public.record_sms_resubscribe(e164);
    reply_body := 'You are signed up for optional Pickuply texts again. Reply STOP to opt out. Sign-in codes are separate.';
  else
    reply_body := 'Pickuply optional texts. Reply STOP to opt out. Email info@pickuplyapp.com for help.';
  end if;

  insert into public.sms_messages (
    thread_id, profile_id, direction, body, segments, status, dedupe_key, sent_at
  ) values (
    thread, owner, 'out', reply_body, 1, 'sent', 'auto:' || incoming_sid, now()
  )
  on conflict (dedupe_key) do nothing;

  update public.sms_threads
  set last_body = left(reply_body, 160), last_at = now()
  where id = thread;
  return false;
end;
$function$;

revoke all on function public.record_inbound_sms(text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_inbound_sms(text, text, text, text) to service_role;

create or replace function public.recover_inbound_sms(
  target_phone text,
  body text,
  provider_sid text,
  received_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
#variable_conflict use_column
declare
  e164 text := public.sms_e164(recover_inbound_sms.target_phone);
  incoming_sid text := recover_inbound_sms.provider_sid;
  incoming_body text := recover_inbound_sms.body;
  owner uuid;
  owner_name text;
  owner_role text;
  thread uuid;
  saved uuid;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  if e164 is null or incoming_sid is null or received_at is null or btrim(coalesce(incoming_body, '')) = '' then
    raise exception 'message is not valid';
  end if;
  select users.id, coalesce(nullif(btrim(profiles.full_name), ''), 'Pickuply'), profiles.role::text
  into owner, owner_name, owner_role
  from auth.users
  left join public.profiles on profiles.id = users.id
  where public.sms_e164(users.phone) = e164
  limit 1;

  insert into public.sms_threads (phone, profile_id, contact_name, contact_role, last_body, last_at, created_at)
  values (e164, owner, owner_name, owner_role, left(btrim(incoming_body), 160), received_at, received_at)
  on conflict (phone) do update
  set profile_id = coalesce(sms_threads.profile_id, excluded.profile_id),
      contact_name = coalesce(sms_threads.contact_name, excluded.contact_name),
      contact_role = coalesce(sms_threads.contact_role, excluded.contact_role),
      last_body = case when sms_threads.last_at is null or sms_threads.last_at <= excluded.last_at then excluded.last_body else sms_threads.last_body end,
      last_at = case when sms_threads.last_at is null or sms_threads.last_at <= excluded.last_at then excluded.last_at else sms_threads.last_at end
  returning id into thread;

  insert into public.sms_messages (
    thread_id, profile_id, direction, body, segments, provider_sid, status, dedupe_key, sent_at, created_at
  ) values (
    thread, owner, 'in', left(btrim(incoming_body), 1000), 1, incoming_sid, 'delivered', 'in:' || incoming_sid, received_at, received_at
  )
  on conflict (provider_sid) do nothing
  returning id into saved;

  if saved is null then
    return false;
  end if;
  update public.sms_threads
  set unread_count = unread_count + 1
  where id = thread;
  return true;
end;
$function$;

revoke all on function public.recover_inbound_sms(text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.recover_inbound_sms(text, text, text, timestamptz) to service_role;

create or replace function public.inbound_sms_save_ready()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select true;
$$;

revoke all on function public.inbound_sms_save_ready() from public, anon, authenticated;
grant execute on function public.inbound_sms_save_ready() to service_role;
