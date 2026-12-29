-- Undoes 0194_driver_coverage. Run inside a transaction, newest rollback first.
-- Roll the app back first: the newer app calls the functions dropped here.
-- Whole-area and additional-market coverage are removed. A driver whose only
-- choice was the whole area gets the standard 25-mile radius back.
-- Changed functions are restored by reversing only the 0194 edits, so changes
-- from earlier migrations in the same functions survive.

create function pg_temp.unpatch(fn regprocedure, find text, replacement text)
returns void language plpgsql as $$
declare
  src text := replace(pg_get_functiondef(fn), chr(13), '');
  needle text := replace(find, chr(13), '');
begin
  if position(needle in src) = 0 then
    raise exception 'rollback target not found in %: %', fn, needle;
  end if;
  execute replace(src, needle, replacement);
end;
$$;

select pg_temp.unpatch('public.transactional_job_drivers(uuid)',
  'and public.coverage_matches(d.profile_id, j.pickup_area)
    and not public.account_is_suspended(d.profile_id)',
  'and public.coverage_matches(d.profile_id, j.pickup_area)');
select pg_temp.unpatch('public.notify_drivers_of_open_job(public.jobs)',
  'and public.coverage_matches(d.profile_id, job_row.pickup_area)
      and not public.account_is_suspended(d.profile_id)',
  'and public.coverage_matches(d.profile_id, job_row.pickup_area)');
select pg_temp.unpatch('public.driver_job_feed()',
  'if uid is null or public.account_is_suspended(uid) then',
  'if uid is null then');
select pg_temp.unpatch('public.coverage_summary(uuid)',
  'places := public.market_coverage_summary(target);
  if places is not null then
    return places;
  end if;
  select string_agg(place, '', '' order by place) into places',
  'select string_agg(place, '', '' order by place) into places');
select pg_temp.unpatch('public.clear_driver_feed_filters()',
  'delete from public.driver_feed_filters where profile_id = auth.uid();
  delete from public.driver_market_coverage where driver_id = auth.uid();',
  'delete from public.driver_feed_filters where profile_id = auth.uid();');
select pg_temp.unpatch('public.save_driver_feed_filters(text[], text[], integer, text[], boolean)',
  'vehicle_fit = excluded.vehicle_fit,
      whole_market = false;',
  'vehicle_fit = excluded.vehicle_fit;');
select pg_temp.unpatch('public.save_driver_feed_filters(text[], text[], integer, text[], boolean)',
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
  foreach service_name in array coalesce(service_names, ''{}'') loop',
  'foreach service_name in array coalesce(service_names, ''{}'') loop');
select pg_temp.unpatch('public.apply_driver_coverage(uuid, text[], text[], integer, text)',
  'radius_zip = excluded.radius_zip,
      whole_market = false;',
  'radius_zip = excluded.radius_zip;');
select pg_temp.unpatch('public.apply_driver_coverage(uuid, text[], text[], integer, text)',
  'where lower(centroids.city) = lower(city_name)',
  'where centroids.city ilike city_name');
select pg_temp.unpatch('public.apply_driver_coverage(uuid, text[], text[], integer, text)',
  'public.driver_coverage_zips(target)',
  'public.driver_area_zips(target)');
select pg_temp.unpatch('public.submit_quick_application(jsonb)',
  'if jsonb_typeof(payload -> ''coverage'') = ''object''
    and (payload -> ''coverage'') ?| array[''whole_market'', ''market_id''] then
    perform public.apply_signup_coverage(uid, home_market, payload -> ''coverage'');
  elsif payload ? ''coverage'' then',
  'if payload ? ''coverage'' then');
select pg_temp.unpatch('public.coverage_matches(uuid, text)',
  'scoped := public.market_coverage_match(driver, pickup_area, filt.whole_market);
  if scoped is not null then
    return scoped;
  end if;
  select city into pickup_city from public.market_zips where zip = pickup_zip;',
  'select city into pickup_city from public.market_zips where zip = pickup_zip;');
select pg_temp.unpatch('public.coverage_matches(uuid, text)',
  'miles numeric;
  scoped boolean;',
  'miles numeric;');

drop function pg_temp.unpatch(regprocedure, text, text);

update public.driver_feed_filters set radius_miles = 25
where whole_market and cardinality(cities) = 0 and cardinality(zips) = 0 and radius_miles is null;

drop function
  public.coverage_summaries(uuid), public.market_coverage_summary(uuid),
  public.coverage_text(uuid, boolean, text[], text[], integer),
  public.my_coverage_areas(), public.signup_coverage_area(text), public.coverage_places(uuid),
  public.apply_signup_coverage(uuid, uuid, jsonb), public.coverage_text_list(jsonb),
  public.save_market_coverage(uuid, boolean, text[], text[], integer, text),
  public.apply_market_coverage(uuid, uuid, boolean, text[], text[], integer, text),
  public.market_coverage_match(uuid, text, boolean),
  public.driver_coverage_zips(uuid), public.coverage_area_name(uuid);
drop table public.driver_market_coverage;
alter table public.driver_feed_filters drop column whole_market;
