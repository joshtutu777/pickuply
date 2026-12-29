-- Broader SMS opt-outs and local sending hours for promotional texts.
--
-- Opt-out. The app recognizes the request (lib/sms/opt-out.ts) and passes
-- keyword 'stop' to record_inbound_sms, as before. Twilio blocks only its own
-- keywords, so Pickuply now also marks sms_threads.opted_out. That column was
-- already read for numbers without an account, admin replies, and payment
-- reminders, but nothing set it. It also covers an account that turned on
-- promotional texts without an sms_consents row. START clears it through
-- record_sms_resubscribe. Consent records are unchanged.
--
-- Sending hours. Promotional texts go out from 8:00 AM up to 9:00 PM local
-- time, using markets.timezone. Operational texts have no window, as before.
--   Driver or applicant: the home market, plus every other market where the
--     membership is approved, follows_account, or pending while the driver
--     account is still in use. The window must be open in all of them.
--   Customer: the market of the most recent job that has a market.
--   Nobody's market known: the legacy Georgia market (Eastern).
-- A campaign has one send time. Its zones are the zones of the markets chosen
-- for a driver audience plus the zones of every eligible recipient, and the
-- window must be open in all of them. Saving and editing refuse a closed time.
-- At send time claim_due_sms_campaign moves a closed campaign to the next time
-- every zone is open. sms_campaigns.time_zone is left as it was; zones are
-- always worked out again. The 0195 market filters are unchanged.

create function pg_temp.patch(fn regprocedure, find text, replacement text)
returns void language plpgsql as $$
declare
  src text := replace(pg_get_functiondef(fn), chr(13), '');
  needle text := replace(find, chr(13), '');
begin
  if position(needle in src) = 0 then
    raise exception 'patch target not found in %: %', fn, needle;
  end if;
  execute replace(src, needle, replacement);
end;
$$;

-- ---------------------------------------------------------------- opt-out

create function public.sms_thread_opted_out(target uuid, target_phone text default null)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.sms_threads threads
    where threads.opted_out
      and (threads.profile_id = target or threads.phone = target_phone)
  );
$$;

select pg_temp.patch('public.record_inbound_sms(text, text, text, text)',
  '    perform public.record_sms_opt_out(e164);',
  '    perform public.record_sms_opt_out(e164);
    update public.sms_threads set opted_out = true where id = thread;');

-- The plain keywords need no admin follow-up. Longer requests still alert an
-- admin, because they can hold another question or a complaint.
select pg_temp.patch('public.link_inbound_text()',
  '  if words in (''STOP'', ''STOPALL'', ''UNSUBSCRIBE'', ''CANCEL'', ''END'', ''QUIT'', ''START'', ''UNSTOP'', ''YES'') then',
  '  if words in (''STOP'', ''STOPALL'', ''UNSUBSCRIBE'', ''CANCEL'', ''END'', ''QUIT'', ''START'', ''UNSTOP'', ''YES'', ''REVOKE'', ''OPTOUT'', ''OPT OUT'', ''OPT-OUT'') then');

select pg_temp.patch('public.sms_audience_rows(boolean, text, jsonb)',
  '        where consents.profile_id = profiles.id and consents.opted_out_at is not null
      ) as opted_out,',
  '        where consents.profile_id = profiles.id and consents.opted_out_at is not null
      ) or exists (
        select 1 from public.sms_threads threads
        where threads.phone = public.sms_e164(users.phone) and threads.opted_out
      ) as opted_out,');

select pg_temp.patch('public.sms_campaign_recipients(uuid)',
  '      else exists (
        select 1 from public.sms_consents consents
        where consents.profile_id = profiles.id and consents.opted_out_at is not null
      )',
  '      else coalesce(threads.opted_out, false) or exists (
        select 1 from public.sms_consents consents
        where consents.profile_id = profiles.id and consents.opted_out_at is not null
      )');

select pg_temp.patch('public.admin_sms_search(text)',
  '    exists (
      select 1 from public.sms_consents consents
      where consents.profile_id = profiles.id and consents.opted_out_at is not null
    ),',
  '    exists (
      select 1 from public.sms_consents consents
      where consents.profile_id = profiles.id and consents.opted_out_at is not null
    ) or exists (
      select 1 from public.sms_threads threads
      where threads.phone = public.sms_e164(users.phone) and threads.opted_out
    ),');

select pg_temp.patch('public.announcement_sms_state(uuid, text, timestamptz)',
  '  ) into opted_out;',
  '  ) or public.sms_thread_opted_out(target, (select public.sms_e164(users.phone) from auth.users users where users.id = target))
  into opted_out;');

-- An opt-out that arrives while a campaign is sending stops that recipient.
select pg_temp.patch('public.reserve_sms_message(uuid, uuid, text, text, integer)',
  '  insert into public.sms_threads (phone, profile_id)',
  '  if public.sms_thread_opted_out(target_profile, e164) or exists (
    select 1 from public.sms_consents consents
    where consents.profile_id = target_profile and consents.opted_out_at is not null
  ) then
    return null;
  end if;
  insert into public.sms_threads (phone, profile_id)');

-- ---------------------------------------------------------------- time zones

-- Each zone once. Eastern comes first when present, then alphabetical order.
-- The first zone is the clock the admin types a time in.
create function public.sms_zone_list(zones text[])
returns text[] language sql stable security definer set search_path = public as $$
  select coalesce(
    (select array_agg(zone order by zone <> 'America/New_York', zone collate "C")
     from (select distinct zone from unnest(zones) zone where zone is not null) listed),
    array[public.market_timezone(public.legacy_market_id())]
  );
$$;

create function public.sms_recipient_time_zones(target uuid)
returns text[] language plpgsql stable security definer set search_path = public as $$
declare
  zones text[];
begin
  zones := array(
    select m.timezone
    from public.driver_markets dm
    join public.drivers d on d.profile_id = dm.driver_id
    join public.markets m on m.id = dm.market_id
    where dm.driver_id = target
      and (
        dm.is_home
        or (
          dm.status in ('approved', 'follows_account', 'pending')
          and d.driving_stopped_at is null
          and d.status <> 'removed'
        )
      )
  );
  if cardinality(zones) = 0 then
    zones := array[(
      select m.timezone
      from public.jobs j
      join public.markets m on m.id = j.market_id
      where j.customer_id = target
      order by j.created_at desc, j.id desc
      limit 1
    )];
  end if;
  return public.sms_zone_list(zones);
end;
$$;

create function public.sms_audience_time_zones(lane boolean, purpose text, audience jsonb)
returns text[] language plpgsql stable security definer set search_path = public as $$
declare
  zones text[];
begin
  zones := array(
    select zone
    from public.sms_audience_rows(lane, purpose, audience) people
    cross join lateral unnest(public.sms_recipient_time_zones(people.profile_id)) zone
    where people.profile_id is not null
  );
  if coalesce(audience ->> 'kind', '') in ('drivers', 'online_drivers') then
    zones := zones || array(
      select m.timezone from public.markets m where m.id = any (public.sms_audience_markets(audience))
    );
  end if;
  return public.sms_zone_list(zones);
end;
$$;

-- The first moment at or after send_at when every zone is between 8:00 AM and
-- 9:00 PM. Null when the zones share no such moment.
create function public.sms_next_send_time(zones text[], send_at timestamptz)
returns timestamptz language plpgsql stable set search_path = public as $$
declare
  candidate timestamptz := send_at;
  zone text;
  local_time timestamp;
  local_hour integer;
  moved boolean;
begin
  if send_at is null then
    return null;
  end if;
  for attempt in 1..8 loop
    moved := false;
    foreach zone in array zones loop
      local_time := timezone(zone, candidate);
      local_hour := extract(hour from local_time);
      if local_hour < 8 then
        candidate := (date_trunc('day', local_time) + interval '8 hours') at time zone zone;
        moved := true;
      elsif local_hour >= 21 then
        candidate := (date_trunc('day', local_time) + interval '1 day 8 hours') at time zone zone;
        moved := true;
      end if;
    end loop;
    if not moved then
      return candidate;
    end if;
  end loop;
  return null;
end;
$$;

-- Same names as lib/sms/send-window.ts.
create function public.sms_zone_name(zone text)
returns text language sql stable security definer set search_path = public as $$
  select case zone
    when 'America/New_York' then 'Eastern'
    when 'America/Detroit' then 'Eastern'
    when 'America/Chicago' then 'Central'
    when 'America/Denver' then 'Mountain'
    when 'America/Boise' then 'Mountain'
    when 'America/Phoenix' then 'Arizona'
    when 'America/Los_Angeles' then 'Pacific'
    when 'America/Anchorage' then 'Alaska'
    when 'Pacific/Honolulu' then 'Hawaii'
    else public.timezone_label(zone)
  end;
$$;

create function public.sms_check_send_time(zones text[], send_at timestamptz)
returns void language plpgsql stable security definer set search_path = public as $$
declare
  names text[];
begin
  if send_at is null or public.sms_next_send_time(zones, send_at) = send_at then
    return;
  end if;
  names := array(select public.sms_zone_name(zone) from unnest(zones) with ordinality listed(zone, n) order by n);
  if cardinality(names) = 1 then
    raise exception 'Choose a time between 8:00 AM and 9:00 PM %.', names[1];
  end if;
  raise exception 'Choose a time between 8:00 AM and 9:00 PM in every recipient''s time zone (% and %).',
    array_to_string(names[1:cardinality(names) - 1], ', '), names[cardinality(names)];
end;
$$;

create function public.admin_sms_time_zones(purpose text, audience jsonb)
returns text[] language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'only an admin can check text times';
  end if;
  return public.sms_audience_time_zones(public.actor_is_test(), purpose, audience);
end;
$$;

-- ---------------------------------------------------------------- scheduling

select pg_temp.patch('public.admin_save_sms_campaign(text, text, jsonb, timestamptz, boolean)',
  '  eastern_hour integer;',
  '  eastern_hour integer;
  zones text[];');
select pg_temp.patch('public.admin_save_sms_campaign(text, text, jsonb, timestamptz, boolean)',
  '    eastern_hour := extract(hour from timezone(''America/New_York'', scheduled_for));
    if eastern_hour < 8 or eastern_hour >= 21 then
      raise exception ''Choose a time between 8:00 AM and 9:00 PM Eastern.'';
    end if;',
  '    begin
      zones := public.sms_audience_time_zones(lane, purpose, audience);
    exception when raise_exception then
      -- The count below reports the invalid audience, in the same order as before.
      zones := public.sms_zone_list(''{}'');
    end;
    perform public.sms_check_send_time(zones, scheduled_for);');

select pg_temp.patch('public.admin_update_sms_campaign(uuid, text, timestamptz)',
  '  eastern_hour integer;',
  '  eastern_hour integer;
  saved_audience jsonb;');
select pg_temp.patch('public.admin_update_sms_campaign(uuid, text, timestamptz)',
  '  select purpose into saved_purpose',
  '  select purpose, audience into saved_purpose, saved_audience');
select pg_temp.patch('public.admin_update_sms_campaign(uuid, text, timestamptz)',
  '    eastern_hour := extract(hour from timezone(''America/New_York'', scheduled_for));
    if eastern_hour < 8 or eastern_hour >= 21 then
      raise exception ''Choose a time between 8:00 AM and 9:00 PM Eastern.'';
    end if;',
  '    perform public.sms_check_send_time(
      public.sms_audience_time_zones(public.actor_is_test(), saved_purpose, saved_audience),
      scheduled_for
    );');

-- ---------------------------------------------------------------- send time

select pg_temp.patch('public.claim_due_sms_campaign()',
  '  item public.sms_campaigns%rowtype;',
  '  item public.sms_campaigns%rowtype;
  zones text[];
  opens timestamptz;');
select pg_temp.patch('public.claim_due_sms_campaign()',
  '  select * into item
  from public.sms_campaigns
  where status = ''scheduled'' and scheduled_for <= now()
  order by scheduled_for, id
  for update skip locked
  limit 1;
  if item.id is null then
    return null;
  end if;',
  '  loop
    select * into item
    from public.sms_campaigns
    where status = ''scheduled'' and scheduled_for <= now()
    order by scheduled_for, id
    for update skip locked
    limit 1;
    if item.id is null then
      return null;
    end if;
    zones := null;
    exit when item.purpose <> ''promotional'';
    begin
      zones := public.sms_audience_time_zones(item.audience_is_test, item.purpose, item.audience);
    exception when raise_exception then
      -- An unreadable audience has no recipients and must not hold up the queue.
      zones := public.sms_zone_list(''{}'');
    end;
    opens := public.sms_next_send_time(zones, now());
    exit when opens = now();
    -- Zones with no shared hours are checked again tomorrow.
    update public.sms_campaigns
    set scheduled_for = coalesce(opens, now() + interval ''1 day''), updated_at = now()
    where id = item.id;
  end loop;');
select pg_temp.patch('public.claim_due_sms_campaign()',
  '    ''laneTest'', item.audience_is_test
  );',
  '    ''laneTest'', item.audience_is_test
  ) || case when zones is null then ''{}''::jsonb else jsonb_build_object(''timeZones'', to_jsonb(zones)) end;');

-- Announcement texts for one zone keep the 0189 code below.
select pg_temp.patch('public.announcement_sms_state(uuid, text, timestamptz)',
  '  consented boolean;',
  '  consented boolean;
  zones text[];
  opens timestamptz;');
select pg_temp.patch('public.announcement_sms_state(uuid, text, timestamptz)',
  '  local_time := timezone(public.profile_timezone(target), send_at);',
  '  zones := public.sms_recipient_time_zones(target);
  if cardinality(zones) > 1 or zones[1] <> public.profile_timezone(target) then
    opens := public.sms_next_send_time(zones, send_at);
    if opens is null then
      state := ''skipped'';
    elsif opens = send_at then
      state := ''mocked'';
    else
      state := ''deferred'';
      send_after := opens;
    end if;
    return next;
    return;
  end if;
  local_time := timezone(public.profile_timezone(target), send_at);');

-- ---------------------------------------------------------------- grants

revoke all on function
  public.sms_thread_opted_out(uuid, text), public.sms_zone_list(text[]),
  public.sms_recipient_time_zones(uuid), public.sms_audience_time_zones(boolean, text, jsonb),
  public.sms_next_send_time(text[], timestamptz), public.sms_zone_name(text),
  public.sms_check_send_time(text[], timestamptz), public.admin_sms_time_zones(text, jsonb)
from public, anon, authenticated, service_role;
grant execute on function public.admin_sms_time_zones(text, jsonb) to authenticated;

drop function pg_temp.patch(regprocedure, text, text);

notify pgrst, 'reload schema';
