-- Removes migrations 0185-0189 and restores the 0184 functions.
-- The preferred rollback is to redeploy the previous app and leave this schema in place.
-- Do not apply this file to the hosted project unless the owner asks for it.
-- Apply it in one transaction. It refuses once any record exists outside Georgia.

do $$
begin
  if to_regclass('public.markets') is null then raise exception 'the market schema is not installed'; end if;
  lock table public.jobs, public.drivers, public.markets in access exclusive mode;
  if exists (select 1 from public.jobs where market_id <> public.legacy_market_id())
    or exists (select 1 from public.drivers where home_market_id <> public.legacy_market_id())
    or exists (select 1 from public.driver_markets where market_id <> public.legacy_market_id())
    or exists (select 1 from public.driver_market_credentials)
    or exists (select 1 from public.market_compliance_clearances) then
    raise exception 'market records exist outside the initial release; keep the schema';
  end if;
end;
$$;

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
      or driver_row.status not in ('active', 'approved_new') then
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
  local_time := timezone('America/New_York', send_at);
  hour := extract(hour from local_time);
  if hour >= 8 and hour < 21 then
    state := 'mocked';
    return next;
    return;
  end if;
  state := 'deferred';
  if hour < 8 then
    send_after := (date_trunc('day', local_time) + interval '8 hours') at time zone 'America/New_York';
  else
    send_after := (date_trunc('day', local_time) + interval '1 day 8 hours') at time zone 'America/New_York';
  end if;
  return next;
end;
$function$;

CREATE OR REPLACE FUNCTION public.apply_driver_coverage(target uuid, cities text[], zips text[], radius integer, radius_from_zip text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  clean_cities text[] := '{}';
  clean_zips text[] := '{}';
  city_name text;
  zip_code text;
  canonical text;
  origin text := nullif(btrim(coalesce(radius_from_zip, '')), '');
begin
  if radius is not null and radius not in (10, 25, 50, 100) then
    raise exception 'choose a radius of 10, 25, 50, or 100 miles';
  end if;
  foreach city_name in array coalesce(cities, '{}') loop
    city_name := btrim(city_name);
    if city_name = '' then
      continue;
    end if;
    select centroids.city into canonical
    from public.ga_zip_centroids centroids
    where centroids.city ilike city_name
    limit 1;
    if canonical is null then
      raise exception 'choose a Georgia city';
    end if;
    if not canonical = any (clean_cities) then
      clean_cities := array_append(clean_cities, canonical);
    end if;
  end loop;
  foreach zip_code in array coalesce(zips, '{}') loop
    zip_code := btrim(zip_code);
    if zip_code = '' then
      continue;
    end if;
    if zip_code !~ '^[0-9]{5}$' or not exists (
      select 1 from public.ga_zip_centroids centroids where centroids.zip = zip_code
    ) then
      raise exception 'Enter a Georgia ZIP code.';
    end if;
    if not zip_code = any (clean_zips) then
      clean_zips := array_append(clean_zips, zip_code);
    end if;
  end loop;
  if origin is not null and (
    origin !~ '^[0-9]{5}$'
    or not exists (select 1 from public.ga_zip_centroids where ga_zip_centroids.zip = origin)
  ) then
    raise exception 'Enter a Georgia ZIP code.';
  end if;
  if origin is not null and radius is null then
    raise exception 'choose a radius of 10, 25, 50, or 100 miles';
  end if;
  if cardinality(clean_cities) = 0 and cardinality(clean_zips) = 0 and radius is null then
    raise exception 'choose at least one area you cover';
  end if;
  insert into public.driver_feed_filters (profile_id, cities, zips, radius_miles, radius_zip)
  values (target, clean_cities, clean_zips, radius, origin)
  on conflict (profile_id) do update
  set cities = excluded.cities,
      zips = excluded.zips,
      radius_miles = excluded.radius_miles,
      radius_zip = excluded.radius_zip;
end;
$function$;

CREATE OR REPLACE FUNCTION public.apply_pickup_schedule(target_job uuid, payload jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  uid uuid := auth.uid();
  job_row public.jobs%rowtype;
  availability text;
  windows jsonb;
  entry jsonb;
  spot integer := 0;
  day text;
  start_clock text;
  end_clock text;
  start_at timestamptz;
  end_at timestamptz;
  previous_end timestamptz;
  first_start timestamptz;
  extra text;
  saved_count integer;
  matched boolean;
begin
  if payload is null or not (payload ? 'pickup_availability') then
    return;
  end if;
  if uid is null then
    raise exception 'sign in required';
  end if;
  availability := payload->>'pickup_availability';
  if availability not in ('anytime', 'asap', 'windows') then
    raise exception 'Choose when the item is available for pickup.';
  end if;
  windows := payload->'pickup_windows';
  if windows is null or jsonb_typeof(windows) = 'null' then
    windows := '[]'::jsonb;
  end if;
  if jsonb_typeof(windows) is distinct from 'array' then
    raise exception 'Add between 1 and 3 pickup windows.';
  end if;
  if availability in ('anytime', 'asap') and jsonb_array_length(windows) > 0 then
    raise exception 'This choice does not use pickup windows.';
  end if;
  if availability = 'windows' and jsonb_array_length(windows) not between 1 and 3 then
    raise exception 'Add between 1 and 3 pickup windows.';
  end if;

  select * into job_row from public.jobs where id = target_job for update;
  if not found or job_row.customer_id is distinct from uid then
    raise exception 'only the customer can set pickup times';
  end if;
  if job_row.status is distinct from 'open'
    or job_row.assigned_driver_id is not null
    or job_row.accepted_offer_id is not null
    or job_row.scheduled_pickup_start is not null then
    raise exception 'pickup times can no longer be changed';
  end if;

  if job_row.pickup_availability is not null then
    select count(*)::integer into saved_count
    from public.job_pickup_windows
    where job_id = target_job;
    matched := job_row.pickup_availability = availability
      and saved_count = case when availability = 'windows' then jsonb_array_length(windows) else 0 end;
    if matched and availability = 'windows' then
      spot := 0;
      for entry in select value from jsonb_array_elements(windows)
      loop
        spot := spot + 1;
        if not exists (
          select 1 from public.job_pickup_windows
          where job_id = target_job
            and position = spot
            and starts_at = public.pickup_instant(entry->>'date', entry->>'start')
            and ends_at = public.pickup_instant(entry->>'date', entry->>'end')
        ) then
          matched := false;
        end if;
      end loop;
    end if;
    if matched then
      return;
    end if;
    raise exception 'this request was already saved with different details';
  end if;

  perform set_config('pickuply.schedule_write', 'yes', true);
  if availability = 'windows' then
    previous_end := null;
    first_start := null;
    spot := 0;
    for entry in select value from jsonb_array_elements(windows)
    loop
      spot := spot + 1;
      select k into extra
      from jsonb_object_keys(entry) as k
      where k not in ('date', 'start', 'end')
      limit 1;
      if extra is not null then
        raise exception 'Enter a pickup date, start time, and end time.';
      end if;
      day := entry->>'date';
      start_clock := entry->>'start';
      end_clock := entry->>'end';
      if not public.booking_date_allowed(day) then
        raise exception 'Choose a date within the next 6 days.';
      end if;
      start_at := public.pickup_instant(day, start_clock);
      end_at := public.pickup_instant(day, end_clock);
      if end_at <= start_at then
        raise exception 'The end time has to be later than the start time.';
      end if;
      if end_at <= now() then
        raise exception 'A pickup window cannot be entirely in the past.';
      end if;
      if end_at < now() + interval '60 minutes' then
        raise exception 'The pickup window has to end at least 60 minutes from now.';
      end if;
      if previous_end is not null and start_at < previous_end and previous_end > start_at then
        if exists (
          select 1
          from public.job_pickup_windows existing
          where existing.job_id = target_job
            and existing.starts_at < end_at
            and start_at < existing.ends_at
        ) then
          raise exception 'Pickup windows cannot overlap.';
        end if;
      end if;
      if exists (
        select 1
        from public.job_pickup_windows existing
        where existing.job_id = target_job
          and existing.starts_at < end_at
          and start_at < existing.ends_at
      ) then
        raise exception 'Pickup windows cannot overlap.';
      end if;
      insert into public.job_pickup_windows (job_id, starts_at, ends_at, position)
      values (target_job, start_at, end_at, spot);
      previous_end := end_at;
      if first_start is null then
        first_start := start_at;
      end if;
    end loop;
    update public.jobs
    set pickup_availability = 'windows',
        pickup_timezone = 'America/New_York',
        preferred_date = to_char(first_start at time zone 'America/New_York', 'YYYY-MM-DD'),
        time_window = public.coarse_time_window(first_start)
    where id = target_job;
  else
    update public.jobs
    set pickup_availability = availability,
        pickup_timezone = 'America/New_York',
        preferred_date = 'asap',
        time_window = null
    where id = target_job;
  end if;
  perform set_config('pickuply.schedule_write', '', true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.assert_saved_schedule(offer_row job_offers, job_row jobs)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  window_row public.job_pickup_windows%rowtype;
  accept_lead integer := public.pickup_accept_lead_minutes();
begin
  if job_row.pickup_availability is null then
    return;
  end if;

  if job_row.pickup_availability in ('anytime', 'asap')
    and offer_row.proposed_pickup_start is null
    and offer_row.proposed_pickup_end is null
    and offer_row.pickup_window_id is null then
    return;
  end if;

  if job_row.scheduled_pickup_start is not null
    and offer_row.proposed_pickup_start is null
    and job_row.scheduled_pickup_start <= now() then
    raise exception 'Your pickup time has passed. Update your pickup time before choosing a driver.';
  end if;

  if job_row.pickup_availability in ('anytime', 'asap') then
    if offer_row.proposed_pickup_start is null
      or offer_row.proposed_pickup_end is not null
      or offer_row.pickup_window_id is not null
      or offer_row.proposed_pickup_start <= now()
      or not public.booking_instant_allowed(offer_row.proposed_pickup_start) then
      raise exception 'That pickup time has passed. Update your pickup time before choosing a driver.';
    end if;
    return;
  end if;

  if offer_row.pickup_window_id is null and offer_row.proposed_pickup_start is null then
    if not exists (
      select 1
      from public.job_pickup_windows
      where job_id = job_row.id
        and ends_at >= now() + make_interval(mins => accept_lead)
    ) then
      raise exception 'Your pickup windows have passed. Update your pickup time before choosing a driver.';
    end if;
    return;
  end if;

  select * into window_row
  from public.job_pickup_windows
  where id = offer_row.pickup_window_id and job_id = job_row.id;
  if not found then
    raise exception 'Your pickup windows have passed. Update your pickup time before choosing a driver.';
  end if;
  if offer_row.proposed_pickup_start is not null then
    if offer_row.proposed_pickup_start < window_row.starts_at
      or offer_row.proposed_pickup_start > window_row.ends_at
      or offer_row.proposed_pickup_start <= now() then
      raise exception 'That pickup time has passed. Update your pickup time before choosing a driver.';
    end if;
  elsif offer_row.proposed_pickup_start is distinct from window_row.starts_at
    or offer_row.proposed_pickup_end is distinct from window_row.ends_at then
    raise exception 'Your pickup windows have passed. Update your pickup time before choosing a driver.';
  end if;
  if window_row.ends_at < now() + make_interval(mins => accept_lead) then
    raise exception 'Your pickup windows have passed. Update your pickup time before choosing a driver.';
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.attach_job_attribution(target_job uuid, browser_session uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  visit public.lead_visits;
begin
  if auth.uid() is null or target_job is null or browser_session is null then
    raise exception 'lead event rejected';
  end if;
  if not exists (
    select 1 from public.jobs
    where jobs.id = target_job and jobs.customer_id = auth.uid()
  ) then
    raise exception 'lead event rejected';
  end if;
  if exists (select 1 from public.job_attribution where job_id = target_job) then
    return;
  end if;
  select * into visit from public.lead_visits where session_id = browser_session;
  if not found or visit.consent is distinct from 'granted' then
    return;
  end if;
  insert into public.job_attribution (
    job_id,
    first_utm_source, last_utm_source,
    first_utm_medium, last_utm_medium,
    first_utm_campaign, last_utm_campaign,
    first_utm_content, last_utm_content,
    first_utm_term, last_utm_term,
    first_referrer_host, last_referrer_host,
    first_landing_path, last_landing_path,
    first_meta_campaign_id, last_meta_campaign_id,
    first_meta_adset_id, last_meta_adset_id,
    first_meta_ad_id, last_meta_ad_id,
    first_seen_at, last_seen_at
  ) values (
    target_job,
    visit.first_utm_source, coalesce(visit.utm_source, visit.first_utm_source),
    visit.first_utm_medium, coalesce(visit.utm_medium, visit.first_utm_medium),
    visit.first_utm_campaign, coalesce(visit.utm_campaign, visit.first_utm_campaign),
    visit.first_utm_content, coalesce(visit.utm_content, visit.first_utm_content),
    visit.first_utm_term, coalesce(visit.utm_term, visit.first_utm_term),
    visit.first_referrer_host, coalesce(visit.referrer_host, visit.first_referrer_host),
    visit.first_landing_path, coalesce(visit.landing_path, visit.first_landing_path),
    visit.first_meta_campaign_id, coalesce(visit.meta_campaign_id, visit.first_meta_campaign_id),
    visit.first_meta_adset_id, coalesce(visit.meta_adset_id, visit.first_meta_adset_id),
    visit.first_meta_ad_id, coalesce(visit.meta_ad_id, visit.first_meta_ad_id),
    visit.started_at, visit.last_seen_at
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.begin_higher_price_replacement(target_job uuid, new_driver uuid, bid_cents integer, reason text, next_date text, make_asap boolean, instructions text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  job_row public.jobs%rowtype;
  payment_row public.job_payments%rowtype;
  driver_row public.drivers%rowtype;
  profile_row public.profiles%rowtype;
  breakdown jsonb;
  next_total integer;
  request_id uuid;
  clean_reason text := left(btrim(coalesce(reason, '')), 500);
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  if char_length(clean_reason) < 3 then
    raise exception 'a reason is required';
  end if;
  select * into job_row from public.jobs where id = target_job for update;
  if not found or job_row.status is distinct from 'assigned' or job_row.assigned_driver_id is null then
    raise exception 'only an assigned booking can be replaced';
  end if;
  if job_row.payment_status is distinct from 'authorized' or job_row.captured_cents is not null then
    raise exception 'the card authorization is not available';
  end if;
  select * into payment_row from public.job_payments where job_id = target_job;
  if payment_row.payment_intent_id is null
    or (payment_row.capture_before is not null and payment_row.capture_before <= now()) then
    raise exception 'the card authorization expired';
  end if;
  profile_row := null;
  driver_row := null;
  select * into profile_row from public.profiles where id = new_driver;
  select * into driver_row from public.drivers where profile_id = new_driver;
  if profile_row.id is null or driver_row.profile_id is null
    or profile_row.blocked or public.account_is_suspended(new_driver)
    or driver_row.status not in ('active', 'approved_new')
    or driver_row.driving_stopped_at is not null
    or new_driver = job_row.customer_id
    or new_driver = job_row.assigned_driver_id then
    raise exception 'that driver is not available';
  end if;
  breakdown := public.price_breakdown('forward', bid_cents);
  next_total := (breakdown->>'customer_total_cents')::integer;
  if next_total <= job_row.price_cents then
    raise exception 'this price does not need a new card authorization';
  end if;
  if exists (
    select 1 from public.higher_price_replacements
    where job_id = target_job and status in ('awaiting_authorization', 'attached', 'increasing')
  ) then
    raise exception 'a replacement authorization is already open';
  end if;

  insert into public.higher_price_replacements (
    job_id, original_driver_id, replacement_driver_id, bid_cents, price_cents,
    driver_pay_cents, platform_fee_cents, service_fee_cents, commission_bps,
    reason, next_date, make_asap, instructions, previous_payment_intent_id, created_by
  )
  values (
    target_job, job_row.assigned_driver_id, new_driver, bid_cents, next_total,
    (breakdown->>'driver_earnings_cents')::integer,
    (breakdown->>'platform_fee_cents')::integer,
    (breakdown->>'service_fee_cents')::integer,
    (breakdown->>'commission_bps')::integer,
    clean_reason, nullif(btrim(coalesce(next_date, '')), ''), coalesce(make_asap, false),
    nullif(btrim(coalesce(instructions, '')), ''), payment_row.payment_intent_id, auth.uid()
  )
  returning id into request_id;

  update public.jobs set needs_reassignment = true where id = target_job;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'begin_higher_price_replacement', 'job', target_job, jsonb_build_object('request_id', request_id, 'price_cents', next_total));
  return request_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.coverage_matches(driver uuid, pickup_area text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  filt public.driver_feed_filters%rowtype;
  pickup_zip text := public.area_zip(pickup_area);
  pickup_city text;
  miles numeric;
begin
  select * into filt from public.driver_feed_filters where profile_id = driver;
  if not found then
    return false;
  end if;
  select city into pickup_city from public.ga_zip_centroids where zip = pickup_zip;
  if exists (
    select 1 from unnest(filt.cities) as city
    where btrim(city) <> ''
      and (
        pickup_area ilike '%' || btrim(city) || '%'
        or coalesce(pickup_city, '') ilike btrim(city)
      )
  ) then
    return true;
  end if;
  if pickup_zip is not null and pickup_zip = any (filt.zips) then
    return true;
  end if;
  if filt.radius_miles is not null then
    miles := public.coverage_radius_miles(driver, pickup_area);
    if miles is not null and miles <= filt.radius_miles then
      return true;
    end if;
  end if;
  return false;
end;
$function$;

CREATE OR REPLACE FUNCTION public.coverage_radius_miles(driver uuid, pickup_area text)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select round(public.private_miles_between(
    coalesce(origin.lat, home.lat, zone_row.center_lat),
    coalesce(origin.lng, home.lng, zone_row.center_lng),
    pickup.lat,
    pickup.lng
  ), 0)
  from public.drivers d
  left join public.driver_feed_filters filt on filt.profile_id = d.profile_id
  left join public.zones zone_row on zone_row.id = d.zone_id
  left join public.ga_zip_centroids home on home.zip = d.home_zip
  left join public.ga_zip_centroids origin on origin.zip = filt.radius_zip
  left join public.ga_zip_centroids pickup on pickup.zip = public.area_zip(pickup_area)
  where d.profile_id = driver;
$function$;

CREATE OR REPLACE FUNCTION public.customer_update_open_request(target_job uuid, next_date text, next_window text, next_description text, next_access_notes text, next_pickup_address text, next_dropoff_address text, photos_changed boolean)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  uid uuid := auth.uid();
  job_row public.jobs%rowtype;
  private_row public.job_private%rowtype;
  date_value text := btrim(coalesce(next_date, ''));
  window_value text := nullif(btrim(coalesce(next_window, '')), '');
  description_value text := btrim(coalesce(next_description, ''));
  notes_value text := nullif(btrim(coalesce(next_access_notes, '')), '');
  pickup_value text := btrim(coalesce(next_pickup_address, ''));
  dropoff_value text := nullif(btrim(coalesce(next_dropoff_address, '')), '');
  pickup_zip text;
  dropoff_zip text;
  pickup_centroid public.ga_zip_centroids%rowtype;
  dropoff_centroid public.ga_zip_centroids%rowtype;
  zone uuid;
  photo_count integer;
  material boolean;
  schedule_changed boolean;
  notes_changed boolean;
  kind text;
  old_label text;
  new_label text;
  notice text;
  payload text;
  driver uuid;
begin
  if uid is null then
    raise exception 'sign in required';
  end if;
  if public.account_is_suspended(uid) then
    raise exception 'Your Pickuply account is restricted. You cannot change requests while this restriction is active.';
  end if;

  select * into job_row from public.jobs where id = target_job for update;
  if not found or job_row.customer_id is distinct from uid then
    raise exception 'only the customer can edit this request';
  end if;
  if job_row.status is distinct from 'open'
    or job_row.assigned_driver_id is not null
    or job_row.accepted_offer_id is not null
    or coalesce(job_row.payment_status, 'none') not in ('none')
    or exists (select 1 from public.job_payments where job_id = target_job) then
    raise exception 'This request can no longer be edited.';
  end if;

  select * into private_row from public.job_private where job_id = target_job for update;
  if not found then
    raise exception 'This request can no longer be edited.';
  end if;

  if date_value = '' then
    raise exception 'Choose ASAP, today, or a date.';
  end if;
  if not public.booking_date_allowed(date_value) then
    raise exception 'Choose a date within the next 6 days.';
  end if;
  if date_value = 'asap' then
    if window_value is not null then
      raise exception 'An ASAP request has no time window.';
    end if;
  elsif window_value is null or window_value not in ('morning', 'afternoon', 'evening') then
    raise exception 'Choose a time window.';
  end if;

  select count(*) into photo_count
  from public.job_photos
  where job_id = target_job and stage = 'request';
  if char_length(description_value) > 4000 then
    raise exception 'The description is too long.';
  end if;
  if description_value = '' and photo_count = 0 and not coalesce(photos_changed, false) then
    raise exception 'Add a photo or a short description.';
  end if;
  if notes_value is not null and char_length(notes_value) > 2000 then
    raise exception 'Pickup instructions are too long.';
  end if;
  if char_length(pickup_value) < 5 or char_length(pickup_value) > 200 then
    raise exception 'Enter the pickup address with a 5-digit ZIP code.';
  end if;
  pickup_zip := (regexp_match(pickup_value, '([0-9]{5})\s*$'))[1];
  select * into pickup_centroid from public.ga_zip_centroids where zip = pickup_zip;
  if pickup_centroid.zip is null then
    raise exception 'Pickuply currently serves Georgia ZIP codes only.';
  end if;
  if job_row.service <> 'junk' and dropoff_value is null then
    raise exception 'Enter the drop-off address with a 5-digit ZIP code.';
  end if;
  if dropoff_value is not null then
    if char_length(dropoff_value) > 200 then
      raise exception 'Enter the drop-off address with a 5-digit ZIP code.';
    end if;
    dropoff_zip := (regexp_match(dropoff_value, '([0-9]{5})\s*$'))[1];
    select * into dropoff_centroid from public.ga_zip_centroids where zip = dropoff_zip;
    if dropoff_centroid.zip is null then
      raise exception 'Pickuply currently serves Georgia ZIP codes only.';
    end if;
  end if;

  material := coalesce(photos_changed, false)
    or description_value is distinct from btrim(job_row.description)
    or pickup_value is distinct from btrim(private_row.pickup_address)
    or dropoff_value is distinct from nullif(btrim(coalesce(private_row.dropoff_address, '')), '');
  schedule_changed := date_value is distinct from job_row.preferred_date
    or window_value is distinct from job_row.time_window::text;
  notes_changed := notes_value is distinct from nullif(btrim(coalesce(private_row.access_notes, '')), '');
  if material then
    kind := 'material';
  elsif schedule_changed or notes_changed then
    kind := 'schedule';
  else
    return 'unchanged';
  end if;

  zone := job_row.zone_id;
  if pickup_value is distinct from btrim(private_row.pickup_address) then
    select zones.id into zone
    from public.zones
    where zones.active
    order by public.private_miles_between(
      pickup_centroid.lat, pickup_centroid.lng, zones.center_lat, zones.center_lng
    )
    limit 1;
    if zone is null then
      raise exception 'choose a service area';
    end if;
  end if;

  perform set_config('pickuply.schedule_write', 'yes', true);
  delete from public.job_pickup_windows where job_id = target_job;
  update public.jobs
  set
    preferred_date = date_value,
    time_window = window_value::public.time_window,
    description = description_value,
    pickup_availability = case when date_value = 'asap' then 'asap' else null end,
    scheduled_pickup_start = null,
    pickup_area = case
      when pickup_value is distinct from btrim(private_row.pickup_address) then pickup_centroid.city
      else pickup_area
    end,
    dropoff_area = case
      when dropoff_value is not distinct from nullif(btrim(coalesce(private_row.dropoff_address, '')), '') then dropoff_area
      when dropoff_value is null then null
      else dropoff_centroid.city
    end,
    zone_id = case
      when pickup_value is distinct from btrim(private_row.pickup_address) then zone
      else zone_id
    end,
    distance_miles = case
      when pickup_value is distinct from btrim(private_row.pickup_address)
        or dropoff_value is distinct from nullif(btrim(coalesce(private_row.dropoff_address, '')), '')
      then null
      else distance_miles
    end,
    distance_source = case
      when pickup_value is distinct from btrim(private_row.pickup_address)
        or dropoff_value is distinct from nullif(btrim(coalesce(private_row.dropoff_address, '')), '')
      then null
      else distance_source
    end
  where id = target_job;

  update public.job_private
  set
    pickup_address = pickup_value,
    dropoff_address = dropoff_value,
    access_notes = notes_value,
    pickup_lat = case when pickup_value is distinct from btrim(private_row.pickup_address) then null else pickup_lat end,
    pickup_lng = case when pickup_value is distinct from btrim(private_row.pickup_address) then null else pickup_lng end,
    pickup_verified = case when pickup_value is distinct from btrim(private_row.pickup_address) then false else pickup_verified end,
    dropoff_lat = case when dropoff_value is distinct from nullif(btrim(coalesce(private_row.dropoff_address, '')), '') then null else dropoff_lat end,
    dropoff_lng = case when dropoff_value is distinct from nullif(btrim(coalesce(private_row.dropoff_address, '')), '') then null else dropoff_lng end,
    dropoff_verified = case when dropoff_value is distinct from nullif(btrim(coalesce(private_row.dropoff_address, '')), '') then false else dropoff_verified end
  where job_id = target_job;

  update public.job_offers
  set
    needs_reconfirmation = case when material then true else needs_reconfirmation end,
    proposed_pickup_start = null,
    proposed_pickup_end = null,
    pickup_window_id = null
  where job_id = target_job and status = 'active';
  perform set_config('pickuply.schedule_write', '', true);

  old_label := public.schedule_label(job_row.preferred_date, job_row.time_window::text);
  new_label := public.schedule_label(date_value, window_value);
  if kind = 'material' then
    notice := 'This request changed. Confirm your offer before the customer can choose it. Pickup was '
      || old_label || '. It is now ' || new_label || '.';
  elsif old_label = new_label then
    notice := 'Pickup instructions were updated. The pickup is still ' || new_label || '.';
  else
    notice := 'Pickup was ' || old_label || '. It is now ' || new_label || '.';
  end if;

  payload := coalesce(job_row.preferred_date, '') || '|' || coalesce(job_row.time_window::text, '') || '|'
    || date_value || '|' || coalesce(window_value, '') || '|' || kind || '|'
    || description_value || '|' || pickup_value || '|' || coalesce(dropoff_value, '') || '|'
    || coalesce(notes_value, '') || '|' || case when coalesce(photos_changed, false) then 'photos' else '' end;

  for driver in
    select distinct job_offers.driver_id
    from public.job_offers
    where job_offers.job_id = target_job and job_offers.status = 'active'
  loop
    perform public.enqueue_notification(
      driver,
      target_job,
      'request_updated',
      'Request updated — review your offer',
      notice,
      '/driver',
      'request-edit:' || target_job::text || ':' || driver::text || ':' || md5(payload)
    );
  end loop;

  insert into public.job_events (job_id, actor_id, type, data)
  values (
    target_job,
    uid,
    'request_edited',
    jsonb_build_object(
      'kind', kind,
      'from_date', job_row.preferred_date,
      'to_date', date_value,
      'from_window', job_row.time_window,
      'to_window', window_value
    )
  );
  return kind;
end;
$function$;

CREATE OR REPLACE FUNCTION public.driver_browse_jobs()
 RETURNS TABLE(id uuid, service job_service, pieces integer, size item_size, pickup_area text, dropoff_area text, distance_miles numeric, stairs_pickup integer, stairs_dropoff integer, elevator boolean, help_loading boolean, preferred_date text, time_window time_window, pricing_method pricing_method, offer_cents integer, budget_min_cents integer, budget_max_cents integer, driver_pay_cents integer, quote_expires_at timestamp with time zone, junk_load_size junk_load_size, service_level service_level, required_vehicle vehicle_type, created_at timestamp with time zone, miles_from_you numeric, date_group text, matched boolean, item_description text, item_notes text, listing_materials text, special_items text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  uid uuid := auth.uid();
  profile_row public.profiles%rowtype;
  driver_row public.drivers%rowtype;
begin
  if uid is null or public.account_is_suspended(uid) then
    return;
  end if;
  select * into profile_row from public.profiles where profiles.id = uid;
  if not found or profile_row.blocked or profile_row.deleted_at is not null then
    return;
  end if;
  select * into driver_row from public.drivers where drivers.profile_id = uid;
  if not found or driver_row.status = 'removed' or driver_row.driving_stopped_at is not null then
    return;
  end if;
  return query
  select
    j.id, j.service, j.pieces, j.size, j.pickup_area, j.dropoff_area, j.distance_miles,
    j.stairs_pickup, j.stairs_dropoff, j.elevator, j.help_loading, j.preferred_date, j.time_window,
    j.pricing_method,
    case when j.pricing_method = 'fixed' then j.offer_cents else null end,
    case when j.pricing_method = 'range' then j.budget_min_cents else null end,
    case when j.pricing_method = 'range' then j.budget_max_cents else null end,
    case when j.pricing_method = 'quote' then j.driver_pay_cents else null end,
    case when j.pricing_method = 'quote' then j.quote_expires_at else null end,
    j.junk_load_size, j.service_level, j.required_vehicle, j.created_at,
    public.driver_home_miles(uid, j.pickup_area),
    public.feed_date_group(j.preferred_date),
    public.coverage_matches(uid, j.pickup_area),
    public.redact_listing_text(j.description),
    public.redact_listing_text(j.notes),
    public.redact_listing_text(j.junk_materials),
    public.listing_special_items(j.junk_special_items)
  from public.jobs j
  where j.status = 'open' and public.quote_visible_to_drivers(j.pricing_method, j.driver_pay_cents, j.quote_expires_at)
    and j.is_test = profile_row.is_test
    and j.test_retired_at is null
    and (
      j.paused_at is null
      or (
        j.suspension_hold
        and not public.account_is_suspended(j.customer_id)
        and (j.quote_expires_at is null or j.quote_expires_at > now())
      )
    )
    and not public.account_is_suspended(j.customer_id)
    and j.customer_id is distinct from uid
    and (
      not public.waves_enabled()
      or public.job_released_to_driver(uid, j)
    )
    and not exists (
      select 1 from public.customer_driver_blocks
      where customer_id = j.customer_id and driver_id = uid
    );
end;
$function$;

CREATE OR REPLACE FUNCTION public.driver_home_miles(driver uuid, pickup_area text)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select round(public.private_miles_between(
    coalesce(home.lat, zone_row.center_lat),
    coalesce(home.lng, zone_row.center_lng),
    pickup.lat,
    pickup.lng
  ), 0)
  from public.drivers d
  left join public.zones zone_row on zone_row.id = d.zone_id
  left join public.ga_zip_centroids home on home.zip = d.home_zip
  left join public.ga_zip_centroids pickup on pickup.zip = public.area_zip(pickup_area)
  where d.profile_id = driver;
$function$;

CREATE OR REPLACE FUNCTION public.driver_is_eligible_for_job(target_job uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  uid uuid := auth.uid();
  profile_row public.profiles%rowtype;
  driver_row public.drivers%rowtype;
  job_row public.jobs%rowtype;
begin
  if uid is null or public.account_is_suspended(uid) then
    return false;
  end if;
  select * into profile_row from public.profiles where id = uid;
  if not found or profile_row.blocked or profile_row.deleted_at is not null then
    return false;
  end if;
  if public.phone_is_restricted(profile_row.phone) then
    return false;
  end if;
  select * into driver_row from public.drivers where profile_id = uid;
  if not found or driver_row.status not in ('active', 'approved_new') or driver_row.driving_stopped_at is not null then
    return false;
  end if;
  select * into job_row from public.jobs where id = target_job;
  if not found or job_row.status <> 'open' or job_row.test_retired_at is not null then
    return false;
  end if;
  if not public.quote_visible_to_drivers(job_row.pricing_method, job_row.driver_pay_cents, job_row.quote_expires_at) then
    return false;
  end if;
  if job_row.is_test is distinct from profile_row.is_test then
    return false;
  end if;
  if job_row.customer_id = uid or public.account_is_suspended(job_row.customer_id) then
    return false;
  end if;
  if job_row.paused_at is not null and not (
    job_row.suspension_hold and not public.account_is_suspended(job_row.customer_id)
  ) then
    return false;
  end if;
  if job_row.required_vehicle is not null and not exists (
    select 1 from public.vehicles
    where driver_id = uid and type = job_row.required_vehicle
  ) then
    return false;
  end if;
  if exists (
    select 1 from public.customer_driver_blocks
    where customer_id = job_row.customer_id and driver_id = uid
  ) then
    return false;
  end if;
  if public.waves_enabled() and not public.job_released_to_driver(uid, job_row) then
    return false;
  end if;
  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION public.driver_job_feed()
 RETURNS TABLE(id uuid, service job_service, pieces integer, size item_size, pickup_area text, dropoff_area text, distance_miles numeric, stairs_pickup integer, stairs_dropoff integer, elevator boolean, help_loading boolean, preferred_date text, time_window time_window, pricing_method pricing_method, offer_cents integer, budget_min_cents integer, budget_max_cents integer, driver_pay_cents integer, quote_expires_at timestamp with time zone, junk_load_size junk_load_size, service_level service_level, required_vehicle vehicle_type, created_at timestamp with time zone, miles_from_you numeric, item_description text, item_notes text, listing_materials text, special_items text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  uid uuid := auth.uid();
  profile_row public.profiles%rowtype;
  driver_row public.drivers%rowtype;
begin
  if uid is null then
    return;
  end if;
  select * into profile_row from public.profiles where profiles.id = uid;
  if not found or profile_row.blocked then
    return;
  end if;
  select * into driver_row from public.drivers where profile_id = uid;
  if not found or driver_row.status = 'removed' then
    return;
  end if;
  return query
  select
    j.id, j.service, j.pieces, j.size, j.pickup_area, j.dropoff_area, j.distance_miles,
    j.stairs_pickup, j.stairs_dropoff, j.elevator, j.help_loading, j.preferred_date, j.time_window,
    j.pricing_method,
    case when j.pricing_method = 'fixed' then j.offer_cents else null end,
    case when j.pricing_method = 'range' then j.budget_min_cents else null end,
    case when j.pricing_method = 'range' then j.budget_max_cents else null end,
    case when j.pricing_method = 'quote' then j.driver_pay_cents else null end,
    case when j.pricing_method = 'quote' then j.quote_expires_at else null end,
    j.junk_load_size, j.service_level, j.required_vehicle, j.created_at,
    public.driver_home_miles(uid, j.pickup_area),
    public.redact_listing_text(j.description),
    public.redact_listing_text(j.notes),
    public.redact_listing_text(j.junk_materials),
    public.listing_special_items(j.junk_special_items)
  from public.jobs j
  where j.status = 'open' and public.quote_visible_to_drivers(j.pricing_method, j.driver_pay_cents, j.quote_expires_at)
    and j.is_test = profile_row.is_test
    and j.test_retired_at is null
    and not exists (
      select 1 from public.customer_driver_blocks
      where customer_id = j.customer_id and driver_id = uid
    )
    and public.job_passes_filters(uid, j);
end;
$function$;

CREATE OR REPLACE FUNCTION public.drivers_covering_pickup(pickup_area text)
 RETURNS TABLE(profile_id uuid, summary text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.is_admin() then
    raise exception 'only an admin can list drivers for a pickup';
  end if;
  return query
  select drivers.profile_id, public.coverage_summary(drivers.profile_id)
  from public.drivers
  join public.profiles on profiles.id = drivers.profile_id
  where drivers.status in ('active', 'approved_new')
    and profiles.is_test = public.actor_is_test()
    and profiles.test_retired_at is null
    and public.coverage_matches(drivers.profile_id, pickup_area);
end;
$function$;

CREATE OR REPLACE FUNCTION public.drivers_covering_pickup(pickup_area text, target_job uuid)
 RETURNS TABLE(profile_id uuid, summary text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  job_test boolean;
begin
  if not public.is_admin() then
    raise exception 'only an admin can list drivers for a pickup';
  end if;
  select is_test into job_test from public.jobs where id = target_job;
  if not found then
    return;
  end if;
  if public.actor_is_test() and not job_test then
    return;
  end if;
  return query
  select drivers.profile_id, public.coverage_summary(drivers.profile_id)
  from public.drivers
  join public.profiles on profiles.id = drivers.profile_id
  where drivers.status in ('active', 'approved_new')
    and profiles.is_test = job_test
    and profiles.test_retired_at is null
    and public.coverage_matches(drivers.profile_id, pickup_area);
end;
$function$;

CREATE OR REPLACE FUNCTION public.flag_driver_no_show(target_job uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  job_row public.jobs%rowtype;
  window_start timestamptz;
  hour integer;
begin
  select * into job_row from public.jobs where id = target_job for update;
  if not found or job_row.status is distinct from 'assigned' then
    return;
  end if;
  hour := case job_row.time_window when 'afternoon' then 12 when 'evening' then 17 else 8 end;
  if job_row.preferred_date ~ '^\d{4}-\d{2}-\d{2}$' then
    window_start := (job_row.preferred_date::timestamp + make_interval(hours => hour)) at time zone 'America/New_York';
  else
    window_start := job_row.created_at;
  end if;
  if now() < window_start + interval '30 minutes' then
    return;
  end if;
  perform public.notify_admins(
    target_job, 'driver_no_show', 'Driver has not started',
    'The driver was not on the way 30 minutes after the window started.',
    '/admin/requests/' || target_job::text,
    'driver-no-show:' || target_job::text
  );
  perform public.enqueue_notification(
    job_row.customer_id, target_job, 'driver_no_show',
    'Your driver has not started',
    'You can ask for another driver or cancel with no fee.',
    '/jobs/' || target_job::text,
    'driver-no-show:' || target_job::text
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.guard_booking_window()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if public.is_migration_session() then
    return new;
  end if;
  if not public.booking_date_allowed(new.preferred_date) then
    raise exception 'Choose a date within the next 6 days.';
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.job_released_to_driver(driver uuid, job_row jobs)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  opened timestamptz;
  miles numeric;
  covered boolean;
  coverage_pool integer;
  near_pool integer;
  coverage_rank integer;
  near_rank integer;
  wave2_at timestamptz;
  wave3_at timestamptz;
begin
  if not public.waves_enabled() then
    return true;
  end if;
  if exists (
    select 1 from public.job_driver_invitations
    where job_id = job_row.id and driver_id = driver
  ) then
    return true;
  end if;

  opened := coalesce(
    (
      select min(events.created_at)
      from public.job_events events
      where events.job_id = job_row.id
        and events.type = 'status'
        and events.data->>'to' = 'open'
    ),
    job_row.created_at
  );
  covered := public.coverage_matches(driver, job_row.pickup_area);
  miles := public.driver_home_miles(driver, job_row.pickup_area);

  select count(*) into coverage_pool
  from public.drivers d
  join public.profiles p on p.id = d.profile_id
  where d.status <> 'removed'
    and not p.blocked
    and (d.is_online or d.offline_job_alerts)
    and public.coverage_matches(d.profile_id, job_row.pickup_area)
    and not exists (
      select 1 from public.customer_driver_blocks b
      where b.customer_id = job_row.customer_id and b.driver_id = d.profile_id
    );

  if covered then
    select count(*) + 1 into coverage_rank
    from public.drivers d
    join public.profiles p on p.id = d.profile_id
    where d.profile_id <> driver
      and d.status <> 'removed'
      and not p.blocked
      and public.coverage_matches(d.profile_id, job_row.pickup_area)
      and not exists (
        select 1 from public.customer_driver_blocks b
        where b.customer_id = job_row.customer_id and b.driver_id = d.profile_id
      )
      and coalesce(public.driver_home_miles(d.profile_id, job_row.pickup_area), 100000)
        < coalesce(miles, 100000);
    if coverage_rank <= 10 then
      return true;
    end if;
  end if;

  wave2_at := case when coverage_pool < 10 then opened else opened + interval '10 minutes' end;
  if now() < wave2_at then
    return false;
  end if;

  select count(*) into near_pool
  from public.drivers d
  join public.profiles p on p.id = d.profile_id
  where d.status <> 'removed'
    and not p.blocked
    and (d.is_online or d.offline_job_alerts)
    and coalesce(public.driver_home_miles(d.profile_id, job_row.pickup_area), 100000) <= 50
    and not exists (
      select 1 from public.customer_driver_blocks b
      where b.customer_id = job_row.customer_id and b.driver_id = d.profile_id
    );

  if coalesce(miles, 100000) <= 50 then
    select count(*) + 1 into near_rank
    from public.drivers d
    join public.profiles p on p.id = d.profile_id
    where d.profile_id <> driver
      and d.status <> 'removed'
      and not p.blocked
      and coalesce(public.driver_home_miles(d.profile_id, job_row.pickup_area), 100000) <= 50
      and coalesce(public.driver_home_miles(d.profile_id, job_row.pickup_area), 100000)
        < coalesce(miles, 100000)
      and not exists (
        select 1 from public.customer_driver_blocks b
        where b.customer_id = job_row.customer_id and b.driver_id = d.profile_id
      );
    if near_rank <= 30 then
      return true;
    end if;
  end if;

  wave3_at := case when near_pool < 30 then wave2_at else opened + interval '20 minutes' end;
  return now() >= wave3_at;
end;
$function$;

CREATE OR REPLACE FUNCTION public.notify_drivers_of_open_job(job_row jobs)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  driver uuid;
  area text := left(coalesce(job_row.pickup_area, 'your area'), 80);
  waves boolean := public.waves_enabled();
begin
  if not public.quote_visible_to_drivers(job_row.pricing_method, job_row.driver_pay_cents, job_row.quote_expires_at) then
    return;
  end if;
  if job_row.test_retired_at is not null then
    return;
  end if;
  for driver in
    select d.profile_id
    from public.drivers d
    join public.profiles p on p.id = d.profile_id
    where d.status in ('approved_new', 'active')
      and not p.blocked
      and p.is_test = job_row.is_test
      and p.test_retired_at is null
      and public.coverage_matches(d.profile_id, job_row.pickup_area)
      and (d.is_online or d.offline_job_alerts)
      and not exists (
        select 1 from public.customer_driver_blocks b
        where b.customer_id = job_row.customer_id and b.driver_id = d.profile_id
      )
      and (not waves or public.job_released_to_driver(d.profile_id, job_row))
      and public.job_passes_filters(d.profile_id, job_row)
      and not exists (
        select 1 from public.notifications n
        where n.job_id = job_row.id
          and n.profile_id = d.profile_id
          and n.kind = 'new_job'
      )
  loop
    perform public.enqueue_notification(
      driver, job_row.id, 'new_job', 'New job nearby',
      'A new job is open in ' || area || '.',
      '/driver', 'new-job:' || job_row.id || ':' || driver
    );
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public.notify_on_job()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  area text := left(coalesce(new.pickup_area, 'your area'), 80);
  due text;
  held text;
  driver_name text := 'Your driver';
  earn text := case
    when new.driver_pay_cents is null then null
    when new.driver_pay_cents % 100 = 0 then '$' || (new.driver_pay_cents / 100)::text
    else '$' || trim(to_char(new.driver_pay_cents / 100.0, 'FM999999990.00'))
  end;
begin
  if new.assigned_driver_id is not null then
    select coalesce(nullif(split_part(btrim(full_name), ' ', 1), ''), 'Your driver')
    into driver_name
    from public.profiles
    where id = new.assigned_driver_id;
  end if;

  if tg_op = 'INSERT' then
    perform public.enqueue_notification(
      new.customer_id, new.id, 'request_received', 'Request received',
      'We have your request in ' || area || '.',
      '/jobs/' || new.id, 'request-received:' || new.id
    );
    perform public.notify_admins(
      new.id, 'new_request', 'New request',
      'New request in ' || area || '.',
      '/admin/requests/' || new.id, 'new-request:' || new.id
    );
    return new;
  end if;

  if new.status is distinct from old.status then
    if new.status is distinct from 'open' then
      perform public.stop_pending_open_job_texts(new.id);
    end if;
    if new.status = 'quoted' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'quote_ready', 'Your quote is ready',
        'A price is ready for your request in ' || area || '.',
        '/jobs/' || new.id, 'quote-ready:' || new.id
      );
    elsif new.status = 'open' then
      perform public.notify_drivers_of_open_job(new);
    elsif new.status = 'assigned' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'driver_confirmed', 'Driver confirmed',
        'A driver is confirmed for your request in ' || area || '.',
        '/jobs/' || new.id, 'driver-confirmed:' || new.id
      );
      if new.assigned_driver_id is not null then
        perform public.enqueue_notification(
          new.assigned_driver_id, new.id, 'assigned', 'You are assigned',
          'The customer chose you for a job in ' || area || '.'
            || case when earn is null then '' else ' Your earnings are ' || earn || '.' end,
          '/driver/jobs/' || new.id, 'assigned:' || new.id
        );
      end if;
      if new.payment_status = 'awaiting_payment' then
        due := case
          when new.payment_due_at is null then 'before the driver can start'
          else to_char(new.payment_due_at at time zone 'America/New_York', 'Mon DD, HH12:MI AM') || ' ET'
        end;
        perform public.enqueue_notification(
          new.customer_id, new.id, 'payment_needed', 'Payment needed',
          'Payment is needed ' || due || ' for the job in ' || area || '.',
          '/jobs/' || new.id, 'payment-needed:' || new.id
        );
      end if;
    elsif new.status = 'en_route' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'en_route', 'Driver is on the way',
        driver_name || ' is on the way to pickup.',
        '/jobs/' || new.id, 'en-route:' || new.id
      );
    elsif new.status = 'arrived' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'arrived', 'Driver arrived',
        driver_name || ' has arrived at pickup.',
        '/jobs/' || new.id, 'arrived:' || new.id
      );
    elsif new.status = 'item_check' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'item_check', 'Item picked up',
        'Your item is picked up. Something wrong? Tell us in the app.',
        '/jobs/' || new.id, 'item-check:' || new.id
      );
    elsif new.status = 'in_transit' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'picked_up', 'Delivery proceeding',
        'Your item is on the way.',
        '/jobs/' || new.id, 'picked-up:' || new.id
      );
    elsif new.status = 'delivered' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'delivered', 'Confirm your delivery',
        'Pickuply: Your delivery is complete! Please confirm you received your items: https://pickuplyapp.com/jobs/' || new.id::text || '',
        '/jobs/' || new.id, 'delivered:' || new.id
      );
    elsif new.status = 'completed' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'completed', 'Delivery completed',
        'Delivery completed. Your receipt is ready, and you can leave a review.',
        '/jobs/' || new.id, 'completed:' || new.id
      );
    elsif new.status = 'cancelled' then
      -- Marketplace cleanup uses the same cancelled status. It is not a booking cancellation.
      if coalesce(current_setting('pickuply.marketplace_removal', true), '') is distinct from '1' then
        perform public.enqueue_notification(
          new.customer_id, new.id, 'cancelled', 'Cancelled',
          'The job in ' || area || ' was cancelled.',
          '/jobs/' || new.id, 'cancelled:' || new.id
        );
        if new.assigned_driver_id is not null then
          perform public.enqueue_notification(
            new.assigned_driver_id, new.id, 'cancelled', 'Job cancelled',
            'The job in ' || area || ' was cancelled.',
            '/driver/jobs/' || new.id, 'cancelled:' || new.id
          );
        end if;
      end if;
    elsif new.status = 'disputed' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'disputed', 'Problem reported',
        'Delivery paused while Pickuply reviews your report.',
        '/jobs/' || new.id, 'disputed:' || new.id
      );
      if new.assigned_driver_id is not null then
        perform public.enqueue_notification(
          new.assigned_driver_id, new.id, 'disputed', 'Problem reported',
          'A problem was reported on the job in ' || area || '.',
          '/driver/jobs/' || new.id, 'disputed:' || new.id
        );
      end if;
      perform public.notify_admins(
        new.id, 'disputed', 'Problem reported',
        'A problem was reported on a job in ' || area || '.',
        '/admin/requests/' || new.id, 'disputed:' || new.id
      );
    end if;
  end if;

  if new.payment_status is distinct from old.payment_status
    and new.payment_status = 'authorized' then
    held := case
      when new.price_cents is null then 'your total'
      when new.price_cents % 100 = 0 then '$' || (new.price_cents / 100)::text
      else '$' || trim(to_char(new.price_cents / 100.0, 'FM999999990.00'))
    end;
    perform public.enqueue_notification(
      new.customer_id, new.id, 'payment_confirmed',
      'Booking confirmed — ' || held || ' held on your card, charged after delivery.',
      'Booking confirmed — ' || held || ' held on your card, charged after delivery.',
      '/jobs/' || new.id, 'payment-confirmed:' || new.id
    );
    if new.assigned_driver_id is not null then
      perform public.enqueue_notification(
        new.assigned_driver_id, new.id, 'payment_confirmed',
        'Payment secured — you can start the trip.',
        'Payment secured — you can start the trip.'
          || case when earn is null then '' else ' Your earnings are ' || earn || '.' end,
        '/driver/jobs/' || new.id, 'payment-confirmed:' || new.id
      );
    end if;
  end if;

  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.offer_schedule(target_job uuid, proposed_date text, proposed_time text, window_id uuid)
 RETURNS TABLE(start_at timestamp with time zone, end_at timestamp with time zone, chosen_window uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  job_row public.jobs%rowtype;
  window_row public.job_pickup_windows%rowtype;
  arrival timestamptz;
  lead_minutes integer := public.pickup_offer_lead_minutes();
  sent_date text := nullif(btrim(coalesce(proposed_date, '')), '');
  sent_time text := nullif(btrim(coalesce(proposed_time, '')), '');
begin
  select * into job_row from public.jobs where id = target_job;
  if not found then
    raise exception 'job already taken';
  end if;

  if window_id is null and sent_date is null and sent_time is null then
    start_at := null;
    end_at := null;
    chosen_window := null;
    return next;
    return;
  end if;

  if job_row.pickup_availability is null then
    start_at := null;
    end_at := null;
    chosen_window := null;
    return next;
    return;
  end if;

  if job_row.pickup_availability in ('anytime', 'asap') then
    if window_id is not null or sent_date is null or sent_time is null then
      raise exception 'Enter the pickup date and arrival time.';
    end if;
    arrival := public.pickup_instant(proposed_date, proposed_time);
    if arrival <= now() then
      raise exception 'That pickup time has passed. Choose a later time.';
    end if;
    if arrival < now() + make_interval(mins => lead_minutes) then
      raise exception 'Choose an arrival at least % minutes from now.', lead_minutes;
    end if;
    if not public.booking_instant_allowed(arrival) then
      raise exception 'Choose a pickup time within the next 6 days.';
    end if;
    start_at := arrival;
    end_at := null;
    chosen_window := null;
    return next;
    return;
  end if;

  if window_id is null then
    raise exception 'Select one of the customer pickup windows.';
  end if;
  select * into window_row
  from public.job_pickup_windows
  where id = window_id and job_id = target_job;
  if not found then
    raise exception 'Select one of the customer pickup windows.';
  end if;
  if window_row.ends_at <= now() then
    raise exception 'That pickup window has passed. Choose another time.';
  end if;
  if sent_date is null and sent_time is null then
    start_at := window_row.starts_at;
    end_at := window_row.ends_at;
    chosen_window := window_row.id;
    return next;
    return;
  end if;
  if sent_date is null or sent_time is null then
    raise exception 'Enter an arrival time inside the pickup window.';
  end if;
  arrival := public.pickup_instant(proposed_date, proposed_time);
  if arrival < window_row.starts_at or arrival > window_row.ends_at then
    raise exception 'Choose an arrival inside the pickup window.';
  end if;
  if arrival <= now() then
    raise exception 'That pickup time has passed. Choose a later time.';
  end if;
  start_at := arrival;
  end_at := null;
  chosen_window := window_row.id;
  return next;
end;
$function$;

CREATE OR REPLACE FUNCTION public.prepare_checkout(target_job uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  job_row public.jobs%rowtype;
  payment_row public.job_payments%rowtype;
  next_attempt integer;
begin
  if auth.uid() is null then
    raise exception 'sign in required';
  end if;

  select * into job_row from public.jobs where id = target_job for update;
  if not found or job_row.customer_id is distinct from auth.uid() then
    raise exception 'only the customer can pay for this job';
  end if;
  if job_row.status is distinct from 'assigned' then
    raise exception 'this job is not waiting for payment';
  end if;
  if job_row.payment_status not in ('awaiting_payment', 'failed') then
    raise exception 'payment is not due';
  end if;
  if job_row.payment_due_at is null or job_row.payment_due_at <= now() then
    raise exception 'the payment window has closed';
  end if;
  if job_row.price_cents is null
    or coalesce(job_row.driver_pay_cents, 0) + coalesce(job_row.platform_fee_cents, 0) + coalesce(job_row.service_fee_cents, 0)
      is distinct from job_row.price_cents then
    raise exception 'the price breakdown does not add up';
  end if;
  if exists (
    select 1 from public.job_disputes
    where job_id = target_job and capture_hold
  ) then
    raise exception 'payment is on hold';
  end if;

  select * into payment_row
  from public.job_payments
  where job_id = target_job
  for update;

  if found and payment_row.checkout_session_id is not null then
    return jsonb_build_object(
      'attempt', payment_row.checkout_attempt,
      'amount_cents', job_row.price_cents,
      'driver_id', job_row.assigned_driver_id,
      'due_at', job_row.payment_due_at,
      'session_id', payment_row.checkout_session_id,
      'in_flight', false
    );
  end if;

  if found
    and payment_row.checkout_attempt > 0
    and payment_row.updated_at > now() - interval '15 seconds' then
    return jsonb_build_object(
      'attempt', payment_row.checkout_attempt,
      'amount_cents', job_row.price_cents,
      'driver_id', job_row.assigned_driver_id,
      'due_at', job_row.payment_due_at,
      'session_id', null,
      'in_flight', true
    );
  end if;

  insert into public.job_payments (job_id, checkout_attempt, checkout_driver_id)
  values (target_job, 1, job_row.assigned_driver_id)
  on conflict (job_id) do update
    set checkout_attempt = public.job_payments.checkout_attempt + 1,
        checkout_driver_id = excluded.checkout_driver_id,
        updated_at = now()
  returning checkout_attempt into next_attempt;

  return jsonb_build_object(
    'attempt', next_attempt,
    'amount_cents', job_row.price_cents,
    'driver_id', job_row.assigned_driver_id,
    'due_at', job_row.payment_due_at,
    'session_id', null,
    'in_flight', false
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.request_reschedule(target_job uuid, next_date text, next_window text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  uid uuid := auth.uid();
  job_row public.jobs%rowtype;
begin
  if auth.uid() is null then
    raise exception 'sign in required';
  end if;
  uid := auth.uid();
  if not public.booking_date_allowed(next_date) then
    raise exception 'Choose a date within the next 6 days.';
  end if;
  select * into job_row from public.jobs where id = target_job for update;
  if not found or job_row.customer_id is distinct from uid then
    raise exception 'only the customer can reschedule this job';
  end if;
  if job_row.scheduled_pickup_start is not null then
    raise exception 'This pickup time is locked. Contact Pickuply support to change it.';
  end if;
  if job_row.status is distinct from 'assigned' or job_row.reschedule_used then
    raise exception 'this job can no longer be rescheduled for free';
  end if;
  update public.jobs
  set reschedule_date = next_date, reschedule_window = next_window, reschedule_deadline = now() + interval '2 hours'
  where id = target_job;
  perform public.enqueue_notification(
    job_row.assigned_driver_id, target_job, 'reschedule',
    'Reschedule request',
    'The customer asked to move this pickup. Accept or decline within 2 hours.',
    '/driver/jobs/' || target_job::text,
    'reschedule:' || target_job::text
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.review_driver(target_driver uuid, decision text, note text, approve_anyway boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  driver_row public.drivers%rowtype;
  next_status public.driver_status;
  next_role public.profile_role;
  missing text[] := '{}';
begin
  if not public.is_admin() then
    raise exception 'only an admin can review drivers';
  end if;
  if decision not in (
    'approve_new', 'approve_active', 'request_changes', 'decline', 'pause', 'remove'
  ) then
    raise exception 'choose a review decision';
  end if;
  if decision in ('request_changes', 'decline', 'pause', 'remove')
    and length(btrim(coalesce(note, ''))) < 3 then
    raise exception 'add a short note for the driver';
  end if;

  select * into driver_row from public.drivers where profile_id = target_driver for update;
  if not found then
    raise exception 'driver application not found';
  end if;

  if decision in ('approve_new', 'approve_active') then
    if driver_row.license_url is null then
      missing := array_append(missing, 'No license on file.');
    end if;
    if driver_row.insurance_url is null then
      missing := array_append(missing, 'No insurance on file.');
    end if;
    if not exists (select 1 from public.vehicles where driver_id = target_driver) then
      missing := array_append(missing, 'No vehicle on file.');
    end if;
    if cardinality(missing) > 0 and not approve_anyway then
      raise exception 'confirm approve anyway';
    end if;
  end if;

  next_role := case
    when decision in ('approve_new', 'approve_active') then 'driver'::public.profile_role
    when decision in ('decline', 'remove') then 'customer'::public.profile_role
    else null
  end;
  next_status := case decision
    when 'approve_new' then 'approved_new'::public.driver_status
    when 'approve_active' then 'active'::public.driver_status
    when 'request_changes' then 'pending_review'::public.driver_status
    when 'decline' then 'removed'::public.driver_status
    when 'pause' then 'paused'::public.driver_status
    else 'removed'::public.driver_status
  end;

  perform set_config('pickuply.driver_review', 'yes', true);
  update public.drivers
  set
    status = next_status,
    review_note = nullif(btrim(coalesce(note, '')), ''),
    is_online = false
  where profile_id = target_driver;

  if decision in ('approve_new', 'approve_active') then
    perform set_config('pickuply.vehicle_approval', 'yes', true);
    update public.vehicles set approved = true where driver_id = target_driver;
    perform public.enqueue_notification(
      target_driver,
      null,
      'driver_approved',
      'You''re ready to drive',
      'You''re ready to drive! Switch Online whenever you''re ready to start accepting jobs.',
      '/driver',
      'driver-approved:' || target_driver::text
    );
  end if;

  if next_role is not null then
    update public.profiles set role = next_role where id = target_driver;
  end if;

  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (
    auth.uid(),
    'review_driver',
    'driver',
    target_driver,
    jsonb_build_object(
      'decision', decision,
      'note', nullif(btrim(coalesce(note, '')), ''),
      'missing_documents', to_jsonb(missing),
      'approve_anyway', approve_anyway
    )
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.save_customer_place(payload jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  uid uuid := auth.uid();
  place_id uuid := coalesce(nullif(payload->>'id', '')::uuid, gen_random_uuid());
  zip_value text := nullif(btrim(coalesce(payload->>'zip', '')), '');
  centroid public.ga_zip_centroids%rowtype;
begin
  if uid is null then
    raise exception 'sign in required';
  end if;
  select * into centroid from public.ga_zip_centroids where zip = zip_value;
  if centroid.zip is null then
    raise exception 'Pickuply currently serves Georgia ZIP codes only.';
  end if;
  if nullif(btrim(coalesce(payload->>'line1', '')), '') is null then
    raise exception 'enter a street address';
  end if;
  insert into public.customer_places (
    id, customer_id, label, line1, unit, city, zip, lat, lng, verified, notes
  ) values (
    place_id,
    uid,
    coalesce(nullif(btrim(coalesce(payload->>'label', '')), ''), 'Home'),
    btrim(payload->>'line1'),
    nullif(btrim(coalesce(payload->>'unit', '')), ''),
    centroid.city,
    centroid.zip,
    case when coalesce(payload->>'verified', '') = 'true' then nullif(payload->>'lat', '')::double precision else null end,
    case when coalesce(payload->>'verified', '') = 'true' then nullif(payload->>'lng', '')::double precision else null end,
    coalesce(payload->>'verified', '') = 'true',
    nullif(btrim(coalesce(payload->>'notes', '')), '')
  )
  on conflict (id) do update set
    label = excluded.label,
    line1 = excluded.line1,
    unit = excluded.unit,
    city = excluded.city,
    zip = excluded.zip,
    lat = excluded.lat,
    lng = excluded.lng,
    verified = excluded.verified,
    notes = excluded.notes
  where customer_places.customer_id = uid;
  return place_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.save_driver_insurance(doc_path text, expires date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  uid uuid := auth.uid();
  current_path text;
begin
  if uid is null then
    raise exception 'sign in required';
  end if;
  select insurance_url into current_path from public.drivers where profile_id = uid;
  if coalesce(doc_path, '') = '' then
    doc_path := current_path;
  end if;
  if coalesce(doc_path, '') !~ ('^' || uid::text || '/insurance\.(jpg|jpeg|png|webp)$') then
    raise exception 'upload a photo of your insurance';
  end if;
  if expires is null or expires < public.georgia_today() then
    raise exception 'your insurance expiration must be in the future';
  end if;
  perform set_config('pickuply.driver_checklist', 'yes', true);
  update public.drivers
  set insurance_url = doc_path, insurance_expires = expires
  where profile_id = uid and status <> 'removed';
  if not found then
    raise exception 'submit an application first';
  end if;
  perform public.clear_driver_item_note(uid, 'insurance');
end;
$function$;

CREATE OR REPLACE FUNCTION public.save_driver_license(doc_path text, expires date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  uid uuid := auth.uid();
  current_path text;
begin
  if uid is null then
    raise exception 'sign in required';
  end if;
  select license_url into current_path from public.drivers where profile_id = uid;
  if coalesce(doc_path, '') = '' then
    doc_path := current_path;
  end if;
  if coalesce(doc_path, '') !~ ('^' || uid::text || '/license\.(jpg|jpeg|png|webp)$') then
    raise exception 'upload a photo of your driver license';
  end if;
  if expires is null or expires < public.georgia_today() then
    raise exception 'your license expiration must be in the future';
  end if;
  perform set_config('pickuply.driver_checklist', 'yes', true);
  update public.drivers
  set license_url = doc_path, license_expires = expires
  where profile_id = uid and status <> 'removed';
  if not found then
    raise exception 'submit an application first';
  end if;
  perform public.clear_driver_item_note(uid, 'license');
end;
$function$;

CREATE OR REPLACE FUNCTION public.save_driver_place(payload jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  uid uuid := auth.uid();
  zip_value text := nullif(btrim(coalesce(payload->>'zip', '')), '');
  city_value text := nullif(btrim(coalesce(payload->>'city', '')), '');
  line_value text := nullif(btrim(coalesce(payload->>'line1', '')), '');
  centroid public.ga_zip_centroids%rowtype;
begin
  if uid is null then
    raise exception 'sign in required';
  end if;
  if not exists (select 1 from public.drivers where profile_id = uid) then
    raise exception 'finish the application first';
  end if;
  if line_value is null or char_length(line_value) > 200 then
    raise exception 'enter a street address';
  end if;
  if city_value is null then
    raise exception 'enter a Georgia city';
  end if;
  select * into centroid from public.ga_zip_centroids where zip = zip_value;
  if centroid.zip is null then
    raise exception 'Pickuply currently serves Georgia ZIP codes only.';
  end if;
  insert into public.driver_places (
    profile_id, line1, unit, city, zip, lat, lng, verified, notes, updated_at
  ) values (
    uid,
    line_value,
    nullif(btrim(coalesce(payload->>'unit', '')), ''),
    centroid.city,
    centroid.zip,
    case when coalesce(payload->>'verified', '') = 'true' then nullif(payload->>'lat', '')::double precision else null end,
    case when coalesce(payload->>'verified', '') = 'true' then nullif(payload->>'lng', '')::double precision else null end,
    coalesce(payload->>'verified', '') = 'true',
    nullif(btrim(coalesce(payload->>'notes', '')), ''),
    now()
  )
  on conflict (profile_id) do update set
    line1 = excluded.line1,
    unit = excluded.unit,
    city = excluded.city,
    zip = excluded.zip,
    lat = excluded.lat,
    lng = excluded.lng,
    verified = excluded.verified,
    notes = excluded.notes,
    updated_at = now();
  update public.drivers
  set home_city = centroid.city, home_zip = centroid.zip
  where profile_id = uid;
end;
$function$;

CREATE OR REPLACE FUNCTION public.save_job_places(job_id uuid, payload jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  uid uuid := auth.uid();
  job_row public.jobs%rowtype;
  pickup_zip text;
  dropoff_zip text;
begin
  if uid is null then
    raise exception 'sign in required';
  end if;
  select * into job_row from public.jobs where id = job_id;
  if job_row.id is null then
    raise exception 'request not found';
  end if;
  if job_row.customer_id is distinct from uid and not public.is_admin() then
    raise exception 'request not found';
  end if;
  pickup_zip := substring(job_row.pickup_area from '([0-9]{5})');
  dropoff_zip := substring(coalesce(job_row.dropoff_area, '') from '([0-9]{5})');
  update public.job_private
  set
    pickup_unit = nullif(btrim(coalesce(payload->>'pickup_unit', '')), ''),
    dropoff_unit = nullif(btrim(coalesce(payload->>'dropoff_unit', '')), ''),
    pickup_verified = coalesce(payload->>'pickup_verified', '') = 'true',
    dropoff_verified = coalesce(payload->>'dropoff_verified', '') = 'true',
    pickup_lat = case
      when coalesce(payload->>'pickup_verified', '') = 'true' then nullif(payload->>'pickup_lat', '')::double precision
      else null
    end,
    pickup_lng = case
      when coalesce(payload->>'pickup_verified', '') = 'true' then nullif(payload->>'pickup_lng', '')::double precision
      else null
    end,
    dropoff_lat = case
      when coalesce(payload->>'dropoff_verified', '') = 'true' then nullif(payload->>'dropoff_lat', '')::double precision
      else null
    end,
    dropoff_lng = case
      when coalesce(payload->>'dropoff_verified', '') = 'true' then nullif(payload->>'dropoff_lng', '')::double precision
      else null
    end
  where job_private.job_id = save_job_places.job_id;
  if pickup_zip is not null and not exists (select 1 from public.ga_zip_centroids where zip = pickup_zip) then
    raise exception 'Pickuply currently serves Georgia ZIP codes only.';
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_job_trip_miles(job_id uuid, miles numeric, source text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  uid uuid := auth.uid();
  job_row public.jobs%rowtype;
  private_row public.job_private%rowtype;
  straight numeric;
  stored numeric;
  stored_source text;
  pickup_zip text;
  dropoff_zip text;
begin
  if uid is null then
    raise exception 'sign in required';
  end if;
  select * into job_row from public.jobs where id = job_id;
  if job_row.id is null or (job_row.customer_id is distinct from uid and not public.is_admin()) then
    raise exception 'request not found';
  end if;
  select * into private_row from public.job_private where job_private.job_id = set_job_trip_miles.job_id;
  pickup_zip := substring(job_row.pickup_area from '([0-9]{5})');
  dropoff_zip := substring(coalesce(job_row.dropoff_area, '') from '([0-9]{5})');
  straight := public.round_half_mile(public.private_miles_between(
    private_row.pickup_lat, private_row.pickup_lng, private_row.dropoff_lat, private_row.dropoff_lng
  ));
  if straight is null then
    if pickup_zip is not null and pickup_zip = dropoff_zip then
      stored := null;
      stored_source := null;
    else
      straight := public.round_half_mile(public.private_miles_between(
        (select lat from public.ga_zip_centroids where zip = pickup_zip),
        (select lng from public.ga_zip_centroids where zip = pickup_zip),
        (select lat from public.ga_zip_centroids where zip = dropoff_zip),
        (select lng from public.ga_zip_centroids where zip = dropoff_zip)
      ));
      if straight is null or straight <= 0 then
        stored := null;
        stored_source := null;
      else
        stored := straight;
        stored_source := 'straight';
      end if;
    end if;
  elsif straight <= 0 then
    stored := null;
    stored_source := null;
  elsif source = 'driving' and miles is not null and miles >= straight and miles <= straight * 3 then
    stored := public.round_half_mile(miles);
    if stored is null or stored <= 0 then
      stored := null;
      stored_source := null;
    else
      stored_source := 'driving';
    end if;
  else
    stored := straight;
    stored_source := 'straight';
  end if;
  update public.jobs
  set distance_miles = stored, distance_source = stored_source
  where id = job_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.submit_quick_application(payload jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  uid uuid := auth.uid();
  applicant_name text;
  applicant_first text;
  applicant_last text;
  legacy_name text;
  legacy_tokens text[];
  zone uuid;
  existing public.drivers%rowtype;
  driver_exists boolean := false;
  zip_value text := nullif(btrim(coalesce(payload->>'home_zip', '')), '');
  applicant_email text;
begin
  if uid is null then
    raise exception 'sign in required';
  end if;
  applicant_first := public.name_part_ok(payload->>'first_name');
  applicant_last := public.name_part_ok(payload->>'last_name');
  if applicant_first is null or applicant_last is null then
    legacy_name := regexp_replace(btrim(coalesce(payload->>'full_name', '')), '[[:space:]]+', ' ', 'g');
    legacy_tokens := regexp_split_to_array(legacy_name, ' ');
    if cardinality(legacy_tokens) = 2 then
      applicant_first := public.name_part_ok(legacy_tokens[1]);
      applicant_last := public.name_part_ok(legacy_tokens[2]);
    end if;
  end if;
  if applicant_first is null or applicant_last is null then
    raise exception 'enter your first and last name';
  end if;
  applicant_name := applicant_first || ' ' || applicant_last;
  if coalesce(payload->>'contact_ok', '') <> 'true' then
    raise exception 'agree to be contacted about this application';
  end if;
  if coalesce(payload->>'terms_ok', '') <> 'true' then
    raise exception 'agree to the driver terms';
  end if;
  applicant_email := btrim(coalesce(payload->>'email', ''));
  if applicant_email !~ '^[^[:space:]@]+@[^[:space:]@]+$' or char_length(applicant_email) > 200 then
    raise exception 'enter your email';
  end if;
  if length(btrim(coalesce(payload->>'home_city', ''))) < 2 then
    raise exception 'enter your home city';
  end if;
  if zip_value is null or not exists (select 1 from public.ga_zip_centroids where zip = zip_value) then
    raise exception 'Enter a Georgia home ZIP code.';
  end if;
  if nullif(payload->>'zone_id', '') is not null then
    zone := (payload->>'zone_id')::uuid;
  else
    select zones.id into zone
    from public.zones
    join public.ga_zip_centroids centroid on centroid.zip = zip_value
    where zones.active
    order by public.private_miles_between(centroid.lat, centroid.lng, zones.center_lat, zones.center_lng)
    limit 1;
  end if;
  if zone is null or not exists (select 1 from public.zones where id = zone and active) then
    raise exception 'choose a service area';
  end if;
  if payload->>'service_level' not in ('light', 'full') then
    raise exception 'choose light load or full service';
  end if;
  if payload->>'vehicle_type' not in ('car', 'suv', 'pickup', 'van', 'box_truck', 'trailer') then
    raise exception 'choose a vehicle type';
  end if;
  if coalesce(payload->>'photo_path', '') !~ ('^' || uid::text || '/profile\.(jpg|jpeg|png|webp)$') then
    raise exception 'upload a profile photo';
  end if;
  if coalesce(payload->>'license_path', '') !~ ('^' || uid::text || '/license\.(jpg|jpeg|png|webp)$') then
    raise exception 'upload a photo of your driver license';
  end if;
  if (payload->>'license_expires')::date < public.georgia_today() then
    raise exception 'your license expiration must be in the future';
  end if;
  select * into existing from public.drivers where profile_id = uid;
  driver_exists := found;
  if driver_exists and existing.status in ('active', 'approved_new', 'paused') then
    raise exception 'this driver account is already reviewed';
  end if;
  update public.profiles
  set
    first_name = applicant_first,
    last_name = applicant_last,
    full_name = applicant_name,
    photo_url = payload->>'photo_path',
    email = applicant_email
  where id = uid;
  perform set_config('pickuply.driver_application', 'yes', true);
  if not driver_exists then
    insert into public.drivers (
      profile_id, status, zone_id, home_city, home_zip, max_distance_miles, service_level,
      services, license_url, license_expires, checklist_required, contact_consent_at,
      review_note, is_online, terms_version, terms_accepted_at, agreement_signed_at
    ) values (
      uid, 'pending_review', zone, btrim(payload->>'home_city'), zip_value, 25,
      (payload->>'service_level')::public.service_level,
      case
        when payload->>'vehicle_type' in ('car', 'suv') then array['delivery', 'construction']::public.job_service[]
        else array['delivery', 'junk', 'construction']::public.job_service[]
      end,
      payload->>'license_path', (payload->>'license_expires')::date,
      true, now(), null, false, 'driver-terms-v2', now(), now()
    );
  else
    update public.drivers
    set
      status = 'pending_review',
      zone_id = zone,
      home_city = btrim(payload->>'home_city'),
      home_zip = zip_value,
      service_level = (payload->>'service_level')::public.service_level,
      license_url = payload->>'license_path',
      license_expires = (payload->>'license_expires')::date,
      checklist_required = true,
      contact_consent_at = now(),
      review_note = null,
      is_online = false,
      terms_version = 'driver-terms-v2',
      terms_accepted_at = now(),
      agreement_signed_at = coalesce(agreement_signed_at, now())
    where profile_id = uid;
  end if;
  if not exists (select 1 from public.vehicles where driver_id = uid) then
    insert into public.vehicles (driver_id, type, approved)
    values (uid, (payload->>'vehicle_type')::public.vehicle_type, false);
  else
    update public.vehicles
    set type = (payload->>'vehicle_type')::public.vehicle_type
    where id = (
      select id from public.vehicles where driver_id = uid order by created_at desc limit 1
    );
  end if;
  if payload ? 'coverage' then
    perform public.apply_driver_coverage(
      uid,
      coalesce((select array_agg(value) from jsonb_array_elements_text(coalesce(payload->'coverage'->'cities', '[]'::jsonb))), '{}'::text[]),
      coalesce((select array_agg(value) from jsonb_array_elements_text(coalesce(payload->'coverage'->'zips', '[]'::jsonb))), '{}'::text[]),
      nullif(payload->'coverage'->>'radius', '')::integer,
      payload->'coverage'->>'radius_zip'
    );
  else
    perform public.apply_driver_coverage(uid, '{}', '{}', 25, null);
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.transactional_job_drivers(target_job uuid)
 RETURNS TABLE(profile_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select d.profile_id
  from public.jobs j
  join public.drivers d on true
  join public.profiles p on p.id = d.profile_id
  where j.id = target_job
    and j.status = 'open'
    and d.status in ('approved_new', 'active')
    and not p.blocked
    and p.is_test = j.is_test
    and p.test_retired_at is null
    and public.coverage_matches(d.profile_id, j.pickup_area)
    and (d.is_online or d.offline_job_alerts)
    and not exists (
      select 1 from public.customer_driver_blocks b
      where b.customer_id = j.customer_id and b.driver_id = d.profile_id
    )
    and public.job_passes_filters(d.profile_id, j);
$function$;

CREATE OR REPLACE FUNCTION public.update_open_pickup_timing(target_job uuid, next_availability text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  uid uuid := auth.uid();
  job_row public.jobs%rowtype;
begin
  if uid is null then
    raise exception 'sign in required';
  end if;
  if next_availability not in ('asap', 'anytime') then
    raise exception 'Choose As soon as possible or Anytime.';
  end if;
  select * into job_row from public.jobs where id = target_job for update;
  if not found or job_row.customer_id is distinct from uid or job_row.status <> 'open' then
    raise exception 'This request can no longer be updated.';
  end if;
  perform set_config('pickuply.schedule_write', 'yes', true);
  delete from public.job_pickup_windows where job_id = target_job;
  update public.jobs
  set
    pickup_availability = next_availability,
    pickup_timezone = 'America/New_York',
    preferred_date = next_availability
  where id = target_job;
  perform set_config('pickuply.schedule_write', '', true);
  insert into public.job_events (job_id, actor_id, type, data)
  values (
    target_job,
    uid,
    'pickup_timing_updated',
    jsonb_build_object('pickup_availability', next_availability)
  );
end;
$function$;

drop trigger markets_guard on public.markets;
drop trigger jobs_b_market on public.jobs;
drop trigger job_private_market on public.job_private;
drop trigger driver_markets_guard on public.driver_markets;
drop trigger drivers_market_home on public.drivers;
drop trigger drivers_market_membership on public.drivers;
drop trigger job_offers_market on public.job_offers;
drop trigger job_driver_invitations_market on public.job_driver_invitations;
drop trigger jobs_market_assignment on public.jobs;
drop trigger lead_visits_campaign_market on public.lead_visits;
CREATE TRIGGER jobs_georgia_zip BEFORE INSERT OR UPDATE OF pickup_area, dropoff_area ON public.jobs FOR EACH ROW EXECUTE FUNCTION guard_georgia_zip();

alter table public.jobs drop constraint jobs_schedule_pair_check;
alter table public.jobs add constraint jobs_pickup_timezone_check CHECK (((pickup_timezone IS NULL) OR (pickup_timezone = 'America/New_York'::text)));
alter table public.jobs add constraint jobs_schedule_pair_check CHECK ((((pickup_availability IS NULL) AND (pickup_timezone IS NULL)) OR ((pickup_availability IS NOT NULL) AND (pickup_timezone = 'America/New_York'::text))));

alter table public.jobs drop column market_id, drop column market_review_needed;
alter table public.drivers drop column home_market_id, drop column location_review_needed;
alter table public.lead_visits drop column campaign_market_id;
alter table public.job_attribution drop column campaign_market_id;

drop function
  public.add_market_zip(uuid,text,text,double precision,double precision),
  public.address_zip(text),
  public.admin_market_summary(),
  public.admin_recruitment_summary(timestamp with time zone),
  public.assert_market_admin(text),
  public.attach_driver_attribution(uuid),
  public.backfill_legacy_market(),
  public.booking_date_allowed_in_zone(text,text,timestamp with time zone),
  public.booking_instant_allowed_in_zone(timestamp with time zone,text),
  public.campaign_market(text),
  public.coarse_time_window_in_zone(timestamp with time zone,text),
  public.customer_area_zips(),
  public.driver_area_zips(uuid),
  public.driver_can_browse_market(uuid,uuid),
  public.driver_can_work_market(uuid,uuid),
  public.driver_document_ref(uuid,text),
  public.driver_file_version(text),
  public.driver_home_market(uuid),
  public.driver_market_credentials_ok(uuid,uuid),
  public.driver_market_readiness(uuid),
  public.end_legacy_market_transition(uuid,text),
  public.feed_date_group_in_zone(text,text,timestamp with time zone),
  public.guard_driver_market(),
  public.guard_job_market(),
  public.guard_job_market_assignment(),
  public.guard_job_private_market(),
  public.guard_market(),
  public.guard_market_driver_link(),
  public.job_accepts_new_payment(uuid),
  public.job_access_market(uuid),
  public.job_area_zips(uuid),
  public.job_timezone(uuid),
  public.legacy_market_id(),
  public.market_accepts_paid_bookings(uuid),
  public.market_has_clearance(uuid),
  public.market_id_for_zip(text),
  public.market_timezone(uuid),
  public.market_today(uuid),
  public.payment_due_label(timestamp with time zone,text),
  public.pickup_instant_in_zone(text,text,text),
  public.prepare_driver_market_home(),
  public.profile_timezone(uuid),
  public.record_market_clearance(uuid,text,text,text,text,timestamp with time zone,text),
  public.request_driver_market(uuid),
  public.review_driver_market(uuid,uuid,text,text),
  public.review_driver_market_credential(uuid,uuid,text,text,date,text,text,text,boolean,boolean),
  public.revoke_market_clearance(uuid,text),
  public.set_market_activation(uuid,boolean,boolean,boolean),
  public.set_market_activation_lock(text,boolean,text),
  public.set_market_requirement(uuid,text,text,boolean,boolean),
  public.stamp_campaign_market(),
  public.sync_driver_market_membership(),
  public.timezone_label(text),
  public.unsupported_area_message(text,text);

drop table public.markets, public.market_zips, public.market_settings, public.driver_markets, public.market_compliance_clearances, public.market_document_requirements, public.driver_market_credentials, public.driver_market_history, public.driver_attribution;

insert into public.audit_log (actor_id, action, target_type, target_id, data)
values (null, 'rollback_multi_market', 'market', null, jsonb_build_object('migrations', '0185-0189'));

delete from supabase_migrations.schema_migrations where version between '0185' and '0189';
