-- Driver coverage by market.
-- driver_feed_filters stays the coverage for a driver's home market, so every
-- existing Georgia preference and match is unchanged. This adds a whole-market
-- choice and separate coverage for each additional market a driver belongs to.
-- Coverage is only a preference. It never grants access to a market.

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

-- ---------------------------------------------------------------- storage

alter table public.driver_feed_filters add column whole_market boolean not null default false;
comment on column public.driver_feed_filters.whole_market is
  'Match every pickup in the home market. Cities, ZIPs, and radius are kept for when this is turned off.';

-- Coverage for a market other than the driver's home market.
create table public.driver_market_coverage (
  driver_id uuid not null,
  market_id uuid not null,
  whole_market boolean not null default false,
  cities text[] not null default '{}',
  zips text[] not null default '{}',
  radius_miles integer,
  radius_zip text,
  updated_at timestamptz not null default now(),
  primary key (driver_id, market_id),
  foreign key (driver_id, market_id) references public.driver_markets (driver_id, market_id) on delete cascade,
  constraint driver_market_coverage_radius check (radius_miles is null or radius_miles in (10, 25, 50, 100)),
  constraint driver_market_coverage_radius_zip check (radius_zip is null or radius_zip ~ '^[0-9]{5}$'),
  constraint driver_market_coverage_present check (
    whole_market or cardinality(cities) > 0 or cardinality(zips) > 0 or radius_miles is not null
  )
);
create index driver_market_coverage_market_idx on public.driver_market_coverage (market_id);

alter table public.driver_market_coverage enable row level security;
revoke all on public.driver_market_coverage from public, anon, authenticated, service_role;
grant select on public.driver_market_coverage to authenticated, service_role;
-- A driver reads their own coverage. An admin reads coverage in their own test lane.
-- Nobody writes directly; save_market_coverage does the writing.
create policy driver_market_coverage_read on public.driver_market_coverage
  for select to authenticated
  using (driver_id = auth.uid() or (public.is_admin() and public.test_lane_matches(public.profile_is_test(driver_id))));

-- ---------------------------------------------------------------- helpers

-- The name drivers see. Reads public_name when that column exists.
create function public.coverage_area_name(target_market uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(nullif(btrim(to_jsonb(m) ->> 'public_name'), ''), m.name)
  from public.markets m where m.id = target_market;
$$;

-- ZIPs the older single-coverage functions may store. That coverage belongs to the home market.
create function public.driver_coverage_zips(driver uuid)
returns setof public.ga_zip_centroids language sql stable security definer set search_path = public as $$
  select z.zip, z.city, z.lat, z.lng
  from public.market_zips z
  where z.market_id = public.driver_home_market(driver);
$$;

-- ---------------------------------------------------------------- matching

-- Decides a match when market rules apply. Null means the original rules decide.
create function public.market_coverage_match(driver uuid, pickup_area text, home_whole_market boolean)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  pickup public.market_zips%rowtype;
  member_status text;
  member_home boolean;
  own public.driver_market_coverage%rowtype;
  origin public.market_zips%rowtype;
begin
  select * into pickup from public.market_zips where zip = public.area_zip(pickup_area);
  -- Older pickups without a known ZIP keep the original rules.
  if not found then
    return null;
  end if;

  select dm.status, dm.is_home into member_status, member_home
  from public.driver_markets dm
  where dm.driver_id = driver and dm.market_id = pickup.market_id;
  if not found then
    if pickup.market_id = public.legacy_market_id()
      and not exists (select 1 from public.driver_markets dm where dm.driver_id = driver) then
      return case when home_whole_market then true end;
    end if;
    return false;
  end if;
  if member_status = 'removed' then
    return false;
  end if;

  if member_home or pickup.market_id = public.driver_home_market(driver) then
    return case when home_whole_market then true end;
  end if;

  select * into own from public.driver_market_coverage c
  where c.driver_id = driver and c.market_id = pickup.market_id;
  if not found then
    return false;
  end if;
  if own.whole_market or pickup.zip = any (own.zips) then
    return true;
  end if;
  if exists (
    select 1 from unnest(own.cities) as city
    where btrim(city) <> ''
      and (pickup_area ilike '%' || btrim(city) || '%' or pickup.city ilike btrim(city))
  ) then
    return true;
  end if;
  if own.radius_miles is not null then
    select z.* into origin from public.market_zips z
    where z.zip = coalesce(own.radius_zip, (select d.home_zip from public.drivers d where d.profile_id = driver))
      and z.market_id = pickup.market_id;
    if found and round(public.private_miles_between(origin.lat, origin.lng, pickup.lat, pickup.lng), 0) <= own.radius_miles then
      return true;
    end if;
  end if;
  return false;
end;
$$;

select pg_temp.patch('public.coverage_matches(uuid, text)',
  'miles numeric;',
  'miles numeric;
  scoped boolean;');
select pg_temp.patch('public.coverage_matches(uuid, text)',
  'select city into pickup_city from public.market_zips where zip = pickup_zip;',
  'scoped := public.market_coverage_match(driver, pickup_area, filt.whole_market);
  if scoped is not null then
    return scoped;
  end if;
  select city into pickup_city from public.market_zips where zip = pickup_zip;');

-- ---------------------------------------------------------------- writing

-- Validates and stores coverage for one market. Never touches memberships.
create function public.apply_market_coverage(
  target uuid, target_market uuid, whole boolean, cities text[], zips text[], radius integer, radius_from_zip text
) returns void language plpgsql security definer set search_path = public as $$
declare
  clean_cities text[] := '{}';
  clean_zips text[] := '{}';
  city_name text;
  zip_code text;
  canonical text;
  origin text := nullif(btrim(coalesce(radius_from_zip, '')), '');
  area_name text;
  is_home_area boolean;
  driver_zip text;
begin
  if target_market is null or not exists (
    select 1 from public.driver_markets dm
    where dm.driver_id = target and dm.market_id = target_market and dm.status <> 'removed'
  ) then
    raise exception 'You can''t choose areas there.';
  end if;
  if whole is null then
    raise exception 'Choose whether to cover the whole area.';
  end if;
  area_name := public.coverage_area_name(target_market);
  is_home_area := target_market = public.driver_home_market(target);
  if cardinality(coalesce(cities, '{}')) + cardinality(coalesce(zips, '{}')) > 2000 then
    raise exception 'Too many places. Choose the whole area instead.';
  end if;
  if radius is not null and radius not in (10, 25, 50, 100) then
    raise exception 'Choose a radius of 10, 25, 50, or 100 miles.';
  end if;

  foreach city_name in array coalesce(cities, '{}') loop
    city_name := btrim(coalesce(city_name, ''));
    select z.city into canonical from public.market_zips z
    where z.market_id = target_market and lower(z.city) = lower(city_name)
    limit 1;
    if canonical is null then
      raise exception 'Choose a city in %.', area_name;
    end if;
    if not canonical = any (clean_cities) then
      clean_cities := array_append(clean_cities, canonical);
    end if;
  end loop;

  foreach zip_code in array coalesce(zips, '{}') loop
    zip_code := btrim(coalesce(zip_code, ''));
    if zip_code !~ '^[0-9]{5}$' or public.market_id_for_zip(zip_code) is distinct from target_market then
      raise exception 'Choose a ZIP code in %.', area_name;
    end if;
    if not zip_code = any (clean_zips) then
      clean_zips := array_append(clean_zips, zip_code);
    end if;
  end loop;

  if origin is not null then
    if origin !~ '^[0-9]{5}$' or public.market_id_for_zip(origin) is distinct from target_market then
      raise exception 'Choose a ZIP code in %.', area_name;
    end if;
    if radius is null then
      raise exception 'Choose a radius of 10, 25, 50, or 100 miles.';
    end if;
  end if;
  if not whole and cardinality(clean_cities) = 0 and cardinality(clean_zips) = 0 and radius is null then
    raise exception 'Choose at least one area you cover.';
  end if;

  if is_home_area then
    insert into public.driver_feed_filters as f (profile_id, whole_market, cities, zips, radius_miles, radius_zip)
    values (target, whole, clean_cities, clean_zips, radius, origin)
    on conflict (profile_id) do update
    set whole_market = excluded.whole_market,
        cities = excluded.cities,
        zips = excluded.zips,
        radius_miles = excluded.radius_miles,
        radius_zip = excluded.radius_zip;
    return;
  end if;

  if radius is not null and origin is null then
    select d.home_zip into driver_zip from public.drivers d where d.profile_id = target;
    if public.market_id_for_zip(driver_zip) is distinct from target_market then
      raise exception 'Choose a ZIP code in % to measure the radius from.', area_name;
    end if;
  end if;
  -- Matching starts from the home row, so make sure one exists. An empty row matches nothing, as before.
  insert into public.driver_feed_filters (profile_id) values (target) on conflict (profile_id) do nothing;
  insert into public.driver_market_coverage (driver_id, market_id, whole_market, cities, zips, radius_miles, radius_zip)
  values (target, target_market, whole, clean_cities, clean_zips, radius, origin)
  on conflict (driver_id, market_id) do update
  set whole_market = excluded.whole_market,
      cities = excluded.cities,
      zips = excluded.zips,
      radius_miles = excluded.radius_miles,
      radius_zip = excluded.radius_zip,
      updated_at = now();
end;
$$;

create function public.save_market_coverage(
  target_market uuid, whole boolean, cities text[], zips text[], radius integer, radius_from_zip text
) returns void language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null or not exists (select 1 from public.drivers where profile_id = uid) then
    raise exception 'sign in required';
  end if;
  if public.account_is_suspended(uid) or exists (
    select 1 from public.drivers d join public.profiles p on p.id = d.profile_id
    where d.profile_id = uid and (d.status = 'removed' or p.blocked or p.deleted_at is not null)
  ) then
    raise exception 'You can''t change your areas right now.';
  end if;
  perform public.apply_market_coverage(uid, target_market, whole, cities, zips, radius, radius_from_zip);
end;
$$;

-- Reads a list of strings from an application payload and refuses anything else.
create function public.coverage_text_list(list jsonb)
returns text[] language plpgsql immutable set search_path = public as $$
begin
  if list is null or jsonb_typeof(list) = 'null' then
    return '{}';
  end if;
  if jsonb_typeof(list) <> 'array' then
    raise exception 'Check the areas you cover and try again.';
  end if;
  if exists (select 1 from jsonb_array_elements(list) item where jsonb_typeof(item) <> 'string') then
    raise exception 'Check the areas you cover and try again.';
  end if;
  return array(select jsonb_array_elements_text(list));
end;
$$;

-- Coverage sent with an application. The market always comes from the home ZIP.
create function public.apply_signup_coverage(target uuid, home_market uuid, coverage jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  radius_text text := coverage ->> 'radius';
begin
  if coalesce(jsonb_typeof(coverage -> 'whole_market'), 'boolean') <> 'boolean'
    or coalesce(jsonb_typeof(coverage -> 'radius'), 'null') not in ('null', 'number')
    or coalesce(jsonb_typeof(coverage -> 'radius_zip'), 'null') not in ('null', 'string')
    or coalesce(jsonb_typeof(coverage -> 'market_id'), 'null') not in ('null', 'string')
    or (radius_text is not null and radius_text not in ('10', '25', '50', '100')) then
    raise exception 'Check the areas you cover and try again.';
  end if;
  if coverage ->> 'market_id' is not null and coverage ->> 'market_id' <> home_market::text then
    raise exception 'The areas you chose don''t match your home ZIP code.';
  end if;
  perform public.apply_market_coverage(
    target, home_market,
    coalesce((coverage ->> 'whole_market')::boolean, false),
    public.coverage_text_list(coverage -> 'cities'),
    public.coverage_text_list(coverage -> 'zips'),
    radius_text::integer,
    coverage ->> 'radius_zip'
  );
end;
$$;

select pg_temp.patch('public.submit_quick_application(jsonb)',
  'if payload ? ''coverage'' then',
  'if jsonb_typeof(payload -> ''coverage'') = ''object''
    and (payload -> ''coverage'') ?| array[''whole_market'', ''market_id''] then
    perform public.apply_signup_coverage(uid, home_market, payload -> ''coverage'');
  elsif payload ? ''coverage'' then');

-- The older functions keep working for the previous app, limited to the home market.
select pg_temp.patch('public.apply_driver_coverage(uuid, text[], text[], integer, text)',
  'public.driver_area_zips(target)', 'public.driver_coverage_zips(target)');
select pg_temp.patch('public.apply_driver_coverage(uuid, text[], text[], integer, text)',
  'where centroids.city ilike city_name', 'where lower(centroids.city) = lower(city_name)');
select pg_temp.patch('public.apply_driver_coverage(uuid, text[], text[], integer, text)',
  'radius_zip = excluded.radius_zip;',
  'radius_zip = excluded.radius_zip,
      whole_market = false;');

select pg_temp.patch('public.save_driver_feed_filters(text[], text[], integer, text[], boolean)',
  'foreach service_name in array coalesce(service_names, ''{}'') loop',
  'if exists (
    select 1 from unnest(clean_cities) chosen(name)
    where not exists (select 1 from public.driver_coverage_zips(uid) z where lower(z.city) = lower(chosen.name))
  ) then
    raise exception ''%'', public.unsupported_area_message(''choose a Georgia city'', ''choose a city in your service area'');
  end if;
  if exists (
    select 1 from unnest(clean_zips) chosen(code)
    where not exists (select 1 from public.driver_coverage_zips(uid) z where z.zip = chosen.code)
  ) then
    raise exception ''%'', public.unsupported_area_message(''Enter a Georgia ZIP code.'', ''Enter a ZIP code in your service area.'');
  end if;
  foreach service_name in array coalesce(service_names, ''{}'') loop');
select pg_temp.patch('public.save_driver_feed_filters(text[], text[], integer, text[], boolean)',
  'vehicle_fit = excluded.vehicle_fit;',
  'vehicle_fit = excluded.vehicle_fit,
      whole_market = false;');

select pg_temp.patch('public.clear_driver_feed_filters()',
  'delete from public.driver_feed_filters where profile_id = auth.uid();',
  'delete from public.driver_feed_filters where profile_id = auth.uid();
  delete from public.driver_market_coverage where driver_id = auth.uid();');

-- ---------------------------------------------------------------- reading

-- [zip, city] pairs for one market, as one value so the row limit does not apply.
create function public.coverage_places(target_market uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_array(z.zip, z.city) order by z.zip), '[]'::jsonb)
  from public.market_zips z where z.market_id = target_market;
$$;

-- The area an applicant may choose from. Null unless that ZIP is recruiting.
create function public.signup_coverage_area(home_zip text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'market_id', m.id, 'name', public.coverage_area_name(m.id), 'state_code', m.state_code,
    'places', public.coverage_places(m.id)
  )
  from public.market_zips z join public.markets m on m.id = z.market_id
  where z.zip = home_zip and m.recruitment_open and auth.uid() is not null;
$$;

-- Each area the signed-in driver can set coverage for, home first.
create function public.my_coverage_areas()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'market_id', m.id,
    'name', public.coverage_area_name(m.id),
    'state_code', m.state_code,
    'is_home', m.id = public.driver_home_market(d.profile_id),
    'status', dm.status,
    'account_status', d.status,
    'home_zip', d.home_zip,
    'saved', case when m.id = public.driver_home_market(d.profile_id) then f.profile_id is not null else c.driver_id is not null end,
    'whole_market', coalesce(case when m.id = public.driver_home_market(d.profile_id) then f.whole_market else c.whole_market end, false),
    'cities', to_jsonb(coalesce(case when m.id = public.driver_home_market(d.profile_id) then f.cities else c.cities end, '{}')),
    'zips', to_jsonb(coalesce(case when m.id = public.driver_home_market(d.profile_id) then f.zips else c.zips end, '{}')),
    'radius_miles', case when m.id = public.driver_home_market(d.profile_id) then f.radius_miles else c.radius_miles end,
    'radius_zip', case when m.id = public.driver_home_market(d.profile_id) then f.radius_zip else c.radius_zip end,
    'places', public.coverage_places(m.id)
  ) order by (m.id = public.driver_home_market(d.profile_id)) desc, m.name), '[]'::jsonb)
  from public.drivers d
  join public.driver_markets dm on dm.driver_id = d.profile_id and dm.status <> 'removed'
  join public.markets m on m.id = dm.market_id
  left join public.driver_feed_filters f on f.profile_id = d.profile_id
  left join public.driver_market_coverage c on c.driver_id = d.profile_id and c.market_id = m.id
  where d.profile_id = auth.uid();
$$;

-- ---------------------------------------------------------------- summaries

create function public.coverage_text(target_market uuid, whole boolean, cities text[], zips text[], radius integer)
returns text language sql stable security definer set search_path = public as $$
  select case
    when whole then 'All of ' || public.coverage_area_name(target_market)
    when radius is not null and listed.places = '' then 'Within ' || radius || ' mi'
    when radius is not null then listed.places || ' +' || radius || ' mi'
    else listed.places
  end
  from (
    select coalesce(string_agg(btrim(place), ', ' order by btrim(place)), '') as places
    from unnest(coalesce(cities, '{}') || coalesce(zips, '{}')) place
    where btrim(place) <> ''
  ) listed;
$$;

-- Null when the original summary already describes this driver.
create function public.market_coverage_summary(target uuid)
returns text language plpgsql stable security definer set search_path = public as $$
declare
  home uuid;
  home_text text;
  other_text text;
  f public.driver_feed_filters%rowtype;
begin
  select * into f from public.driver_feed_filters where profile_id = target;
  if not found then
    return null;
  end if;
  if not f.whole_market and not exists (select 1 from public.driver_market_coverage c where c.driver_id = target) then
    return null;
  end if;
  home := public.driver_home_market(target);
  home_text := public.coverage_text(home, f.whole_market, f.cities, f.zips, f.radius_miles);
  select string_agg(
    case when c.whole_market then '' else public.coverage_area_name(c.market_id) || ': ' end
      || public.coverage_text(c.market_id, c.whole_market, c.cities, c.zips, c.radius_miles),
    '; ' order by m.name)
  into other_text
  from public.driver_market_coverage c
  join public.driver_markets dm on dm.driver_id = c.driver_id and dm.market_id = c.market_id and dm.status <> 'removed'
  join public.markets m on m.id = c.market_id
  where c.driver_id = target;
  if other_text is null then
    return case when f.whole_market then home_text end;
  end if;
  if home_text = '' then
    return other_text;
  end if;
  return case when f.whole_market then '' else public.coverage_area_name(home) || ': ' end || home_text || '; ' || other_text;
end;
$$;

select pg_temp.patch('public.coverage_summary(uuid)',
  'select string_agg(place, '', '' order by place) into places',
  'places := public.market_coverage_summary(target);
  if places is not null then
    return places;
  end if;
  select string_agg(place, '', '' order by place) into places');

-- Summaries that need the new coverage fields. Other drivers keep the summary the app builds.
create function public.coverage_summaries(target uuid default null)
returns table (driver_id uuid, summary text) language sql stable security definer set search_path = public as $$
  select f.profile_id, s.summary
  from public.driver_feed_filters f
  cross join lateral (select public.market_coverage_summary(f.profile_id) as summary) s
  where (target is null or f.profile_id = target)
    and (f.whole_market or exists (select 1 from public.driver_market_coverage c where c.driver_id = f.profile_id))
    and (f.profile_id = auth.uid() or (public.is_admin() and public.test_lane_matches(public.profile_is_test(f.profile_id))))
    and s.summary is not null;
$$;

-- ---------------------------------------------------------------- suspended accounts

-- driver_browse_jobs and driver_is_eligible_for_job already refuse suspended accounts.
select pg_temp.patch('public.driver_job_feed()',
  'if uid is null then',
  'if uid is null or public.account_is_suspended(uid) then');
select pg_temp.patch('public.notify_drivers_of_open_job(public.jobs)',
  'and public.coverage_matches(d.profile_id, job_row.pickup_area)',
  'and public.coverage_matches(d.profile_id, job_row.pickup_area)
      and not public.account_is_suspended(d.profile_id)');
select pg_temp.patch('public.transactional_job_drivers(uuid)',
  'and public.coverage_matches(d.profile_id, j.pickup_area)',
  'and public.coverage_matches(d.profile_id, j.pickup_area)
    and not public.account_is_suspended(d.profile_id)');

-- ---------------------------------------------------------------- grants

revoke all on function
  public.coverage_area_name(uuid), public.driver_coverage_zips(uuid),
  public.market_coverage_match(uuid, text, boolean),
  public.apply_market_coverage(uuid, uuid, boolean, text[], text[], integer, text),
  public.save_market_coverage(uuid, boolean, text[], text[], integer, text),
  public.coverage_text_list(jsonb), public.apply_signup_coverage(uuid, uuid, jsonb),
  public.coverage_places(uuid), public.signup_coverage_area(text), public.my_coverage_areas(),
  public.coverage_text(uuid, boolean, text[], text[], integer), public.market_coverage_summary(uuid),
  public.coverage_summaries(uuid)
from public, anon, authenticated, service_role;

grant execute on function
  public.save_market_coverage(uuid, boolean, text[], text[], integer, text),
  public.signup_coverage_area(text), public.my_coverage_areas(), public.coverage_summaries(uuid)
to authenticated;

drop function pg_temp.patch(regprocedure, text, text);
