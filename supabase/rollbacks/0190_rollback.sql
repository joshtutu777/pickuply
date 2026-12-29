-- Undoes 0190_customer_contact_privacy. Run inside a transaction, newest rollback first.
-- WARNING: this reopens driver access to customer phone numbers and email addresses.
-- Prefer fixing forward. Reviews saved while 0190 was active keep their hidden contact text.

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

select pg_temp.unpatch('public.submit_job_review(uuid,integer,text)',
  'clean text := left(public.hide_contact_details(nullif(btrim(coalesce(note, '''')), '''')), 1000);',
  'clean text := nullif(btrim(coalesce(note, '''')), '''');');
select pg_temp.unpatch('public.my_inbox()',
  'else coalesce('' · '' || left(case when threads.driver_id = uid then public.redact_listing_text(jobs.description) else btrim(jobs.description) end, 40), '''')',
  'else '' · '' || left(btrim(jobs.description), 40)');

drop trigger a_profiles_guard_direct_update on public.profiles;
drop function public.guard_profile_direct_update();
grant execute on function public.backfill_profile_names() to anon, authenticated;

alter policy job_reports_select_parties on public.job_reports
  using (
    public.is_admin()
    or reporter_id = auth.uid()
    or exists (select 1 from public.jobs where jobs.id = job_reports.job_id
      and (jobs.customer_id = auth.uid() or jobs.assigned_driver_id = auth.uid()))
  );
alter policy events_select_parties on public.job_events
  using (
    public.is_admin()
    or public.is_assigned_driver(job_id)
    or exists (select 1 from public.jobs where jobs.id = job_events.job_id and jobs.customer_id = auth.uid())
  );
alter policy job_private_select_parties on public.job_private
  using (
    (public.is_admin() and public.test_lane_matches(public.job_is_test(job_id)))
    or public.is_assigned_driver(job_id)
    or exists (select 1 from public.jobs where jobs.id = job_private.job_id and jobs.customer_id = auth.uid())
  );

drop function public.driver_job_timeline(uuid);
drop function public.driver_job_details(uuid);
drop function public.driver_details_expire_at(uuid);
drop function public.hide_contact_details(text);
drop function pg_temp.unpatch(regprocedure, text, text);
