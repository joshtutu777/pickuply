-- A rounded zero is not a reliable trip distance.
-- The same ZIP on both ends is a centroid collision, not a measured trip.
-- Verified street coordinates that are actually apart still store a distance.
-- Apply this file only after the owner approves it.

create or replace function public.set_job_trip_miles(job_id uuid, miles numeric, source text)
returns void
language plpgsql
security definer
set search_path = public
as $$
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
$$;

revoke all on function public.set_job_trip_miles(uuid, numeric, text) from public, anon;
grant execute on function public.set_job_trip_miles(uuid, numeric, text) to authenticated;

create or replace function public.reliable_trip_miles_ready()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'set_job_trip_miles'
      and pg_get_function_identity_arguments(p.oid) = 'job_id uuid, miles numeric, source text'
      and pg_get_functiondef(p.oid) like '%stored := null%'
      and pg_get_functiondef(p.oid) like '%pickup_zip%'
  );
$$;

revoke all on function public.reliable_trip_miles_ready() from public, anon, authenticated;
grant execute on function public.reliable_trip_miles_ready() to service_role;
