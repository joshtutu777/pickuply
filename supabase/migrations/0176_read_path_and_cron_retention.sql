-- Header unread counts, the queued-text lookup, and cron history retention.
-- cron.job_run_details is owned by the pg_cron extension. Supabase does not
-- allow an index on it. The supported cleanup is a scheduled delete of rows
-- whose end time is older than 30 days. A running row has no end time, so it
-- stays. This file does not run until it is applied.

create index if not exists notifications_unread_profile_idx
  on public.notifications (profile_id, created_at desc)
  where read_at is null;

create index if not exists transactional_sms_queued_idx
  on public.transactional_sms (created_at)
  where status = 'queued' and claimed_at is null and provider_sid is null;

create or replace function public.my_message_unread_count()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer
  from public.message_threads threads
  join public.messages
    on messages.thread_id = threads.id
   and messages.deleted_at is null
   and messages.sender_id is distinct from auth.uid()
   and messages.created_at > coalesce(
     (
       select message_reads.last_read_at
       from public.message_reads
       where message_reads.thread_id = threads.id
         and message_reads.profile_id = auth.uid()
     ),
     '-infinity'::timestamptz
   )
  where auth.uid() is not null
    and public.message_participant(threads.id)
    and (
      threads.requester_id = auth.uid()
      or threads.driver_id = auth.uid()
      or public.is_admin()
    );
$$;

revoke all on function public.my_message_unread_count() from public, anon, service_role;
grant execute on function public.my_message_unread_count() to authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'pickuply-cron-history') then
    perform cron.unschedule('pickuply-cron-history');
  end if;
end $$;

select cron.schedule(
  'pickuply-cron-history',
  '15 7 * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '30 days'$$
);
