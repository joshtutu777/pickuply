-- Removes the shared SMS opt-out record added in 0199.
-- Do not apply this file to the hosted project unless the owner asks to roll 0199 back.
-- Run it in one transaction, with the earlier app serving.
-- Opt-outs recorded since 0199 stay in sms_consents and sms_threads. Cancelled texts stay cancelled.

drop trigger transactional_sms_skip_opted_out on public.transactional_sms;
drop trigger sms_consents_keep_opt_out on public.sms_consents;

CREATE OR REPLACE FUNCTION public.admin_prepare_sms_reply(target uuid, body text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  thread public.sms_threads%rowtype;
  saved uuid;
  final_body text := btrim(body);
begin
  if not public.is_admin() then
    raise exception 'only an admin can reply';
  end if;
  if final_body is null or left(final_body, 9) <> 'Pickuply:' or char_length(final_body) > 640 then
    raise exception 'Start the text with Pickuply: and keep it short.';
  end if;
  if not exists (select 1 from public.platform_settings where id = 1 and sms_enabled) then
    raise exception 'Texting is turned off.';
  end if;
  select * into thread from public.sms_threads where id = target;
  if thread.id is null then
    raise exception 'That conversation was not found.';
  end if;
  if thread.opted_out then
    raise exception 'This person opted out.';
  end if;
  if thread.profile_id is not null and public.profile_is_test(thread.profile_id) is distinct from public.actor_is_test() then
    raise exception 'That conversation is not in this admin lane.';
  end if;
  insert into public.sms_messages (
    thread_id, profile_id, direction, body, segments, status, dedupe_key
  ) values (
    thread.id,
    thread.profile_id,
    'out',
    final_body,
    case when char_length(final_body) <= 160 then 1 else ceil(char_length(final_body) / 153.0)::integer end,
    'queued',
    'reply:' || thread.id::text || ':' || md5(final_body || clock_timestamp()::text)
  )
  returning id into saved;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'admin_sms_reply', 'sms_thread', thread.id, jsonb_build_object('message', saved));
  return jsonb_build_object('messageId', saved, 'phone', thread.phone);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.admin_sms_search(query text)
 RETURNS TABLE(profile_id uuid, full_name text, role text, phone text, is_online boolean, promotional boolean, sms_enabled boolean, opted_out boolean, suspended boolean, driver_status text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  needle text := regexp_replace(btrim(coalesce(query, '')), '[%_\\]', '', 'g');
  digits text := regexp_replace(needle, '\D', '', 'g');
begin
  if not public.is_admin() then
    raise exception 'only an admin can search recipients';
  end if;
  if char_length(needle) < 2 then
    return;
  end if;
  return query
  select
    profiles.id,
    coalesce(nullif(btrim(profiles.full_name), ''), 'Pickuply'),
    profiles.role::text,
    public.sms_e164(users.phone),
    coalesce(drivers.is_online, false),
    coalesce(prefs.promotional_sms, false),
    coalesce(prefs.sms_enabled, false),
    exists (
      select 1 from public.sms_consents consents
      where consents.profile_id = profiles.id and consents.opted_out_at is not null
    ) or exists (
      select 1 from public.sms_threads threads
      where threads.phone = public.sms_e164(users.phone) and threads.opted_out
    ),
    public.account_is_suspended(profiles.id),
    drivers.status::text
  from public.profiles
  join auth.users on users.id = profiles.id
  left join public.drivers on drivers.profile_id = profiles.id
  left join public.notification_preferences prefs on prefs.profile_id = profiles.id
  where profiles.is_test = public.actor_is_test()
    and profiles.deleted_at is null
    and profiles.role::text in ('customer', 'driver')
    and (
      profiles.id::text = needle
      or profiles.role::text = lower(needle)
      or coalesce((
        select bool_and(profiles.full_name ilike '%' || part || '%')
        from unnest(string_to_array(lower(needle), ' ')) as part
        where part <> ''
      ), false)
      or (char_length(digits) >= 3 and regexp_replace(coalesce(users.phone, ''), '\D', '', 'g') like '%' || digits || '%')
    )
  order by profiles.full_name
  limit 25;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.admin_start_dispatch(target_job uuid, driver_ids uuid[], body text)
 RETURNS TABLE(driver_id uuid, phone text, included boolean, reason text, recipient_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  job_row public.jobs%rowtype;
  private_row public.job_private%rowtype;
  broadcast uuid;
  candidate uuid;
  profile_row public.profiles%rowtype;
  driver_row public.drivers%rowtype;
  opted_out boolean;
  sms_on boolean;
  recent boolean;
  recipient uuid;
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  if btrim(coalesce(body, '')) = '' then
    raise exception 'message is empty';
  end if;
  select * into job_row from public.jobs where id = target_job;
  select * into private_row from public.job_private where job_id = target_job;
  if private_row.pickup_address is not null and position(lower(private_row.pickup_address) in lower(body)) > 0 then
    raise exception 'exact addresses cannot be texted';
  end if;
  if private_row.dropoff_address is not null and position(lower(private_row.dropoff_address) in lower(body)) > 0 then
    raise exception 'exact addresses cannot be texted';
  end if;
  insert into public.dispatch_broadcasts (job_id, body, created_by)
  values (target_job, left(btrim(body), 600), auth.uid())
  returning id into broadcast;

  foreach candidate in array coalesce(driver_ids, '{}'::uuid[])
  loop
    profile_row := null;
    driver_row := null;
    select * into profile_row from public.profiles where id = candidate;
    select * into driver_row from public.drivers where profile_id = candidate;
    recent := exists (
      select 1
      from public.dispatch_recipients existing
      join public.dispatch_broadcasts earlier on earlier.id = existing.broadcast_id
      where earlier.job_id = target_job
        and existing.driver_id = candidate
        and earlier.created_at > now() - interval '1 hour'
        and earlier.id is distinct from broadcast
    );
    select exists (
      select 1 from public.sms_consents where profile_id = candidate and opted_out_at is not null
    ) into opted_out;
    select sms_enabled into sms_on from public.notification_preferences where profile_id = candidate;
    if profile_row.id is null or driver_row.profile_id is null
      or profile_row.blocked or public.account_is_suspended(candidate)
      or driver_row.status not in ('active', 'approved_new')
      or not public.driver_can_work_market(candidate, job_row.market_id) then
      driver_id := candidate; phone := null; included := false; reason := 'Not eligible'; recipient_id := null; return next;
    elsif recent then
      driver_id := candidate; phone := null; included := false; reason := 'Already texted this hour'; recipient_id := null; return next;
    elsif coalesce(opted_out, false) or not coalesce(sms_on, false) then
      driver_id := candidate; phone := null; included := false; reason := 'Texting is off for this driver'; recipient_id := null; return next;
    else
      insert into public.dispatch_recipients (broadcast_id, driver_id)
      values (broadcast, candidate)
      returning id into recipient;
      driver_id := candidate; phone := profile_row.phone; included := true; reason := null; recipient_id := recipient; return next;
    end if;
  end loop;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'emergency_dispatch', 'job', target_job, jsonb_build_object('broadcast_id', broadcast));
end;
$function$
;

CREATE OR REPLACE FUNCTION public.claim_due_payment_reminder()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  item public.payment_sms_reminders%rowtype;
  job_row public.jobs%rowtype;
  phone text;
  opted_out boolean;
  sms_enabled boolean;
  is_test boolean;
  platform_sms boolean;
  intent text;
  livemode boolean;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;

  update public.payment_sms_reminders
  set status = 'unknown',
      failure_reason = 'provider did not answer',
      updated_at = now()
  where status = 'sending'
    and provider_sid is null
    and claimed_at < now() - interval '2 minutes';

  update public.payment_sms_reminders reminders
  set status = 'skipped', updated_at = now()
  from public.jobs
  where reminders.job_id = jobs.id
    and reminders.status = 'pending'
    and reminders.reminder_type is distinct from 'expired'
    and (
      jobs.payment_status is distinct from 'awaiting_payment'
      or jobs.status is distinct from 'assigned'
      or jobs.payment_due_at is null
      or jobs.payment_due_at <= now()
      or reminders.deadline is distinct from jobs.payment_due_at
      or reminders.send_at >= reminders.deadline
    );

  select reminders.* into item
  from public.payment_sms_reminders reminders
  join public.jobs on jobs.id = reminders.job_id
  where reminders.status = 'pending'
    and reminders.send_at <= now()
    and jobs.payment_status = 'awaiting_payment'
    and jobs.status = 'assigned'
    and jobs.payment_due_at = reminders.deadline
    and jobs.payment_due_at > now()
    and jobs.assigned_driver_id is not null
    and (
      jobs.pricing_method = 'quote'
      or exists (
        select 1 from public.job_offers offers
        where offers.id = jobs.accepted_offer_id
          and offers.status = 'chosen'
      )
    )
  order by reminders.send_at, reminders.id
  for update of reminders skip locked
  limit 1;

  if not found then
    return null;
  end if;

  select * into job_row from public.jobs where id = item.job_id;
  select public.sms_e164(users.phone) into phone
  from auth.users
  where users.id = job_row.customer_id;
  select
    exists (
      select 1 from public.sms_consents consents
      where consents.profile_id = job_row.customer_id
        and consents.opted_out_at is not null
    )
    or exists (
      select 1 from public.sms_threads threads
      where threads.phone = public.sms_e164(users.phone)
        and threads.opted_out
    ),
    coalesce(prefs.sms_enabled, false),
    profiles.is_test
  into opted_out, sms_enabled, is_test
  from public.profiles
  join auth.users on users.id = profiles.id
  left join public.notification_preferences prefs on prefs.profile_id = profiles.id
  where profiles.id = job_row.customer_id;
  select settings.sms_enabled into platform_sms from public.platform_settings settings where settings.id = 1;
  select payments.payment_intent_id, payments.stripe_livemode
  into intent, livemode
  from public.job_payments payments
  where payments.job_id = job_row.id;

  update public.payment_sms_reminders
  set status = 'sending', claimed_at = now(), updated_at = now()
  where id = item.id;

  return jsonb_build_object(
    'id', item.id,
    'jobId', item.job_id,
    'reminderType', item.reminder_type,
    'deadline', item.deadline,
    'sendAt', item.send_at,
    'phone', phone,
    'optedOut', coalesce(opted_out, false),
    'smsEnabled', coalesce(sms_enabled, false),
    'isTest', coalesce(is_test, false),
    'platformSms', coalesce(platform_sms, false),
    'paymentIntentId', coalesce(intent, job_row.stripe_payment_intent_id),
    'recordedLivemode', livemode
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.claim_expired_payment_notice()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  item public.payment_sms_reminders%rowtype;
  job_row public.jobs%rowtype;
  phone text;
  opted_out boolean;
  total_cents integer;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;

  update public.payment_sms_reminders
  set status = 'unknown',
      failure_reason = 'provider did not answer',
      updated_at = now()
  where status = 'sending'
    and reminder_type = 'expired'
    and provider_sid is null
    and claimed_at < now() - interval '2 minutes';

  select reminders.* into item
  from public.payment_sms_reminders reminders
  where reminders.status = 'pending'
    and reminders.reminder_type = 'expired'
    and reminders.send_at <= now()
  order by reminders.send_at, reminders.id
  for update skip locked
  limit 1;

  if not found then
    return null;
  end if;

  select * into job_row from public.jobs where id = item.job_id;
  select public.sms_e164(users.phone) into phone
  from auth.users
  where users.id = job_row.customer_id;
  select
    exists (
      select 1 from public.sms_consents consents
      where consents.profile_id = job_row.customer_id
        and consents.opted_out_at is not null
    )
    or exists (
      select 1 from public.sms_threads threads
      where threads.profile_id = job_row.customer_id
        and threads.opted_out
    )
    or not exists (
      select 1 from public.sms_consents consents
      where consents.profile_id = job_row.customer_id
        and consents.consented_at is not null
        and consents.opted_out_at is null
    )
  into opted_out;
  select (events.data->>'total_cents')::integer into total_cents
  from public.job_events events
  where events.job_id = item.job_id
    and events.type = 'payment_deadline'
    and events.data->>'total_cents' ~ '^[0-9]+$'
  order by events.created_at desc
  limit 1;

  update public.payment_sms_reminders
  set status = 'sending', claimed_at = now(), updated_at = now()
  where id = item.id;

  return jsonb_build_object(
    'id', item.id,
    'jobId', item.job_id,
    'reminderType', item.reminder_type,
    'deadline', item.deadline,
    'phone', phone,
    'optedOut', coalesce(opted_out, true),
    'isTest', coalesce(job_row.is_test, false),
    'totalCents', total_cents,
    'city', job_row.pickup_area,
    'service', job_row.service
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.enqueue_message_alert(target_message uuid, target_thread uuid, target_profile uuid, target_job uuid, target_body text, target_phone text, target_status text, target_reason text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$
;

CREATE OR REPLACE FUNCTION public.finish_sms_provider(target_message uuid, next_status text, provider_sid text, failure_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_admin() then
    raise exception 'not allowed';
  end if;
  if next_status not in ('accepted', 'failed', 'unknown') then
    raise exception 'status is not valid';
  end if;
  update public.sms_messages
  set status = next_status,
      provider_sid = coalesce(finish_sms_provider.provider_sid, sms_messages.provider_sid),
      failure_reason = left(failure_reason, 80),
      sent_at = coalesce(sent_at, now())
  where id = target_message
    and status = 'queued';
end;
$function$
;

CREATE OR REPLACE FUNCTION public.record_inbound_sms(target_phone text, body text, provider_sid text, keyword text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    update public.sms_threads set opted_out = true where id = thread;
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
$function$
;

CREATE OR REPLACE FUNCTION public.record_sms_opt_in(target_phone text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  owner uuid;
  digits text;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  digits := regexp_replace(coalesce(target_phone, ''), '\D', '', 'g');
  if digits = '' then
    return;
  end if;
  select id into owner
  from auth.users
  where regexp_replace(coalesce(phone, ''), '\D', '', 'g') = digits
  limit 1;
  if owner is null then
    return;
  end if;
  update public.sms_consents
    set opted_out_at = null
    where profile_id = owner
      and opted_out_at is not null;
  insert into public.notification_preferences (profile_id, sms_enabled)
  values (owner, true)
  on conflict (profile_id) do update
    set sms_enabled = true,
        updated_at = now();
end;
$function$
;

CREATE OR REPLACE FUNCTION public.record_sms_opt_out(target_phone text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  owner uuid;
  digits text;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  digits := regexp_replace(coalesce(target_phone, ''), '\D', '', 'g');
  if digits = '' then
    return;
  end if;
  select id into owner
  from auth.users
  where regexp_replace(coalesce(phone, ''), '\D', '', 'g') = digits
  limit 1;
  if owner is null then
    return;
  end if;
  update public.sms_consents
    set opted_out_at = now()
    where profile_id = owner
      and opted_out_at is null;
  insert into public.notification_preferences (profile_id, sms_enabled)
  values (owner, false)
  on conflict (profile_id) do update
    set sms_enabled = false,
        updated_at = now();
end;
$function$
;

CREATE OR REPLACE FUNCTION public.record_sms_resubscribe(target_phone text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  owner uuid;
  e164 text := public.sms_e164(target_phone);
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  select id into owner from auth.users where public.sms_e164(phone) = e164 limit 1;
  if owner is not null then
    update public.sms_consents set opted_out_at = null where profile_id = owner;
    insert into public.notification_preferences (profile_id, sms_enabled)
    values (owner, true)
    on conflict (profile_id) do update
      set sms_enabled = true, updated_at = now();
  end if;
  update public.sms_threads set opted_out = false where phone = e164;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.recover_inbound_sms(target_phone text, body text, provider_sid text, received_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$
;

CREATE OR REPLACE FUNCTION public.reserve_sms_message(target_campaign uuid, target_profile uuid, target_phone text, body text, segment_count integer)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  saved uuid;
  thread uuid;
  e164 text := public.sms_e164(target_phone);
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  if e164 is null then
    return null;
  end if;
  if not exists (select 1 from public.sms_campaigns where id = target_campaign and status = 'sending') then
    return null;
  end if;
  if public.sms_thread_opted_out(target_profile, e164) or exists (
    select 1 from public.sms_consents consents
    where consents.profile_id = target_profile and consents.opted_out_at is not null
  ) then
    return null;
  end if;
  insert into public.sms_threads (phone, profile_id)
  values (e164, target_profile)
  on conflict (phone) do update
  set profile_id = coalesce(public.sms_threads.profile_id, excluded.profile_id)
  returning id into thread;
  insert into public.sms_messages (
    thread_id, campaign_id, profile_id, direction, body, segments, status, dedupe_key, sent_at
  ) values (
    thread, target_campaign, target_profile, 'out', body, greatest(segment_count, 1), 'queued', target_campaign::text || ':' || e164, now()
  )
  on conflict (dedupe_key) do nothing
  returning id into saved;
  return saved;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.sms_audience_rows(lane boolean, purpose text, audience jsonb)
 RETURNS TABLE(profile_id uuid, full_name text, phone text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  kind text := coalesce(audience ->> 'kind', '');
  wanted uuid[];
  chosen_markets uuid[];
  chosen_status text;
begin
  if purpose not in ('promotional', 'operational') then
    raise exception 'choose promotional or operational';
  end if;
  if kind not in ('person', 'selected', 'customers', 'drivers', 'online_drivers', 'phone') then
    raise exception 'choose an audience';
  end if;
  begin
    wanted := coalesce(array(select jsonb_array_elements_text(audience -> 'ids'))::uuid[], '{}');
  exception when others then
    raise exception 'choose a customer or a driver';
  end;
  if kind = 'person' and cardinality(wanted) <> 1 then
    raise exception 'choose one customer or driver';
  end if;
  if kind = 'selected' and cardinality(wanted) < 1 then
    raise exception 'choose a customer or driver';
  end if;
  if kind in ('drivers', 'online_drivers') or public.sms_audience_filtered(audience) then
    chosen_markets := public.sms_audience_markets(audience);
    chosen_status := public.sms_audience_driver_status(audience);
  end if;

  return query
  with people as (
    select
      profiles.id,
      coalesce(nullif(btrim(profiles.full_name), ''), 'Pickuply') as full_name,
      profiles.role::text as role,
      public.sms_e164(users.phone) as phone,
      coalesce(drivers.is_online, false) as is_online,
      drivers.status::text as driver_status,
      drivers.driving_stopped_at,
      coalesce(prefs.promotional_sms, false) as promotional,
      coalesce(prefs.sms_enabled, false) as sms_enabled,
      exists (
        select 1 from public.sms_consents consents
        where consents.profile_id = profiles.id and consents.opted_out_at is not null
      ) or exists (
        select 1 from public.sms_threads threads
        where threads.phone = public.sms_e164(users.phone) and threads.opted_out
      ) as opted_out,
      public.account_is_suspended(profiles.id) as suspended
    from public.profiles
    join auth.users on users.id = profiles.id
    left join public.drivers on drivers.profile_id = profiles.id
    left join public.notification_preferences prefs on prefs.profile_id = profiles.id
    where profiles.is_test = lane
      and profiles.test_retired_at is null
      and profiles.deleted_at is null
      and coalesce(profiles.blocked, false) = false
      and public.sms_e164(users.phone) is not null
      and profiles.role::text in ('customer', 'driver')
  )
  select distinct on (people.phone) people.id, people.full_name, people.phone
  from people
  where not people.opted_out
    and (
      (purpose = 'promotional' and people.promotional and not people.suspended)
      or (
        purpose = 'operational'
        and people.sms_enabled
        and (not people.suspended or kind in ('person', 'selected', 'phone'))
      )
    )
    and (
      (kind = 'phone' and people.phone = public.sms_e164(audience ->> 'phone'))
      or (kind in ('person', 'selected') and people.id = any (wanted))
      or (kind = 'customers' and people.role = 'customer')
      or (
        kind in ('drivers', 'online_drivers')
        and people.driver_status is not null
        and people.driving_stopped_at is null
        and public.sms_driver_matches(people.id, chosen_markets, chosen_status)
        and (kind <> 'online_drivers' or people.is_online)
      )
    )
  order by people.phone, people.id;

  if kind = 'phone' and purpose = 'operational' then
    return query
    select null::uuid, 'Entered number'::text, public.sms_e164(audience ->> 'phone')
    where public.sms_e164(audience ->> 'phone') is not null
      and not exists (
        select 1
        from public.profiles
        join auth.users on users.id = profiles.id
        where profiles.deleted_at is null
          and public.sms_e164(users.phone) = public.sms_e164(audience ->> 'phone')
      )
      and not exists (
        select 1 from public.sms_threads threads
        where threads.phone = public.sms_e164(audience ->> 'phone')
          and threads.opted_out
      )
      and not exists (
        select 1
        from public.sms_consents consents
        join auth.users users on users.id = consents.profile_id
        where consents.opted_out_at is not null
          and public.sms_e164(users.phone) = public.sms_e164(audience ->> 'phone')
      );
  end if;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.sms_campaign_recipients(target uuid)
 RETURNS TABLE(profile_id uuid, phone text, opted_out boolean, is_test boolean, promotional boolean, sms_enabled boolean, suspended boolean, role text, driver_eligible boolean, is_online boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  item public.sms_campaigns%rowtype;
  filtered boolean;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  select * into item from public.sms_campaigns where id = target and status = 'sending';
  if item.id is null then
    return;
  end if;
  filtered := public.sms_audience_filtered(item.audience)
    and coalesce(item.audience ->> 'kind', '') in ('drivers', 'online_drivers');
  return query
  with chosen as (
    select * from public.sms_audience_rows(item.audience_is_test, item.purpose, item.audience)
  )
  select
    chosen.profile_id,
    chosen.phone,
    case
      when profiles.id is null then coalesce(threads.opted_out, false)
      else coalesce(threads.opted_out, false) or exists (
        select 1 from public.sms_consents consents
        where consents.profile_id = profiles.id and consents.opted_out_at is not null
      )
    end,
    case when profiles.id is null then item.audience_is_test else profiles.is_test end,
    coalesce(prefs.promotional_sms, false),
    case when profiles.id is null then true else coalesce(prefs.sms_enabled, false) end,
    case when profiles.id is null then false else public.account_is_suspended(profiles.id) end,
    case when profiles.id is null then 'manual' when filtered then 'driver' else profiles.role::text end,
    case when filtered then true else (
      profiles.role::text = 'driver'
      and drivers.status::text in ('active', 'approved_new')
      and drivers.driving_stopped_at is null
    ) end,
    coalesce(drivers.is_online, false)
  from chosen
  left join public.profiles on profiles.id = chosen.profile_id
  left join public.drivers on drivers.profile_id = profiles.id
  left join public.notification_preferences prefs on prefs.profile_id = profiles.id
  left join public.sms_threads threads on threads.phone = chosen.phone;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.sms_thread_opted_out(target uuid, target_phone text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.sms_threads threads
    where threads.opted_out
      and (threads.profile_id = target or threads.phone = target_phone)
  );
$function$
;


grant execute on function public.record_sms_resubscribe(text) to service_role;

drop function public.reconcile_sms_opt_outs(jsonb, boolean), public.backfill_sms_opt_outs(),
  public.sms_opted_in_after(text, timestamptz), public.sms_history_keyword(text),
  public.admin_sms_opt_outs(uuid[]), public.my_sms_opted_out(), public.sms_opted_out_profiles(uuid[]),
  public.sms_send_blocked(text), public.skip_opted_out_text(), public.keep_sms_opt_out_on_consent(),
  public.record_twilio_opt_out(text, text), public.apply_sms_opt_out(text, text, timestamptz, text),
  public.sms_opt_out_since(uuid, text), public.sms_phone_owner(text);
drop table public.sms_opt_outs;

notify pgrst, 'reload schema';
