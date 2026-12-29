-- Mandatory market on new jobs, and market isolation for discovery, offers,
-- assignments, checkout, and driver notifications.
-- Existing functions are patched in place so every current rule is kept.

-- Edits one installed function. The migration stops if the expected text is missing.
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

-- While Georgia is the only open market, keep the wording the current app recognizes.
create function public.unsupported_area_message(legacy_message text, message text)
returns text language sql stable security definer set search_path = public as $$
  select case
    when exists (
      select 1 from public.markets
      where not legacy_operating and (recruitment_open or requests_open)
    ) then message
    else legacy_message
  end;
$$;

-- Catch anything created between the backfill and this migration.
-- The check and the call are separate statements because the backfill alters these tables.
-- The lock sits inside the block because the Supabase CLI rejects a bare LOCK TABLE.
do $$
begin
  lock table public.jobs, public.drivers in share row exclusive mode;
  if exists (select 1 from public.drivers d where not exists (select 1 from public.driver_markets dm where dm.driver_id = d.profile_id))
    or exists (select 1 from public.jobs where market_id is null and not market_review_needed) then
    perform public.backfill_legacy_market();
  end if;
end;
$$;

-- ---------------------------------------------------------------- jobs

create function public.guard_job_market()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  pickup_zip text := public.area_zip(new.pickup_area);
  dropoff_zip text := public.area_zip(new.dropoff_area);
  pickup_market uuid := public.market_id_for_zip(public.area_zip(new.pickup_area));
  dropoff_market uuid := public.market_id_for_zip(public.area_zip(new.dropoff_area));
  market_row public.markets%rowtype;
  unsupported text := public.unsupported_area_message(
    'Pickuply currently serves Georgia ZIP codes only.', 'Pickuply does not serve that ZIP code.'
  );
begin
  if tg_op = 'UPDATE' then
    if new.market_id is distinct from old.market_id then
      raise exception 'the market on a saved job cannot change';
    end if;
    new.market_review_needed := old.market_review_needed;
    if new.pickup_area is not distinct from old.pickup_area
      and new.dropoff_area is not distinct from old.dropoff_area then
      return new;
    end if;
    if (pickup_zip is not null and pickup_market is null)
      or (dropoff_zip is not null and dropoff_market is null) then
      raise exception '%', unsupported;
    end if;
    if pickup_market is not null and pickup_market <> public.job_access_market(old.market_id) then
      raise exception 'the market on a saved job cannot change';
    end if;
    if dropoff_market is not null and dropoff_market <> public.job_access_market(old.market_id) then
      raise exception 'Pickup and drop-off must be in the same service area.';
    end if;
    return new;
  end if;

  if pickup_zip is null then
    raise exception 'Enter a pickup ZIP code so we can find your service area.';
  end if;
  if pickup_market is null then
    raise exception '%', unsupported;
  end if;
  if new.market_id is not null and new.market_id <> pickup_market then
    raise exception 'the market does not match the pickup ZIP';
  end if;
  select * into market_row from public.markets where id = pickup_market;
  if not market_row.requests_open then
    raise exception 'Pickuply is not taking requests in that area yet.';
  end if;
  if nullif(btrim(coalesce(new.dropoff_area, '')), '') is not null then
    if dropoff_zip is null then
      raise exception 'Enter a drop-off ZIP code so we can check your service area.';
    end if;
    if dropoff_market is null then
      raise exception '%', unsupported;
    end if;
    if dropoff_market <> pickup_market then
      raise exception 'Pickup and drop-off must be in the same service area.';
    end if;
  end if;

  if new.assigned_driver_id is not null and not public.is_migration_session()
    and (not public.market_accepts_paid_bookings(pickup_market)
      or not public.driver_can_work_market(new.assigned_driver_id, pickup_market)) then
    raise exception 'that driver is not available';
  end if;

  new.market_id := pickup_market;
  new.market_review_needed := false;
  return new;
end;
$$;

drop trigger jobs_georgia_zip on public.jobs;
-- Named to run before jobs_booking_window, which needs the market.
create trigger jobs_b_market before insert or update on public.jobs
  for each row execute function public.guard_job_market();

-- A full street address cannot point at a different market than the job.
create function public.guard_job_private_market()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  job_market uuid;
  pickup_market uuid := public.market_id_for_zip(public.address_zip(new.pickup_address));
  dropoff_market uuid := public.market_id_for_zip(public.address_zip(new.dropoff_address));
begin
  select public.job_access_market(market_id) into job_market from public.jobs where id = new.job_id;
  if pickup_market is not null and pickup_market <> job_market
    and (tg_op = 'INSERT' or new.pickup_address is distinct from old.pickup_address) then
    raise exception 'the market does not match the pickup ZIP';
  end if;
  if dropoff_market is not null and dropoff_market <> job_market
    and (tg_op = 'INSERT' or new.dropoff_address is distinct from old.dropoff_address) then
    raise exception 'Pickup and drop-off must be in the same service area.';
  end if;
  return new;
end;
$$;

create trigger job_private_market before insert or update of pickup_address, dropoff_address on public.job_private
  for each row execute function public.guard_job_private_market();

-- ---------------------------------------------------------------- membership

-- Uploads reuse one file name, so the stored file version is part of the reference.
create function public.driver_file_version(path text)
returns text language sql stable security definer set search_path = public as $$
  select coalesce((
    select '|' || coalesce(o.metadata->>'eTag', o.version, '')
    from storage.objects o
    where o.bucket_id = 'driver-docs' and o.name = path
    order by o.updated_at desc nulls last
    limit 1
  ), '');
$$;

-- The stored reference for a credential that reuses an existing upload.
create function public.driver_document_ref(driver uuid, wanted text)
returns text language sql stable security definer set search_path = public as $$
  select case wanted
    when 'license' then (select nullif(license_url, '') || '|' || coalesce(license_expires::text, '') || public.driver_file_version(license_url) from public.drivers where profile_id = driver)
    when 'insurance' then (select nullif(insurance_url, '') || '|' || coalesce(insurance_expires::text, '') || public.driver_file_version(insurance_url) from public.drivers where profile_id = driver)
    when 'vehicle' then (
      select string_agg(id::text || ':' || type::text, ',' order by id) from public.vehicles where driver_id = driver
    )
  end;
$$;

create function public.driver_market_credentials_ok(driver uuid, target_market uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select case
    when m.legacy_operating then true
    else exists (
        select 1 from public.market_document_requirements r where r.market_id = m.id and r.required
      )
      and not exists (
        select 1
        from public.market_document_requirements r
        left join public.driver_market_credentials c
          on c.driver_id = driver and c.market_id = r.market_id and c.requirement = r.requirement
        where r.market_id = m.id
          and r.required
          and not coalesce(
            c.status = 'approved'
            and ((c.expires_on is null and not r.needs_expiration) or c.expires_on >= public.market_today(m.id))
            and (
              r.requirement not in ('license', 'insurance', 'vehicle')
              or c.document_ref = public.driver_document_ref(driver, r.requirement)
            ),
            false
          )
      )
  end
  from public.markets m where m.id = target_market;
$$;

-- Callers keep their own account checks. These only narrow access by market.
create function public.driver_can_browse_market(driver uuid, target_market uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.driver_markets dm
    where dm.driver_id = driver
      and dm.market_id = public.job_access_market(target_market)
      and (dm.status in ('follows_account', 'approved') or (dm.status = 'pending' and dm.is_home))
  );
$$;

create function public.driver_can_work_market(driver uuid, target_market uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.driver_markets dm
    where dm.driver_id = driver
      and dm.market_id = public.job_access_market(target_market)
      and (
        dm.status = 'follows_account'
        or (dm.status = 'approved' and public.driver_market_credentials_ok(driver, dm.market_id))
      )
  );
$$;

create function public.guard_driver_market()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'follows_account' and new.market_id is distinct from public.legacy_market_id() then
    raise exception 'this market needs its own driver approval';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger driver_markets_guard before insert or update on public.driver_markets
  for each row execute function public.guard_driver_market();

-- home_market_id is derived here. A value sent by the caller is ignored.
create function public.prepare_driver_market_home()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  zip_market uuid := public.market_id_for_zip(new.home_zip);
  applying boolean := coalesce(current_setting('pickuply.driver_application', true), '') = 'yes';
begin
  if tg_op = 'INSERT' then
    new.home_market_id := zip_market;
    new.location_review_needed := zip_market is null;
    if zip_market is not null
      and not public.is_migration_session()
      and not (select recruitment_open from public.markets where id = zip_market) then
      raise exception 'Pickuply is not recruiting drivers in that area yet.';
    end if;
    if zip_market is null
      and not public.is_migration_session()
      and not (select recruitment_open from public.markets where id = public.legacy_market_id()) then
      raise exception 'Pickuply is not recruiting drivers in that area yet.';
    end if;
    return new;
  end if;

  new.home_market_id := old.home_market_id;
  new.location_review_needed := old.location_review_needed;
  if applying and new.status = 'pending_review' and not public.is_migration_session()
    and not (select recruitment_open from public.markets where id = coalesce(zip_market, public.legacy_market_id())) then
    raise exception 'Pickuply is not recruiting drivers in that area yet.';
  end if;
  if applying and zip_market is not null and new.status = 'pending_review' then
    new.home_market_id := zip_market;
    new.location_review_needed := false;
  elsif new.home_zip is distinct from old.home_zip then
    -- Moving home never moves an approval. A mismatch goes to admin review.
    if old.home_market_id is null and zip_market is not null and exists (
      select 1 from public.driver_markets dm
      where dm.driver_id = new.profile_id and dm.market_id = zip_market and dm.is_home
    ) then
      new.home_market_id := zip_market;
    end if;
    new.location_review_needed := zip_market is null or zip_market is distinct from new.home_market_id;
  end if;
  return new;
end;
$$;

create trigger drivers_market_home before insert or update on public.drivers
  for each row execute function public.prepare_driver_market_home();

create function public.sync_driver_market_membership()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  legacy uuid := public.legacy_market_id();
  home uuid := coalesce(new.home_market_id, legacy);
begin
  if tg_op = 'UPDATE' then
    if new.home_market_id is not distinct from old.home_market_id or new.home_market_id is null then
      return new;
    end if;
    if exists (
      select 1 from public.driver_markets
      where driver_id = new.profile_id and market_id = home and is_home
    ) then
      return new;
    end if;
    -- A new application in another market replaces the earlier home membership.
    delete from public.driver_markets where driver_id = new.profile_id and (is_home or market_id = home);
  end if;
  insert into public.driver_markets (driver_id, market_id, status, is_home)
  values (new.profile_id, home, case when home = legacy then 'follows_account' else 'pending' end, true)
  on conflict do nothing;
  return new;
end;
$$;

create trigger drivers_market_membership after insert or update of home_zip, status on public.drivers
  for each row execute function public.sync_driver_market_membership();

-- ---------------------------------------------------------------- discovery and alerts

-- Isolation is not installed if any existing driver would lose Georgia access.
do $$
begin
  if exists (
    select 1 from public.drivers d
    where not public.driver_can_browse_market(d.profile_id, public.legacy_market_id())
      or not public.driver_can_work_market(d.profile_id, public.legacy_market_id())
  ) then
    raise exception 'an existing driver would lose Georgia access';
  end if;
end;
$$;

select pg_temp.patch('public.driver_browse_jobs()',
  'and j.test_retired_at is null',
  'and j.test_retired_at is null
    and public.driver_can_browse_market(uid, j.market_id)');
select pg_temp.patch('public.driver_job_feed()',
  'and j.test_retired_at is null',
  'and j.test_retired_at is null
    and public.driver_can_browse_market(uid, j.market_id)');
select pg_temp.patch('public.driver_is_eligible_for_job(uuid)',
  'if not public.quote_visible_to_drivers(',
  'if not public.driver_can_work_market(uid, job_row.market_id) then
    return false;
  end if;
  if not public.quote_visible_to_drivers(');
select pg_temp.patch('public.notify_drivers_of_open_job(public.jobs)',
  'and p.test_retired_at is null',
  'and p.test_retired_at is null
      and public.driver_can_work_market(d.profile_id, job_row.market_id)');
select pg_temp.patch('public.transactional_job_drivers(uuid)',
  'and p.test_retired_at is null',
  'and p.test_retired_at is null
    and public.driver_can_work_market(d.profile_id, j.market_id)');
select pg_temp.patch('public.job_released_to_driver(uuid, public.jobs)',
  'where d.status <> ''removed''',
  'where d.status <> ''removed'' and public.driver_can_browse_market(d.profile_id, job_row.market_id)');
select pg_temp.patch('public.job_released_to_driver(uuid, public.jobs)',
  'and d.status <> ''removed''',
  'and d.status <> ''removed'' and public.driver_can_browse_market(d.profile_id, job_row.market_id)');
select pg_temp.patch('public.drivers_covering_pickup(text)',
  'and profiles.test_retired_at is null',
  'and profiles.test_retired_at is null
    and public.driver_can_work_market(drivers.profile_id, public.market_id_for_zip(public.area_zip(pickup_area)))');
select pg_temp.patch('public.drivers_covering_pickup(text, uuid)',
  'and profiles.test_retired_at is null',
  'and profiles.test_retired_at is null
    and public.driver_can_work_market(drivers.profile_id, (select market_id from public.jobs where jobs.id = target_job))');
select pg_temp.patch('public.admin_start_dispatch(uuid, uuid[], text)',
  'or driver_row.status not in (''active'', ''approved_new'') then',
  'or driver_row.status not in (''active'', ''approved_new'')
      or not public.driver_can_work_market(candidate, job_row.market_id) then');

-- ---------------------------------------------------------------- offers, assignment, checkout

create function public.guard_market_driver_link()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  job_market uuid;
begin
  select market_id into job_market from public.jobs where id = new.job_id;
  if not public.driver_can_work_market(new.driver_id, job_market) then
    raise exception 'this driver cannot offer on this job';
  end if;
  return new;
end;
$$;

create trigger job_offers_market before insert on public.job_offers
  for each row execute function public.guard_market_driver_link();
create trigger job_driver_invitations_market before insert on public.job_driver_invitations
  for each row execute function public.guard_market_driver_link();

-- Only a new assignment is checked. Work, capture, refunds, and disputes on an
-- assignment that already exists never reach these checks.
create function public.guard_job_market_assignment()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.pending_driver_id is not null and new.pending_driver_id is distinct from old.pending_driver_id
    and not public.driver_can_work_market(new.pending_driver_id, new.market_id) then
    raise exception 'that driver is not available';
  end if;
  if new.assigned_driver_id is null or new.assigned_driver_id is not distinct from old.assigned_driver_id then
    return new;
  end if;
  if old.status = 'open' and not public.market_accepts_paid_bookings(new.market_id) then
    raise exception 'New bookings are paused in this area.';
  end if;
  -- A higher-price replacement was checked before its card authorization started.
  if old.status <> 'open' and auth.uid() is null and exists (
    select 1 from public.higher_price_replacements r
    where r.job_id = new.id and r.replacement_driver_id = new.assigned_driver_id
      and r.original_driver_id = old.assigned_driver_id
  ) then
    return new;
  end if;
  if not public.driver_can_work_market(new.assigned_driver_id, new.market_id) then
    if coalesce(current_setting('pickuply.offer_chosen', true), '') = 'yes'
      and coalesce(current_setting('pickuply.admin_assign', true), '') <> 'yes' then
      raise exception 'that offer is no longer available';
    end if;
    raise exception 'that driver is not available';
  end if;
  return new;
end;
$$;

create trigger jobs_market_assignment before update of assigned_driver_id, pending_driver_id on public.jobs
  for each row execute function public.guard_job_market_assignment();

select pg_temp.patch('public.begin_higher_price_replacement(uuid, uuid, integer, text, text, boolean, text)',
  'or new_driver = job_row.assigned_driver_id then',
  'or new_driver = job_row.assigned_driver_id
    or not public.driver_can_work_market(new_driver, job_row.market_id) then');

-- Stops a checkout that has not been authorized. Webhooks that record an
-- authorization, capture, or refund are not gated.
select pg_temp.patch('public.prepare_checkout(uuid)',
  'raise exception ''the payment window has closed'';
  end if;',
  'raise exception ''the payment window has closed'';
  end if;
  if not public.market_accepts_paid_bookings(job_row.market_id) then
    raise exception ''New bookings are paused in this area.'';
  end if;');

-- ---------------------------------------------------------------- ZIP lookups

select pg_temp.patch('public.driver_home_miles(uuid, text)', 'public.ga_zip_centroids', 'public.market_zips');
select pg_temp.patch('public.coverage_radius_miles(uuid, text)', 'public.ga_zip_centroids', 'public.market_zips');
select pg_temp.patch('public.coverage_matches(uuid, text)', 'public.ga_zip_centroids', 'public.market_zips');
select pg_temp.patch('public.set_job_trip_miles(uuid, numeric, text)', 'public.ga_zip_centroids', 'public.market_zips');
select pg_temp.patch('public.save_job_places(uuid, jsonb)', 'public.ga_zip_centroids', 'public.market_zips');

-- Same columns as ga_zip_centroids, limited to ZIPs a driver may use.
create function public.driver_area_zips(driver uuid)
returns setof public.ga_zip_centroids language sql stable security definer set search_path = public as $$
  select z.zip, z.city, z.lat, z.lng
  from public.market_zips z
  join public.markets m on m.id = z.market_id
  where m.legacy_operating
    or exists (
      select 1 from public.driver_markets dm
      where dm.driver_id = driver and dm.market_id = m.id and dm.status <> 'removed'
    );
$$;

create function public.customer_area_zips()
returns setof public.ga_zip_centroids language sql stable security definer set search_path = public as $$
  select z.zip, z.city, z.lat, z.lng
  from public.market_zips z
  join public.markets m on m.id = z.market_id
  where m.legacy_operating or m.requests_open;
$$;

select pg_temp.patch('public.apply_driver_coverage(uuid, text[], text[], integer, text)',
  'public.ga_zip_centroids centroids', 'public.driver_area_zips(target) centroids');
select pg_temp.patch('public.apply_driver_coverage(uuid, text[], text[], integer, text)',
  'from public.ga_zip_centroids where ga_zip_centroids.zip = origin',
  'from public.driver_area_zips(target) z where z.zip = origin');
select pg_temp.patch('public.apply_driver_coverage(uuid, text[], text[], integer, text)',
  'raise exception ''choose a Georgia city'';',
  'raise exception ''%'', public.unsupported_area_message(''choose a Georgia city'', ''choose a city in your service area'');');
select pg_temp.patch('public.apply_driver_coverage(uuid, text[], text[], integer, text)',
  'raise exception ''Enter a Georgia ZIP code.'';',
  'raise exception ''%'', public.unsupported_area_message(''Enter a Georgia ZIP code.'', ''Enter a ZIP code in your service area.'');');
select pg_temp.patch('public.save_driver_place(jsonb)', 'from public.ga_zip_centroids', 'from public.driver_area_zips(uid)');
select pg_temp.patch('public.save_customer_place(jsonb)', 'from public.ga_zip_centroids', 'from public.customer_area_zips()');
select pg_temp.patch(fn, 'raise exception ''Pickuply currently serves Georgia ZIP codes only.'';',
  'raise exception ''%'', public.unsupported_area_message(''Pickuply currently serves Georgia ZIP codes only.'', ''Pickuply does not serve that ZIP code.'');')
from unnest(array['public.save_driver_place(jsonb)', 'public.save_customer_place(jsonb)', 'public.save_job_places(uuid, jsonb)']::regprocedure[]) fn;

-- Editing an open request keeps it in its market.
create function public.job_area_zips(target_market uuid)
returns setof public.ga_zip_centroids language sql stable security definer set search_path = public as $$
  select z.zip, z.city, z.lat, z.lng from public.market_zips z
  where z.market_id = public.job_access_market(target_market);
$$;

select pg_temp.patch('public.customer_update_open_request(uuid, text, text, text, text, text, text, boolean)',
  'from public.ga_zip_centroids', 'from public.job_area_zips(job_row.market_id)');
select pg_temp.patch('public.customer_update_open_request(uuid, text, text, text, text, text, text, boolean)',
  'raise exception ''Pickuply currently serves Georgia ZIP codes only.'';',
  'raise exception ''%'', public.unsupported_area_message(''Pickuply currently serves Georgia ZIP codes only.'', ''Enter an address in the same service area.'');');
select pg_temp.patch('public.customer_update_open_request(uuid, text, text, text, text, text, text, boolean)',
  'if pickup_value is distinct from btrim(private_row.pickup_address) then
    select zones.id into zone',
  'if pickup_value is distinct from btrim(private_row.pickup_address)
    and public.job_access_market(job_row.market_id) = public.legacy_market_id() then
    select zones.id into zone');

revoke all on function
  public.unsupported_area_message(text, text), public.guard_job_market(), public.guard_job_private_market(),
  public.driver_file_version(text), public.driver_document_ref(uuid, text), public.driver_market_credentials_ok(uuid, uuid),
  public.driver_can_browse_market(uuid, uuid), public.driver_can_work_market(uuid, uuid),
  public.guard_driver_market(), public.prepare_driver_market_home(), public.sync_driver_market_membership(),
  public.guard_market_driver_link(), public.guard_job_market_assignment(),
  public.driver_area_zips(uuid), public.customer_area_zips(), public.job_area_zips(uuid)
from public, anon, authenticated, service_role;

drop function pg_temp.patch(regprocedure, text, text);
