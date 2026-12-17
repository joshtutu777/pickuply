-- One database lease per scheduled job. A second caller waits until the lease expires
-- or the owner releases it. Expiry recovers a process that died during deploy or restart.
-- The lease does not replace a job's own idempotency key or claim.

create table public.scheduler_leases (
  job_name text primary key,
  owner_id uuid not null,
  expires_at timestamptz not null,
  heartbeat_at timestamptz not null,
  constraint scheduler_leases_name check (
    job_name in (
      'funnel-retention',
      'payment-deadlines',
      'notifications',
      'auto-complete',
      'transfers',
      'sms',
      'payouts',
      'payout-recovery',
      'replacement-authorization'
    )
  ),
  constraint scheduler_leases_expiry check (expires_at > heartbeat_at - interval '1 second')
);

alter table public.scheduler_leases enable row level security;
revoke all on table public.scheduler_leases from public, anon, authenticated;

create or replace function public.claim_scheduler_lease(
  target_job text,
  target_owner uuid,
  target_ttl_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed uuid;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    return false;
  end if;
  if target_owner is null or target_ttl_seconds is null or target_ttl_seconds < 15 or target_ttl_seconds > 3600 then
    return false;
  end if;
  if target_job not in (
    'funnel-retention',
    'payment-deadlines',
    'notifications',
    'auto-complete',
    'transfers',
    'sms',
    'payouts',
    'payout-recovery',
    'replacement-authorization'
  ) then
    return false;
  end if;

  insert into public.scheduler_leases as lease (job_name, owner_id, expires_at, heartbeat_at)
  values (
    target_job,
    target_owner,
    now() + make_interval(secs => target_ttl_seconds),
    now()
  )
  on conflict (job_name) do update
    set owner_id = excluded.owner_id,
        expires_at = excluded.expires_at,
        heartbeat_at = excluded.heartbeat_at
    where lease.expires_at <= now()
       or lease.owner_id = excluded.owner_id
  returning owner_id into claimed;

  return coalesce(claimed = target_owner, false);
end;
$$;

create or replace function public.release_scheduler_lease(
  target_job text,
  target_owner uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    return;
  end if;
  update public.scheduler_leases
  set expires_at = now()
  where job_name = target_job
    and owner_id = target_owner;
end;
$$;

revoke all on function public.claim_scheduler_lease(text, uuid, integer) from public, anon, authenticated;
revoke all on function public.release_scheduler_lease(text, uuid) from public, anon, authenticated;
grant execute on function public.claim_scheduler_lease(text, uuid, integer) to service_role;
grant execute on function public.release_scheduler_lease(text, uuid) to service_role;

alter table public.cron_job_runs drop constraint cron_job_runs_name;
alter table public.cron_job_runs add constraint cron_job_runs_name check (
  job_name in (
    'funnel-retention',
    'payment-deadlines',
    'notifications',
    'auto-complete',
    'transfers',
    'sms',
    'payouts',
    'payout-recovery',
    'replacement-authorization'
  )
);

create or replace function public.record_cron_run(
  target_job text,
  started_at timestamptz,
  finished_at timestamptz,
  succeeded boolean,
  error_message text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  cleaned text;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'only the scheduler can record a cron run';
  end if;
  if target_job not in (
    'funnel-retention',
    'payment-deadlines',
    'notifications',
    'auto-complete',
    'transfers',
    'sms',
    'payouts',
    'payout-recovery',
    'replacement-authorization'
  ) then
    raise exception 'unknown scheduled job';
  end if;
  cleaned := left(
    btrim(
      regexp_replace(
        coalesce(error_message, ''),
        '(Bearer[[:space:]]+[^[:space:]]+|sk_(test|live)_[^[:space:]]+|whsec_[^[:space:]]+)',
        '[redacted]',
        'gi'
      )
    ),
    300
  );
  if succeeded or cleaned = '' then
    cleaned := null;
  end if;
  insert into public.cron_job_runs (job_name, started_at, finished_at, ok, error_message)
  values (target_job, started_at, finished_at, succeeded, cleaned)
  on conflict (job_name) do update
  set started_at = excluded.started_at,
      finished_at = excluded.finished_at,
      ok = excluded.ok,
      error_message = excluded.error_message;
end;
$$;

-- Dispatch success is the database timer. Execution success is the row the application writes.
-- A timer can succeed while the site is refusing the call, so those two are stored apart.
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

revoke all on function public.scheduler_health() from public, anon;
grant execute on function public.scheduler_health() to authenticated;

notify pgrst, 'reload schema';
