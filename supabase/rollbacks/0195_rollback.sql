-- Removes the market filters added to admin driver SMS campaigns in 0195.
-- Do not apply this file to the hosted project unless the owner asks to roll 0195 back.
-- Run it in one transaction, with the earlier app serving.
--
-- The restored functions ignore market filters and would send a waiting
-- filtered campaign to every approved driver. Those campaigns are canceled
-- here and each cancellation is audited. Sent campaigns keep their stored filters.

do $$
begin
  if exists (
    select 1 from public.sms_campaigns
    where status = 'sending' and (audience ? 'market_ids' or audience ? 'driver_status')
  ) then
    raise exception 'a market-filtered text is sending now; wait for it to finish';
  end if;
end $$;

with canceled as (
  update public.sms_campaigns
  set status = 'canceled', updated_at = now()
  where status = 'scheduled' and (audience ? 'market_ids' or audience ? 'driver_status')
  returning id, audience
)
insert into public.audit_log (actor_id, action, target_type, target_id, data)
select null, 'rollback_sms_market_filters', 'sms_campaign', id, jsonb_build_object('audience', audience)
from canceled;

CREATE OR REPLACE FUNCTION public.sms_audience_rows(lane boolean, purpose text, audience jsonb)
 RETURNS TABLE(profile_id uuid, full_name text, phone text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  kind text := coalesce(audience ->> 'kind', '');
  wanted uuid[];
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
        and people.role = 'driver'
        and people.driver_status in ('active', 'approved_new')
        and people.driving_stopped_at is null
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

CREATE OR REPLACE FUNCTION public.admin_sms_preview(purpose text, audience jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  total integer;
  names jsonb;
begin
  if not public.is_admin() then
    raise exception 'only an admin can preview a text';
  end if;
  select count(*)::integer into total from public.sms_audience_rows(public.actor_is_test(), purpose, audience);
  names := (
    select coalesce(jsonb_agg(listed.full_name order by listed.full_name), '[]'::jsonb)
    from (
      select full_name from public.sms_audience_rows(public.actor_is_test(), purpose, audience)
      order by full_name
      limit 8
    ) listed
  );
  if total > 1000 then
    raise exception 'This audience is over 1,000 people. Narrow it before sending.';
  end if;
  return jsonb_build_object('count', total, 'names', names);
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
  );
  return saved;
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
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  select * into item from public.sms_campaigns where id = target and status = 'sending';
  if item.id is null then
    return;
  end if;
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
    case when profiles.id is null then 'manual' else profiles.role::text end,
    (
      profiles.role::text = 'driver'
      and drivers.status::text in ('active', 'approved_new')
      and drivers.driving_stopped_at is null
    ),
    coalesce(drivers.is_online, false)
  from chosen
  left join public.profiles on profiles.id = chosen.profile_id
  left join public.drivers on drivers.profile_id = profiles.id
  left join public.notification_preferences prefs on prefs.profile_id = profiles.id
  left join public.sms_threads threads on threads.phone = chosen.phone;
end;
$function$;

drop function public.sms_driver_matches(uuid, uuid[], text);
drop function public.sms_audience_driver_status(jsonb);
drop function public.sms_audience_markets(jsonb);
drop function public.sms_audience_filtered(jsonb);

notify pgrst, 'reload schema';
