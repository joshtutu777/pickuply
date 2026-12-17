-- The payout watchdog is a database function, not an application route.
-- Health compares a timer with an application run only for jobs that call the site.

create or replace function public.scheduler_health()
returns table (
  job_name text,
  dispatch_at timestamptz,
  dispatch_succeeded boolean,
  execution_at timestamptz,
  execution_succeeded boolean
)
language sql
stable
security definer
set search_path = public, cron
as $$
  with ranked as (
    select regexp_replace(job.jobname, '^pickuply-', '') as job_name,
           details.start_time as dispatch_at,
           details.status = 'succeeded' as dispatch_succeeded,
           row_number() over (partition by job.jobid order by details.start_time desc nulls last) as recent
    from cron.job job
    left join cron.job_run_details details on details.jobid = job.jobid
    where job.command like '%/api/cron/%'
  ),
  latest_dispatch as (
    select job_name, dispatch_at, dispatch_succeeded
    from ranked
    where recent = 1
  )
  select coalesce(run.job_name, dispatch.job_name) as job_name,
         dispatch.dispatch_at,
         dispatch.dispatch_succeeded,
         run.finished_at as execution_at,
         run.ok as execution_succeeded
  from public.cron_job_runs run
  full join latest_dispatch dispatch on dispatch.job_name = run.job_name
  where public.is_admin();
$$;
