-- Read-only reconciliation to run BEFORE the multi-market migrations.
-- Returns counts only. No names, phone numbers, addresses, or ZIP codes.
-- The ZIP rules match 0186_georgia_backfill.sql.

begin transaction read only;

with d as (
  select
    d.status::text as driver_status,
    p.is_test,
    case
      when p.deleted_at is not null then 'deleted'
      when p.blocked then 'blocked'
      when public.account_is_suspended(d.profile_id) then 'suspended'
      when d.driving_stopped_at is not null then 'stopped driving'
      when p.test_retired_at is not null then 'retired test account'
      else 'in good standing'
    end as account_status,
    case
      when nullif(btrim(coalesce(d.home_zip, '')), '') is null then 'missing'
      when c.zip is null then 'unknown'
      else 'georgia'
    end as home_zip,
    (p.deleted_at is null and not p.blocked and not public.account_is_suspended(d.profile_id)
      and d.driving_stopped_at is null and d.status <> 'removed') as can_browse,
    (p.deleted_at is null and not p.blocked and not public.account_is_suspended(d.profile_id)
      and d.driving_stopped_at is null and d.status in ('active', 'approved_new')
      and not coalesce(public.phone_is_restricted(p.phone), false)) as can_offer,
    exists (select 1 from public.driver_feed_filters f where f.profile_id = d.profile_id) as has_coverage,
    d.is_online,
    coalesce(d.home_zip ~ '^7[5-9]', false) as texas_range
  from public.drivers d
  join public.profiles p on p.id = d.profile_id
  left join public.ga_zip_centroids c on c.zip = d.home_zip
),
j as (
  select j.is_test, j.status::text as job_status, z.zip, c.zip is not null as known,
    public.area_zip(j.pickup_area) is null as from_address,
    (nullif(btrim(coalesce(j.dropoff_area, '')), '') is not null
      and not exists (select 1 from public.ga_zip_centroids dc where dc.zip = public.area_zip(j.dropoff_area))) as dropoff_unresolved,
    j.payment_status::text as payment_status
  from public.jobs j
  left join public.job_private jp on jp.job_id = j.id
  cross join lateral (select coalesce(
    public.area_zip(j.pickup_area),
    substring(btrim(coalesce(jp.pickup_address, ''))
      from '[A-Za-z.,][[:space:]]*([0-9]{5})(?:-[0-9]{4})?(?:,?[[:space:]]*(?:USA|US|United States))?$')
  ) as zip) z
  left join public.ga_zip_centroids c on c.zip = z.zip
)
select * from (
  select 1 as n, 'drivers by status' as section, is_test, driver_status || ' / ' || account_status as bucket, count(*) as total
  from d group by is_test, driver_status, account_status
  union all
  select 2, 'drivers by home ZIP', is_test, home_zip, count(*) from d group by is_test, home_zip
  union all
  select 3, 'drivers who can browse jobs', is_test, 'home ZIP ' || home_zip, count(*) from d where can_browse group by is_test, home_zip
  union all
  select 4, 'drivers who can offer and accept bookings', is_test, 'home ZIP ' || home_zip, count(*) from d where can_offer group by is_test, home_zip
  union all
  select 5, 'eligible drivers with saved coverage', is_test, has_coverage::text, count(*) from d where can_offer group by is_test, has_coverage
  union all
  select 6, 'jobs by pickup ZIP', is_test,
    case when known then 'georgia' when zip is null then 'missing' else 'unknown' end, count(*)
  from j group by 3, 4
  union all
  select 7, 'unresolved jobs by status', is_test, job_status, count(*) from j where not known group by is_test, job_status
  union all
  select 8, 'Georgia ZIP codes', false, 'ga_zip_centroids', count(*) from public.ga_zip_centroids
  union all
  select 9, 'total jobs', is_test, 'all', count(*) from j group by is_test
  union all
  select 10, 'expected Georgia memberships', is_test, 'follows_account', count(*) from d group by is_test
  union all
  select 11, 'eligible drivers online now', is_test, 'home ZIP ' || home_zip, count(*) from d where can_offer and is_online group by is_test, home_zip
  union all
  select 12, 'jobs resolved from the private address', is_test, job_status, count(*) from j where known and from_address group by is_test, job_status
  union all
  select 13, 'unresolved jobs by payment status', is_test, coalesce(payment_status, 'none'), count(*) from j where not known group by is_test, payment_status
  union all
  select 14, 'jobs with a drop-off lacking a Georgia ZIP', is_test, job_status, count(*) from j where dropoff_unresolved group by is_test, job_status
  union all
  select 15, 'drivers with a Texas-range home ZIP', is_test, driver_status, count(*) from d where texas_range group by is_test, driver_status
  union all
  select 16, 'jobs with a Texas-range pickup ZIP', is_test, job_status, count(*) from j where zip ~ '^7[5-9]' group by is_test, job_status
) report
order by n, is_test, bucket;

rollback;
