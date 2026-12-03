-- Rollback for 0161 only. Run this only to restore the driver feeds from before that migration.
-- It does not drop tables, edit bookings, or roll back any other migration.
begin;
drop function if exists public.listing_text_ready();
drop function if exists public.listing_special_items(jsonb);
drop function if exists public.redact_listing_text(text);
drop function if exists public.driver_matched_feed();
drop function if exists public.driver_georgia_page(integer, integer, text, text, integer, text, boolean);
drop function if exists public.driver_georgia_count(text, integer, text, boolean);
drop function if exists public.driver_browse_jobs() cascade;
drop function if exists public.driver_job_feed();
CREATE OR REPLACE FUNCTION public.driver_browse_jobs()
 RETURNS TABLE(id uuid, service job_service, pieces integer, size item_size, pickup_area text, dropoff_area text, distance_miles numeric, stairs_pickup integer, stairs_dropoff integer, elevator boolean, help_loading boolean, preferred_date text, time_window time_window, pricing_method pricing_method, offer_cents integer, budget_min_cents integer, budget_max_cents integer, driver_pay_cents integer, quote_expires_at timestamp with time zone, junk_load_size junk_load_size, service_level service_level, required_vehicle vehicle_type, created_at timestamp with time zone, miles_from_you numeric, date_group text, matched boolean)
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
    public.coverage_matches(uid, j.pickup_area)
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
$function$
;
CREATE OR REPLACE FUNCTION public.driver_georgia_count(p_service text DEFAULT NULL::text, p_max_miles integer DEFAULT NULL::integer, p_date text DEFAULT 'any'::text, p_vehicle_fit boolean DEFAULT false)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  service_name text := case
    when p_service in ('delivery', 'free_item', 'junk', 'construction') then p_service
    else null
  end;
  miles_cap integer := case when p_max_miles in (10, 25, 50, 100) then p_max_miles else null end;
  date_key text := case when p_date in ('today', 'tomorrow', 'week') then p_date else 'any' end;
  uid uuid := auth.uid();
begin
  return (
    select count(*)::integer
    from public.driver_browse_jobs() as rows
    where true
      and (service_name is null or rows.service = service_name::public.job_service)
      and (miles_cap is null or rows.miles_from_you <= miles_cap)
      and (
        date_key = 'any'
        or (date_key = 'today' and rows.date_group = 'today')
        or (date_key = 'tomorrow' and rows.date_group = 'tomorrow')
        or (date_key = 'week' and rows.date_group in ('today', 'tomorrow', 'later_week'))
      )
      and (
        not coalesce(p_vehicle_fit, false)
        or rows.required_vehicle is null
        or exists (
          select 1 from public.vehicles
          where vehicles.driver_id = uid
            and vehicles.approved
            and vehicles.type = rows.required_vehicle
        )
      )
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION public.driver_georgia_page(p_limit integer DEFAULT 20, p_offset integer DEFAULT 0, p_sort text DEFAULT 'nearest'::text, p_service text DEFAULT NULL::text, p_max_miles integer DEFAULT NULL::integer, p_date text DEFAULT 'any'::text, p_vehicle_fit boolean DEFAULT false)
 RETURNS TABLE(id uuid, service job_service, pieces integer, size item_size, pickup_area text, dropoff_area text, distance_miles numeric, stairs_pickup integer, stairs_dropoff integer, elevator boolean, help_loading boolean, preferred_date text, time_window time_window, pricing_method pricing_method, offer_cents integer, budget_min_cents integer, budget_max_cents integer, driver_pay_cents integer, quote_expires_at timestamp with time zone, junk_load_size junk_load_size, service_level service_level, required_vehicle vehicle_type, created_at timestamp with time zone, miles_from_you numeric, date_group text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  sort_key text := case
    when p_sort in ('nearest', 'newest', 'pay', 'soonest', 'farthest') then p_sort
    else 'nearest'
  end;
  service_name text := case
    when p_service in ('delivery', 'free_item', 'junk', 'construction') then p_service
    else null
  end;
  miles_cap integer := case when p_max_miles in (10, 25, 50, 100) then p_max_miles else null end;
  date_key text := case when p_date in ('today', 'tomorrow', 'week') then p_date else 'any' end;
  row_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  row_offset integer := greatest(coalesce(p_offset, 0), 0);
  uid uuid := auth.uid();
begin
  return query
  select
    rows.id,
    rows.service,
    rows.pieces,
    rows.size,
    rows.pickup_area,
    rows.dropoff_area,
    rows.distance_miles,
    rows.stairs_pickup,
    rows.stairs_dropoff,
    rows.elevator,
    rows.help_loading,
    rows.preferred_date,
    rows.time_window,
    rows.pricing_method,
    rows.offer_cents,
    rows.budget_min_cents,
    rows.budget_max_cents,
    rows.driver_pay_cents,
    rows.quote_expires_at,
    rows.junk_load_size,
    rows.service_level,
    rows.required_vehicle,
    rows.created_at,
    rows.miles_from_you,
    rows.date_group
  from public.driver_browse_jobs() as rows
  where true
    and (service_name is null or rows.service = service_name::public.job_service)
    and (miles_cap is null or rows.miles_from_you <= miles_cap)
    and (
      date_key = 'any'
      or (date_key = 'today' and rows.date_group = 'today')
      or (date_key = 'tomorrow' and rows.date_group = 'tomorrow')
      or (date_key = 'week' and rows.date_group in ('today', 'tomorrow', 'later_week'))
    )
    and (
      not coalesce(p_vehicle_fit, false)
      or rows.required_vehicle is null
      or exists (
        select 1 from public.vehicles
        where vehicles.driver_id = uid
          and vehicles.approved
          and vehicles.type = rows.required_vehicle
      )
    )
  order by
    case when sort_key = 'farthest' then rows.miles_from_you end desc nulls last,
    case when sort_key = 'nearest' then rows.miles_from_you end asc nulls last,
    case when sort_key = 'newest' then rows.created_at end desc nulls last,
    case when sort_key = 'pay' then coalesce(rows.offer_cents, rows.budget_max_cents, rows.driver_pay_cents) end desc nulls last,
    case when sort_key = 'soonest' then
      case rows.date_group
        when 'today' then 0
        when 'tomorrow' then 1
        when 'later_week' then 2
        else 3
      end
    end asc nulls last,
    case when sort_key = 'soonest' then rows.preferred_date end asc nulls last,
    rows.created_at desc,
    rows.id
  limit row_limit
  offset row_offset;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.driver_job_feed()
 RETURNS TABLE(id uuid, service job_service, pieces integer, size item_size, pickup_area text, dropoff_area text, distance_miles numeric, stairs_pickup integer, stairs_dropoff integer, elevator boolean, help_loading boolean, preferred_date text, time_window time_window, pricing_method pricing_method, offer_cents integer, budget_min_cents integer, budget_max_cents integer, driver_pay_cents integer, quote_expires_at timestamp with time zone, junk_load_size junk_load_size, service_level service_level, required_vehicle vehicle_type, created_at timestamp with time zone, miles_from_you numeric)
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
    public.driver_home_miles(uid, j.pickup_area)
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
$function$
;
CREATE OR REPLACE FUNCTION public.driver_matched_feed()
 RETURNS TABLE(id uuid, service job_service, pieces integer, size item_size, pickup_area text, dropoff_area text, distance_miles numeric, stairs_pickup integer, stairs_dropoff integer, elevator boolean, help_loading boolean, preferred_date text, time_window time_window, pricing_method pricing_method, offer_cents integer, budget_min_cents integer, budget_max_cents integer, driver_pay_cents integer, quote_expires_at timestamp with time zone, junk_load_size junk_load_size, service_level service_level, required_vehicle vehicle_type, created_at timestamp with time zone, miles_from_you numeric, date_group text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select
    rows.id,
    rows.service,
    rows.pieces,
    rows.size,
    rows.pickup_area,
    rows.dropoff_area,
    rows.distance_miles,
    rows.stairs_pickup,
    rows.stairs_dropoff,
    rows.elevator,
    rows.help_loading,
    rows.preferred_date,
    rows.time_window,
    rows.pricing_method,
    rows.offer_cents,
    rows.budget_min_cents,
    rows.budget_max_cents,
    rows.driver_pay_cents,
    rows.quote_expires_at,
    rows.junk_load_size,
    rows.service_level,
    rows.required_vehicle,
    rows.created_at,
    rows.miles_from_you,
    rows.date_group
  from public.driver_browse_jobs() as rows
  where rows.matched
  order by
    case rows.date_group
      when 'today' then 0
      when 'tomorrow' then 1
      when 'later_week' then 2
      else 3
    end,
    rows.miles_from_you asc nulls last,
    rows.created_at desc,
    rows.id;
$function$
;
revoke all on function public.driver_browse_jobs() from public, anon, service_role;
revoke all on function public.driver_matched_feed() from public, anon, service_role;
revoke all on function public.driver_georgia_page(integer, integer, text, text, integer, text, boolean) from public, anon, service_role;
revoke all on function public.driver_georgia_count(text, integer, text, boolean) from public, anon, service_role;
revoke all on function public.driver_job_feed() from public, anon, service_role;
grant execute on function public.driver_browse_jobs() to authenticated;
grant execute on function public.driver_matched_feed() to authenticated;
grant execute on function public.driver_georgia_page(integer, integer, text, text, integer, text, boolean) to authenticated;
grant execute on function public.driver_georgia_count(text, integer, text, boolean) to authenticated;
grant execute on function public.driver_job_feed() to authenticated;
delete from supabase_migrations.schema_migrations where version = '0161';
notify pgrst, 'reload schema';
commit;
