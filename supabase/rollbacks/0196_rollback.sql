-- Undoes 0196_driver_job_privacy. Run inside a transaction, newest rollback first.
-- WARNING: this reopens driver access to the full jobs row, tip payment
-- identifiers, job photos, and old job conversations. Use it for local
-- rehearsal only. The production recovery procedure keeps 0196 in place.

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

select pg_temp.unpatch('public.message_participant(uuid)',
  'or (threads.driver_id = auth.uid() and threads.archived_at is null and public.driver_access_open(threads.job_id))',
  'or (threads.driver_id = auth.uid() and threads.archived_at is null)');

alter policy job_photos_storage_assigned_read on storage.objects
  using (bucket_id = 'job-photos' and public.is_assigned_driver(public.storage_job_id(name)));
alter policy job_photos_insert_driver_report on public.job_photos
  with check (stage = 'report' and public.is_assigned_driver(job_id) and uploaded_by = auth.uid());
alter policy job_photos_select_parties on public.job_photos
  using (
    (public.is_admin() and public.test_lane_matches(public.job_is_test(job_id)))
    or public.is_assigned_driver(job_id)
    or exists (select 1 from public.jobs where jobs.id = job_photos.job_id and jobs.customer_id = auth.uid())
  );

alter policy job_tips_read on public.job_tips
  using (customer_id = auth.uid() or driver_id = auth.uid() or public.is_admin());

alter policy job_pickup_windows_select on public.job_pickup_windows
  using (
    public.is_admin()
    or exists (select 1 from public.jobs where jobs.id = job_pickup_windows.job_id
      and (jobs.customer_id = auth.uid() or jobs.assigned_driver_id = auth.uid()))
    or public.driver_may_read_schedule(job_id)
  );
alter policy job_disputes_select_parties on public.job_disputes
  using (
    public.is_admin()
    or exists (select 1 from public.jobs where jobs.id = job_disputes.job_id
      and (jobs.customer_id = auth.uid() or jobs.assigned_driver_id = auth.uid()))
  );
alter policy jobs_select_parties on public.jobs
  using (public.test_lane_matches(is_test)
    and (customer_id = auth.uid() or public.is_admin() or public.is_assigned_driver(id)));

drop function public.driver_job_evidence(uuid);
drop function public.driver_job_tips(uuid);
drop function public.driver_jobs(uuid);
drop function public.driver_access_open(uuid);
drop function pg_temp.unpatch(regprocedure, text, text);
