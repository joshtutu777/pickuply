-- Read-only. Run before the maintenance migrations and before lifting the assignment hold.
-- Works on schema 0189 and later. The same rule is enforced inside the migration transaction.

begin transaction read only;

select 'active_real_bookings', count(*)::text from public.jobs j
where not j.is_test and (
  j.status in ('assigned', 'en_route', 'arrived', 'item_check', 'in_transit', 'delivered')
  or j.pending_driver_id is not null
  or (j.status = 'disputed' and coalesce(least(j.completed_at,
    (select min(e.created_at) from public.job_events e where e.job_id = j.id and e.type = 'status' and e.data->>'to' in ('completed', 'disputed')),
    (select d.opened_at from public.job_disputes d where d.job_id = j.id)) > now() - interval '24 hours', false)))
union all
select 'assignment_hold', case when exists (select 1 from pg_trigger
  where tgrelid = 'public.jobs'::regclass and tgname = 'jobs_release_assignment_hold') then 'on' else 'off' end
union all
select 'schema', max(version) from supabase_migrations.schema_migrations;

rollback;
