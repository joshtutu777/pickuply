-- Read-only check to run right after the multi-market migrations and before the app deploys.
-- Stops with an error if any expectation fails.

begin transaction read only;

do $$
declare
  ga public.markets%rowtype;
  tx public.markets%rowtype;
  missing integer;
begin
  select * into ga from public.markets where slug = 'georgia';
  select * into tx from public.markets where slug = 'dallas-fort-worth';
  if ga.id is null or tx.id is null then raise exception 'markets are missing'; end if;
  if not (ga.recruitment_open and ga.requests_open and ga.paid_bookings_open) then
    raise exception 'Georgia activation flags are not all on';
  end if;
  if not public.market_accepts_paid_bookings(ga.id) then raise exception 'Georgia cannot take paid bookings'; end if;
  if ga.timezone <> 'America/New_York' or tx.timezone <> 'America/Chicago' then raise exception 'wrong time zone'; end if;
  if tx.recruitment_open or tx.requests_open or tx.paid_bookings_open then
    raise exception 'a Dallas activation flag is on';
  end if;
  if ga.activation_locked then raise exception 'Georgia is locked'; end if;
  if exists (select 1 from public.markets where not legacy_operating
    and (not activation_locked or recruitment_open or requests_open or paid_bookings_open)) then
    raise exception 'a new market is unlocked or open';
  end if;
  if (select count(*) from public.market_zips where market_id = tx.id) <> 90 then
    raise exception 'Dallas does not have 90 ZIP codes';
  end if;
  if exists (select 1 from public.driver_markets where market_id <> ga.id)
    or exists (select 1 from public.jobs where market_id <> ga.id)
    or exists (select 1 from public.drivers where home_market_id <> ga.id) then
    raise exception 'a record is attached to a market other than Georgia';
  end if;
  if exists (select 1 from public.drivers where home_market_id is null and not location_review_needed) then
    raise exception 'an unresolved driver is not flagged';
  end if;
  if exists (select 1 from pg_trigger where tgenabled <> 'O' and not tgisinternal
    and tgrelid in ('public.jobs'::regclass, 'public.drivers'::regclass)) then
    raise exception 'a trigger on jobs or drivers is disabled';
  end if;
  if (select count(*) from pg_trigger where tgname in ('jobs_b_market', 'jobs_market_assignment',
      'drivers_market_home', 'drivers_market_membership', 'job_offers_market', 'lead_visits_campaign_market')) <> 6
    or to_regprocedure('public.job_timezone(uuid)') is null then
    raise exception 'the multi-market migrations are incomplete';
  end if;
  if exists (select 1 from public.market_compliance_clearances) then raise exception 'unexpected clearance records'; end if;
  if (select count(*) from public.market_zips where market_id = ga.id) <> 952
    or exists (select zip, city, lat, lng from public.ga_zip_centroids
               except select zip, city, lat, lng from public.market_zips where market_id = ga.id) then
    raise exception 'Georgia ZIP codes changed';
  end if;
  select count(*) into missing from public.drivers d
  where not exists (select 1 from public.driver_markets dm
    where dm.driver_id = d.profile_id and dm.market_id = ga.id and dm.status = 'follows_account');
  if missing > 0 then raise exception '% drivers are missing Georgia access', missing; end if;
  if exists (select 1 from public.jobs where market_id is null and not market_review_needed) then
    raise exception 'an unresolved job is not flagged';
  end if;
end;
$$;

select m.slug, m.recruitment_open, m.requests_open, m.paid_bookings_open, m.activation_locked,
  (select count(*) from public.market_zips z where z.market_id = m.id) as zips,
  (select count(*) from public.driver_markets dm where dm.market_id = m.id) as drivers,
  (select count(*) from public.jobs j where j.market_id = m.id) as jobs
from public.markets m order by m.legacy_operating desc;

select (select count(*) from public.jobs where market_review_needed) as jobs_to_review,
  (select count(*) from public.drivers where location_review_needed) as drivers_to_review;

rollback;
