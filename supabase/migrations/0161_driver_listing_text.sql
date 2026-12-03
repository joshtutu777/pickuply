-- Eligible drivers can read the item description, instructions, and materials
-- before assignment. Phone numbers, email addresses, street addresses, gate
-- codes, and unit numbers are removed in the database. Exact addresses,
-- names, phone, email, and access notes stay out of the feed.

create or replace function public.redact_listing_text(value text)
returns text
language plpgsql
immutable
as $$
declare
  cleaned text := coalesce(value, '');
begin
  cleaned := regexp_replace(cleaned, '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '[private details removed]', 'gi');
  cleaned := regexp_replace(cleaned, '(\+?1[[:space:].-]*)?\(?[0-9]{3}\)?[[:space:].-]*[0-9]{3}[[:space:].-]*[0-9]{4}', '[private details removed]', 'g');
  cleaned := regexp_replace(
    cleaned,
    '(^|[^0-9])([0-9]{3}[-.[:space:]][0-9]{4})([^0-9]|$)',
    '\1[private details removed]\3',
    'g'
  );
  cleaned := regexp_replace(
    cleaned,
    '([0-9]{1,6}[[:space:]]+[A-Za-z0-9.''#-]+(?:[[:space:]]+[A-Za-z0-9.''#-]+){0,3}[[:space:]]+(?:Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Boulevard|Blvd|Lane|Ln|Court|Ct|Way|Parkway|Pkwy|Circle|Cir|Trail|Trl|Place|Pl|Highway|Hwy)\.?)([^[:alnum:]]|$)',
    '[private details removed]\2',
    'gi'
  );
  cleaned := regexp_replace(
    cleaned,
    '(^|[^[:alnum:]])((?:gate|door|entry|access)[[:space:]]+code[[:space:]]*[:#-]?[[:space:]]*[A-Za-z0-9-]{2,})([^[:alnum:]]|$)',
    '\1[private details removed]\3',
    'gi'
  );
  cleaned := regexp_replace(
    cleaned,
    '(^|[^[:alnum:]])((?:apt|apartment|unit|suite|ste)\.?[[:space:]]*#?[[:space:]]*[0-9][A-Za-z0-9-]{0,7})([^[:alnum:]]|$)',
    '\1[private details removed]\3',
    'gi'
  );
  cleaned := btrim(regexp_replace(cleaned, '[[:space:]]+', ' ', 'g'));
  if cleaned = '' then
    return null;
  end if;
  return cleaned;
end;
$$;

create or replace function public.listing_special_items(value jsonb)
returns text
language sql
immutable
as $$
  select public.redact_listing_text(
    case jsonb_typeof(value)
      when 'array' then (
        select string_agg(item, ', ')
        from jsonb_array_elements_text(value) as item
      )
      when 'string' then value #>> '{}'
      else null
    end
  );
$$;

revoke all on function public.redact_listing_text(text) from public, anon, authenticated, service_role;
revoke all on function public.listing_special_items(jsonb) from public, anon, authenticated, service_role;

-- The return columns change, so the old functions have to be dropped first.
-- Drop the callers before the browse function. A SQL function does not always
-- record a dependency that CASCADE can follow.
drop function if exists public.driver_matched_feed();
drop function if exists public.driver_georgia_page(integer, integer, text, text, integer, text, boolean);
drop function if exists public.driver_georgia_count(text, integer, text, boolean);
drop function if exists public.driver_browse_jobs() cascade;
drop function if exists public.driver_job_feed();

create function public.driver_browse_jobs()
returns table (
  id uuid,
  service public.job_service,
  pieces integer,
  size public.item_size,
  pickup_area text,
  dropoff_area text,
  distance_miles numeric,
  stairs_pickup integer,
  stairs_dropoff integer,
  elevator boolean,
  help_loading boolean,
  preferred_date text,
  time_window public.time_window,
  pricing_method public.pricing_method,
  offer_cents integer,
  budget_min_cents integer,
  budget_max_cents integer,
  driver_pay_cents integer,
  quote_expires_at timestamptz,
  junk_load_size public.junk_load_size,
  service_level public.service_level,
  required_vehicle public.vehicle_type,
  created_at timestamptz,
  miles_from_you numeric,
  date_group text,
  matched boolean,
  item_description text,
  item_notes text,
  listing_materials text,
  special_items text
)
language plpgsql
stable
security definer
set search_path = public
as $$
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
$$;

create function public.driver_matched_feed()
returns table (
  id uuid,
  service public.job_service,
  pieces integer,
  size public.item_size,
  pickup_area text,
  dropoff_area text,
  distance_miles numeric,
  stairs_pickup integer,
  stairs_dropoff integer,
  elevator boolean,
  help_loading boolean,
  preferred_date text,
  time_window public.time_window,
  pricing_method public.pricing_method,
  offer_cents integer,
  budget_min_cents integer,
  budget_max_cents integer,
  driver_pay_cents integer,
  quote_expires_at timestamptz,
  junk_load_size public.junk_load_size,
  service_level public.service_level,
  required_vehicle public.vehicle_type,
  created_at timestamptz,
  miles_from_you numeric,
  date_group text,
  item_description text,
  item_notes text,
  listing_materials text,
  special_items text
)
language sql
stable
security definer
set search_path = public
as $$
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
    rows.date_group,
    rows.item_description,
    rows.item_notes,
    rows.listing_materials,
    rows.special_items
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
$$;

create function public.driver_georgia_page(
  p_limit integer default 20,
  p_offset integer default 0,
  p_sort text default 'nearest',
  p_service text default null,
  p_max_miles integer default null,
  p_date text default 'any',
  p_vehicle_fit boolean default false
)
returns table (
  id uuid,
  service public.job_service,
  pieces integer,
  size public.item_size,
  pickup_area text,
  dropoff_area text,
  distance_miles numeric,
  stairs_pickup integer,
  stairs_dropoff integer,
  elevator boolean,
  help_loading boolean,
  preferred_date text,
  time_window public.time_window,
  pricing_method public.pricing_method,
  offer_cents integer,
  budget_min_cents integer,
  budget_max_cents integer,
  driver_pay_cents integer,
  quote_expires_at timestamptz,
  junk_load_size public.junk_load_size,
  service_level public.service_level,
  required_vehicle public.vehicle_type,
  created_at timestamptz,
  miles_from_you numeric,
  date_group text,
  item_description text,
  item_notes text,
  listing_materials text,
  special_items text
)
language plpgsql
stable
security definer
set search_path = public
as $$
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
    rows.date_group,
    rows.item_description,
    rows.item_notes,
    rows.listing_materials,
    rows.special_items
  from public.driver_browse_jobs() as rows
  where not rows.matched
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
$$;

create function public.driver_georgia_count(
  p_service text default null,
  p_max_miles integer default null,
  p_date text default 'any',
  p_vehicle_fit boolean default false
)
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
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
    where not rows.matched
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
$$;

create function public.driver_job_feed()
returns table (
  id uuid,
  service public.job_service,
  pieces integer,
  size public.item_size,
  pickup_area text,
  dropoff_area text,
  distance_miles numeric,
  stairs_pickup integer,
  stairs_dropoff integer,
  elevator boolean,
  help_loading boolean,
  preferred_date text,
  time_window public.time_window,
  pricing_method public.pricing_method,
  offer_cents integer,
  budget_min_cents integer,
  budget_max_cents integer,
  driver_pay_cents integer,
  quote_expires_at timestamptz,
  junk_load_size public.junk_load_size,
  service_level public.service_level,
  required_vehicle public.vehicle_type,
  created_at timestamptz,
  miles_from_you numeric,
  item_description text,
  item_notes text,
  listing_materials text,
  special_items text
)
language plpgsql
stable
security definer
set search_path = public
as $$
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
$$;

revoke all on function public.driver_browse_jobs() from public, anon, authenticated, service_role;
grant execute on function public.driver_browse_jobs() to authenticated;

revoke all on function public.driver_matched_feed() from public, anon, service_role;
grant execute on function public.driver_matched_feed() to authenticated;

revoke all on function public.driver_georgia_page(integer, integer, text, text, integer, text, boolean)
  from public, anon, service_role;
grant execute on function public.driver_georgia_page(integer, integer, text, text, integer, text, boolean)
  to authenticated;

revoke all on function public.driver_georgia_count(text, integer, text, boolean)
  from public, anon, service_role;
grant execute on function public.driver_georgia_count(text, integer, text, boolean)
  to authenticated;

revoke all on function public.driver_job_feed() from public, anon, service_role;
grant execute on function public.driver_job_feed() to authenticated;

create or replace function public.listing_text_ready()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select position(
    'item_description' in pg_get_function_result('public.driver_job_feed()'::regprocedure)
  ) > 0
  and position(
    'redact_listing_text(j.description)' in pg_get_functiondef('public.driver_job_feed()'::regprocedure)
  ) > 0;
$$;

revoke all on function public.listing_text_ready() from public, anon, authenticated;
grant execute on function public.listing_text_ready() to service_role;

notify pgrst, 'reload schema';
