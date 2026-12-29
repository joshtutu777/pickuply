-- Attach existing records to Georgia. Only the new market columns are written.
-- Status, money, payment identifiers, and updated_at stay exactly as they were.

-- The ZIP at the end of a full street address. A bare street line has none.
create function public.address_zip(address text)
returns text language sql immutable set search_path = public as $$
  select substring(
    btrim(coalesce(address, ''))
    from '[A-Za-z.,][[:space:]]*([0-9]{5})(?:-[0-9]{4})?(?:,?[[:space:]]*(?:USA|US|United States))?$'
  );
$$;

-- Backfill only ever assigns the market that existed before this change.
create function public.backfill_legacy_market()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  legacy uuid := public.legacy_market_id();
  jobs_mapped integer;
  jobs_flagged integer;
  drivers_mapped integer;
  drivers_flagged integer;
  members integer;
  result jsonb;
begin
  -- Existing triggers would rewrite updated_at on every historical row.
  alter table public.jobs disable trigger user;
  alter table public.drivers disable trigger user;

  update public.jobs j
  set market_id = legacy, market_review_needed = false
  where j.market_id is null
    and exists (
      select 1 from public.ga_zip_centroids c
      where c.zip = coalesce(
        public.area_zip(j.pickup_area),
        (select public.address_zip(p.pickup_address) from public.job_private p where p.job_id = j.id)
      )
    );
  get diagnostics jobs_mapped = row_count;

  update public.jobs set market_review_needed = true
  where market_id is null and not market_review_needed;
  get diagnostics jobs_flagged = row_count;

  update public.drivers d
  set home_market_id = legacy, location_review_needed = false
  where d.home_market_id is null
    and exists (select 1 from public.ga_zip_centroids c where c.zip = d.home_zip);
  get diagnostics drivers_mapped = row_count;

  update public.drivers set location_review_needed = true
  where home_market_id is null and not location_review_needed;
  get diagnostics drivers_flagged = row_count;

  alter table public.jobs enable trigger user;
  alter table public.drivers enable trigger user;

  -- Every existing driver keeps the Georgia access their account already has.
  -- follows_account grants nothing by itself: pending, paused, suspended, and
  -- removed drivers stay limited by the same checks as before.
  insert into public.driver_markets (driver_id, market_id, status, is_home)
  select d.profile_id, legacy, 'follows_account', true
  from public.drivers d
  where not exists (select 1 from public.driver_markets dm where dm.driver_id = d.profile_id)
  on conflict do nothing;
  get diagnostics members = row_count;

  result := jsonb_build_object(
    'jobs_mapped', jobs_mapped, 'jobs_flagged', jobs_flagged,
    'drivers_mapped', drivers_mapped, 'drivers_flagged', drivers_flagged,
    'memberships', members
  );
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (null, 'backfill_legacy_market', 'market', legacy, result);
  return result;
end;
$$;

revoke all on function public.address_zip(text), public.backfill_legacy_market()
from public, anon, authenticated, service_role;

select public.backfill_legacy_market();
