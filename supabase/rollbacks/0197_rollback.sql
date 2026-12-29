-- Removes the opt-out and local sending-hour changes added in 0197.
-- Do not apply this file to the hosted project unless the owner asks to roll 0197 back.
-- Run it in one transaction, with the earlier app serving.
--
-- Recorded opt-outs stay recorded, including sms_threads.opted_out. START
-- still clears them. Waiting promotional campaigns are left waiting; the
-- earlier dispatcher holds them to 8:00 AM to 9:00 PM Eastern.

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


CREATE OR REPLACE FUNCTION public.link_inbound_text()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  owner uuid;
  open_job uuid;
  words text;
begin
  if new.direction is distinct from 'in' then
    return new;
  end if;
  select profile_id into owner from public.sms_threads where id = new.thread_id;
  if owner is null then
    return new;
  end if;
  select jobs.id into open_job
  from public.jobs
  where jobs.customer_id = owner
    and jobs.status in (
      'requested', 'in_review', 'quoted', 'open', 'assigned',
      'en_route', 'arrived', 'item_check', 'in_transit', 'delivered'
    )
  order by jobs.created_at desc
  limit 1;
  if open_job is not null then
    update public.sms_threads set job_id = open_job where id = new.thread_id;
  end if;
  words := upper(btrim(new.body));
  if words in ('STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'START', 'UNSTOP', 'YES') then
    return new;
  end if;
  perform public.notify_admins(
    open_job,
    'sms_help',
    'Customer replied by text',
    'A customer replied to a Pickuply text and may need help.',
    '/admin/sms/' || new.thread_id::text,
    'sms-help:' || new.id::text
  );
  return new;
end;
$function$;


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
$function$;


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
      else exists (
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
$function$;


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
$function$;


CREATE OR REPLACE FUNCTION public.announcement_sms_state(target uuid, purpose text, send_at timestamp with time zone)
 RETURNS TABLE(state text, send_after timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  sms_on boolean;
  local_time timestamp;
  hour integer;
  opted_out boolean;
  consented boolean;
begin
  select sms_enabled into sms_on from public.platform_settings where id = 1;
  if coalesce(sms_on, false) = false then
    state := 'skipped';
    return next;
    return;
  end if;
  select exists (
    select 1 from public.sms_consents
    where profile_id = target and opted_out_at is not null
  ) into opted_out;
  select coalesce(promotional_sms, false) into consented
  from public.notification_preferences where profile_id = target;
  if opted_out or (purpose = 'promotional' and not coalesce(consented, false)) then
    state := 'skipped';
    return next;
    return;
  end if;
  if purpose is distinct from 'promotional' then
    state := 'mocked';
    return next;
    return;
  end if;
  local_time := timezone(public.profile_timezone(target), send_at);
  hour := extract(hour from local_time);
  if hour >= 8 and hour < 21 then
    state := 'mocked';
    return next;
    return;
  end if;
  state := 'deferred';
  if hour < 8 then
    send_after := (date_trunc('day', local_time) + interval '8 hours') at time zone public.profile_timezone(target);
  else
    send_after := (date_trunc('day', local_time) + interval '1 day 8 hours') at time zone public.profile_timezone(target);
  end if;
  return next;
end;
$function$;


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
$function$;


CREATE OR REPLACE FUNCTION public.admin_save_sms_campaign(purpose text, body text, audience jsonb, scheduled_for timestamp with time zone, confirmed boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  actor uuid := auth.uid();
  lane boolean := public.actor_is_test();
  kind text := coalesce(audience ->> 'kind', '');
  total integer;
  hour_bucket integer;
  day_bucket integer;
  recent_same integer;
  day_recipients integer;
  eastern_hour integer;
  saved uuid;
begin
  if actor is null or not public.is_admin() then
    raise exception 'only an admin can save a text';
  end if;
  if purpose not in ('promotional', 'operational') then
    raise exception 'choose promotional or operational';
  end if;
  if body is null or left(btrim(body), 9) <> 'Pickuply:' or char_length(btrim(body)) > 640 then
    raise exception 'Start the text with Pickuply: and keep it short.';
  end if;
  if purpose = 'promotional' and position('reply stop' in lower(body)) = 0 then
    raise exception 'A promotional text must include Reply STOP to opt out.';
  end if;
  if purpose = 'operational' and lower(body) ~ '(discount|coupon|promo code|percent off|% off|limited[- ]time offer|marketing)' then
    raise exception 'That reads as a promotion. Choose promotional so promotional consent is required.';
  end if;
  if not exists (select 1 from public.platform_settings where id = 1 and sms_enabled) then
    raise exception 'Texting is turned off.';
  end if;
  if purpose = 'promotional' then
    eastern_hour := extract(hour from timezone('America/New_York', scheduled_for));
    if eastern_hour < 8 or eastern_hour >= 21 then
      raise exception 'Choose a time between 8:00 AM and 9:00 PM Eastern.';
    end if;
  end if;
  if scheduled_for > now() + interval '30 days' then
    raise exception 'Schedule no more than 30 days ahead.';
  end if;
  select count(*)::integer into total from public.sms_audience_rows(lane, purpose, audience);
  if total = 0 then
    raise exception 'Nobody eligible would receive this text.';
  end if;
  if total > 1000 then
    raise exception 'This audience is over 1,000 people. Narrow it before sending.';
  end if;
  if total > 1 and not coalesce(confirmed, false) then
    raise exception 'confirm send';
  end if;
  if public.sms_audience_filtered(audience) then
    if not coalesce(confirmed, false) then
      raise exception 'confirm send';
    end if;
    -- One stored form, so the same choice in another order is a duplicate.
    audience := jsonb_build_object(
      'kind', kind,
      'market_ids', to_jsonb(public.sms_audience_markets(audience)),
      'driver_status', public.sms_audience_driver_status(audience)
    );
  end if;
  select count(*) into recent_same
  from public.sms_campaigns
  where created_by = actor
    and sms_campaigns.body = admin_save_sms_campaign.body
    and sms_campaigns.audience = admin_save_sms_campaign.audience
    and status in ('scheduled', 'sending', 'sent')
    and created_at > now() - interval '2 minutes';
  if recent_same > 0 then
    raise exception 'That same text was just saved. Wait before sending it again.';
  end if;
  if kind in ('customers', 'drivers', 'online_drivers') or (kind = 'selected' and total > 1) then
    select count(*) into hour_bucket
    from public.sms_campaigns
    where created_by = actor
      and created_at > now() - interval '1 hour'
      and status <> 'canceled'
      and sms_campaigns.audience ->> 'kind' in ('customers', 'drivers', 'online_drivers', 'selected');
    select count(*) into day_bucket
    from public.sms_campaigns
    where created_by = actor
      and created_at > now() - interval '1 day'
      and status <> 'canceled'
      and sms_campaigns.audience ->> 'kind' in ('customers', 'drivers', 'online_drivers', 'selected');
    if hour_bucket >= 5 then
      raise exception 'That admin already sent 5 bulk texts this hour.';
    end if;
    if day_bucket >= 10 then
      raise exception 'That admin already sent 10 bulk texts today.';
    end if;
  else
    select count(*) into hour_bucket
    from public.sms_campaigns
    where created_by = actor
      and created_at > now() - interval '1 hour'
      and status <> 'canceled';
    if hour_bucket >= 20 then
      raise exception 'That admin already sent 20 texts this hour.';
    end if;
  end if;
  select coalesce(sum(estimated_count), 0) into day_recipients
  from public.sms_campaigns
  where created_at > now() - interval '1 day'
    and status in ('scheduled', 'sending', 'sent');
  if day_recipients + total > 500 then
    raise exception 'Pickuply already reached the daily text limit.';
  end if;

  insert into public.sms_campaigns (
    created_by, purpose, body, audience, audience_is_test, status, scheduled_for, estimated_count, confirmed
  ) values (
    actor, purpose, btrim(body), audience, lane, 'scheduled', scheduled_for, total, coalesce(confirmed, false)
  )
  returning id into saved;

  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (
    actor,
    'admin_sms_campaign',
    'sms_campaign',
    saved,
    jsonb_build_object('purpose', purpose, 'kind', kind, 'count', total)
      || case when public.sms_audience_filtered(audience)
        then jsonb_build_object('market_ids', audience -> 'market_ids', 'driver_status', audience -> 'driver_status')
        else '{}'::jsonb end
  );
  return saved;
end;
$function$;


CREATE OR REPLACE FUNCTION public.admin_update_sms_campaign(target uuid, body text, scheduled_for timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  eastern_hour integer;
  saved_purpose text;
begin
  if not public.is_admin() then
    raise exception 'only an admin can edit a text';
  end if;
  if body is null or left(btrim(body), 9) <> 'Pickuply:' then
    raise exception 'Start the text with Pickuply: and keep it short.';
  end if;
  select purpose into saved_purpose
  from public.sms_campaigns
  where id = target
    and status = 'scheduled'
    and audience_is_test = public.actor_is_test();
  if saved_purpose is null then
    raise exception 'That text is no longer waiting.';
  end if;
  if saved_purpose = 'promotional' then
    eastern_hour := extract(hour from timezone('America/New_York', scheduled_for));
    if eastern_hour < 8 or eastern_hour >= 21 then
      raise exception 'Choose a time between 8:00 AM and 9:00 PM Eastern.';
    end if;
  end if;
  update public.sms_campaigns
  set body = btrim(admin_update_sms_campaign.body),
      scheduled_for = admin_update_sms_campaign.scheduled_for,
      updated_at = now()
  where id = target
    and status = 'scheduled'
    and audience_is_test = public.actor_is_test();
  if not found then
    raise exception 'That text is no longer waiting.';
  end if;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'admin_sms_edit', 'sms_campaign', target, jsonb_build_object('scheduled', true));
end;
$function$;


CREATE OR REPLACE FUNCTION public.claim_due_sms_campaign()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  item public.sms_campaigns%rowtype;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  select * into item
  from public.sms_campaigns
  where status = 'scheduled' and scheduled_for <= now()
  order by scheduled_for, id
  for update skip locked
  limit 1;
  if item.id is null then
    return null;
  end if;
  update public.sms_campaigns
  set status = 'sending', updated_at = now()
  where id = item.id;
  return jsonb_build_object(
    'id', item.id,
    'purpose', item.purpose,
    'body', item.body,
    'audience', item.audience,
    'laneTest', item.audience_is_test
  );
end;
$function$;

drop function public.admin_sms_time_zones(text, jsonb);
drop function public.sms_check_send_time(text[], timestamptz);
drop function public.sms_zone_name(text);
drop function public.sms_next_send_time(text[], timestamptz);
drop function public.sms_audience_time_zones(boolean, text, jsonb);
drop function public.sms_recipient_time_zones(uuid);
drop function public.sms_zone_list(text[]);
drop function public.sms_thread_opted_out(uuid, text);

notify pgrst, 'reload schema';
