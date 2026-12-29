-- Driver access to job records, tips, photos, and job conversations.
-- Drivers no longer read the jobs or job_tips tables. They get a fixed list of
-- fields from the functions below, so a column added later stays private.
-- Photos and job conversations follow the same 24-hour limit as addresses.
-- No stored record is changed or deleted.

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

-- True while the caller is the assigned driver and the access period is open.
create function public.driver_access_open(target_job uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.jobs j
    join public.profiles viewer on viewer.id = auth.uid()
    where j.id = target_job
      and public.is_assigned_driver(j.id)
      and viewer.is_test = j.is_test
      and not viewer.blocked
      and viewer.deleted_at is null
      and coalesce(public.driver_details_expire_at(j.id) > now(), true)
  );
$$;
revoke all on function public.driver_access_open(uuid) from public, anon, authenticated;
grant execute on function public.driver_access_open(uuid) to authenticated;

-- Job records
alter policy jobs_select_parties on public.jobs
  using (public.test_lane_matches(is_test) and (customer_id = auth.uid() or public.is_admin()));

create function public.driver_jobs(target_job uuid default null)
returns table (
  id uuid,
  service public.job_service,
  status public.job_status,
  pricing_method public.pricing_method,
  pickup_area text,
  dropoff_area text,
  driver_pay_cents integer,
  platform_fee_cents integer,
  dump_fee_cents integer,
  payment_status text,
  payment_due_at timestamptz,
  require_disposal_receipt boolean,
  has_dump_receipt boolean,
  no_show_pending boolean,
  created_at timestamptz,
  updated_at timestamptz,
  scheduled_pickup_start timestamptz,
  scheduled_pickup_end timestamptz,
  dropoff_arrived_at timestamptz,
  delivered_at timestamptz,
  completed_at timestamptz,
  test_retired_at timestamptz,
  timezone text,
  access_open boolean
)
language sql stable security definer set search_path = public as $$
  select
    j.id, j.service, j.status, j.pricing_method, j.pickup_area, j.dropoff_area,
    j.driver_pay_cents, j.platform_fee_cents, j.dump_fee_cents, j.payment_status, j.payment_due_at,
    j.require_disposal_receipt,
    exists (select 1 from public.job_photos p where p.job_id = j.id and p.stage = 'dump_receipt'),
    j.no_show_pending, j.created_at, j.updated_at, j.scheduled_pickup_start, j.scheduled_pickup_end,
    j.dropoff_arrived_at, j.delivered_at, j.completed_at, j.test_retired_at,
    m.timezone,
    public.driver_access_open(j.id)
  from public.jobs j
  left join public.markets m on m.id = j.market_id
  where j.assigned_driver_id = auth.uid()
    and (target_job is null or j.id = target_job)
    and public.test_lane_matches(j.is_test)
    and public.is_assigned_driver(j.id)
  order by j.updated_at desc;
$$;
revoke all on function public.driver_jobs(uuid) from public, anon, authenticated;
grant execute on function public.driver_jobs(uuid) to authenticated;

-- These policies looked the driver up through the jobs table.
alter policy job_disputes_select_parties on public.job_disputes
  using (
    public.is_admin()
    or public.is_assigned_driver(job_id)
    or exists (select 1 from public.jobs where jobs.id = job_disputes.job_id and jobs.customer_id = auth.uid())
  );
alter policy job_pickup_windows_select on public.job_pickup_windows
  using (
    public.is_admin()
    or public.is_assigned_driver(job_id)
    or exists (select 1 from public.jobs where jobs.id = job_pickup_windows.job_id and jobs.customer_id = auth.uid())
    or public.driver_may_read_schedule(job_id)
  );

-- Tips, without the customer's payment identifiers.
alter policy job_tips_read on public.job_tips
  using (customer_id = auth.uid() or public.is_admin());

create function public.driver_job_tips(target_job uuid default null)
returns table (job_id uuid, amount_cents integer, status text, paid_at timestamptz, refunded_cents integer)
language sql stable security definer set search_path = public as $$
  select t.job_id, t.amount_cents, t.status, t.paid_at, t.refunded_cents
  from public.job_tips t
  where t.driver_id = auth.uid()
    and t.paid_at is not null
    and (target_job is null or t.job_id = target_job)
  order by t.paid_at desc;
$$;
revoke all on function public.driver_job_tips(uuid) from public, anon, authenticated;
grant execute on function public.driver_job_tips(uuid) to authenticated;

-- Photos. A driver's own report photos stay with that driver. Report photos
-- from anyone else stay with the customer and support.
alter policy job_photos_select_parties on public.job_photos
  using (
    (public.is_admin() and public.test_lane_matches(public.job_is_test(job_id)))
    or (stage = 'report' and uploaded_by = auth.uid() and public.is_assigned_driver(job_id))
    or (stage <> 'report' and public.driver_access_open(job_id))
    or exists (select 1 from public.jobs where jobs.id = job_photos.job_id and jobs.customer_id = auth.uid())
  );
alter policy job_photos_insert_driver_report on public.job_photos
  with check (
    stage = 'report'
    and public.is_assigned_driver(job_id)
    and uploaded_by = auth.uid()
    and storage_path like job_id::text || '/report/%'
  );
alter policy job_photos_storage_assigned_read on storage.objects
  using (
    bucket_id = 'job-photos'
    and (
      (public.storage_stage(name) = 'report' and owner_id = auth.uid()::text
        and public.is_assigned_driver(public.storage_job_id(name)))
      or (public.storage_stage(name) in ('request', 'pickup', 'dropoff', 'dump_receipt', 'no_show')
        and public.driver_access_open(public.storage_job_id(name)))
    )
  );

-- The record that evidence was submitted, kept after the images are hidden.
create function public.driver_job_evidence(target_job uuid)
returns table (id uuid, stage public.photo_stage, media_kind text, recorded_at timestamptz)
language sql stable security definer set search_path = public as $$
  select p.id, p.stage, p.media_kind, coalesce(p.captured_at, p.created_at)
  from public.job_photos p
  where p.job_id = target_job
    and p.stage in ('pickup', 'dropoff', 'dump_receipt', 'no_show')
    and public.is_assigned_driver(target_job)
    and public.test_lane_matches(public.job_is_test(target_job))
  order by p.created_at;
$$;
revoke all on function public.driver_job_evidence(uuid) from public, anon, authenticated;
grant execute on function public.driver_job_evidence(uuid) to authenticated;

-- Job conversations can hold addresses and photos. Support conversations have
-- no driver_id, so they are unaffected.
select pg_temp.patch('public.message_participant(uuid)',
  'or (threads.driver_id = auth.uid() and threads.archived_at is null)',
  'or (threads.driver_id = auth.uid() and threads.archived_at is null and public.driver_access_open(threads.job_id))');

drop function pg_temp.patch(regprocedure, text, text);
