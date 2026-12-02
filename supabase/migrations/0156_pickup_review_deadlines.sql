-- Pickup review deadlines.
-- Migration 0089 let a driver pass pickup without writing the 10-minute review deadline.
-- A delivery then stayed in item check: the customer could not approve it, and the
-- automatic close could not see an expiration time. This restores that deadline.
-- It does not capture a card, create a payout, or invent a delivery.

alter table public.jobs
  add column if not exists pickup_confirmed_at timestamptz,
  add column if not exists pickup_review_started_at timestamptz;

create or replace function public.advance_job(target_job uuid, next_status text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  job_row public.jobs%rowtype;
  rules public.proof_rules%rowtype;
  dropoff_count integer;
  pickup_count integer;
  driver_name text := 'Your driver';
  junk_finish boolean;
  starting_review boolean;
begin
  if uid is null then
    raise exception 'sign in required';
  end if;

  select * into job_row
  from public.jobs
  where id = target_job and assigned_driver_id = uid
  for update;

  if not found then
    raise exception 'only the assigned driver can update this job';
  end if;

  if job_row.test_retired_at is not null or job_row.status in ('cancelled', 'disputed', 'completed') then
    raise exception 'that step is not available';
  end if;

  if public.account_is_suspended(uid) and job_row.status is distinct from 'in_transit' then
    raise exception 'This booking requires assistance from Pickuply support.';
  end if;

  if next_status = 'at_dropoff' and job_row.status = 'item_check' and job_row.pickup_review_until is not null then
    perform public.close_pickup_review(target_job);
    select * into job_row
    from public.jobs
    where id = target_job and assigned_driver_id = uid
    for update;
  end if;

  if next_status = 'at_dropoff' then
    if job_row.status is distinct from 'in_transit' then
      raise exception 'that step is not available';
    end if;
    if job_row.dropoff_arrived_at is not null then
      return;
    end if;
    update public.jobs set dropoff_arrived_at = now() where id = target_job;
    insert into public.job_events (job_id, actor_id, type, data)
    values (target_job, uid, 'dropoff_arrived', jsonb_build_object('to', 'at_dropoff'));
    select coalesce(nullif(split_part(btrim(full_name), ' ', 1), ''), 'Your driver')
    into driver_name
    from public.profiles
    where id = uid;
    perform public.enqueue_notification(
      job_row.customer_id, target_job, 'dropoff_arrived', 'Driver arrived',
      driver_name || ' has arrived. Please meet them.',
      '/jobs/' || target_job::text,
      'dropoff-arrived:' || target_job::text
    );
    return;
  end if;

  junk_finish := job_row.service = 'junk'
    and job_row.status in ('arrived', 'item_check')
    and next_status = 'delivered';
  starting_review := next_status = 'item_check' and job_row.status is distinct from 'item_check';

  if not (
    (job_row.status = 'assigned' and next_status = 'en_route')
    or (job_row.status = 'en_route' and next_status = 'arrived')
    or (job_row.status = 'arrived' and next_status = 'item_check')
    or (job_row.status = 'item_check' and next_status = 'in_transit' and job_row.service is distinct from 'junk')
    or junk_finish
    or (job_row.status = 'in_transit' and next_status = 'delivered')
  ) then
    raise exception 'that step is not available';
  end if;

  if next_status = 'item_check' or junk_finish then
    select * into rules from public.proof_rules where service = job_row.service;
    select count(*) into pickup_count
    from public.job_photos
    where job_id = target_job and stage = 'pickup' and report_id is null;
    if rules.pickup_min is null or pickup_count < rules.pickup_min then
      raise exception 'add the pickup photo first';
    end if;
  end if;

  if junk_finish and coalesce(public.disposal_receipt_required(target_job), false) and not exists (
    select 1 from public.job_photos
    where job_id = target_job and stage = 'dump_receipt' and report_id is null
  ) then
    raise exception 'add the disposal receipt first';
  end if;

  if next_status = 'delivered' and not junk_finish then
    select * into rules from public.proof_rules where service = job_row.service;
    select count(*) into dropoff_count
    from public.job_photos
    where job_id = target_job and stage = 'dropoff' and report_id is null;
    if rules.dropoff_min is null or dropoff_count < rules.dropoff_min then
      raise exception 'add the delivery photo first';
    end if;
    if coalesce(public.disposal_receipt_required(target_job), false) and not exists (
      select 1 from public.job_photos
      where job_id = target_job and stage = 'dump_receipt' and report_id is null
    ) then
      raise exception 'add the disposal receipt first';
    end if;
    if job_row.dropoff_arrived_at is null then
      raise exception 'that step is not available';
    end if;
  end if;

  update public.jobs
  set status = next_status::public.job_status,
      pickup_confirmed_at = case
        when starting_review then now()
        else pickup_confirmed_at
      end,
      pickup_review_started_at = case
        when starting_review then now()
        else pickup_review_started_at
      end,
      pickup_review_until = case
        when starting_review then now() + interval '10 minutes'
        else pickup_review_until
      end,
      pickup_review_closed_at = case
        when starting_review then null
        when job_row.status = 'item_check' and next_status = 'in_transit' and pickup_review_until is not null
          then coalesce(pickup_review_closed_at, now())
        else pickup_review_closed_at
      end,
      pickup_review_result = case
        when starting_review then null
        when job_row.status = 'item_check'
          and next_status = 'in_transit'
          and pickup_review_until is not null
          and pickup_review_result is null
          then 'timeout'
        else pickup_review_result
      end
  where id = target_job;
end;
$$;

create or replace function public.recover_missing_pickup_reviews()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  recovered integer := 0;
  job_row record;
  picked_at timestamptz;
begin
  for job_row in
    select id
    from public.jobs
    where status = 'item_check'
      and pickup_review_until is null
      and is_test = false
    for update
  loop
    if exists (
      select 1 from public.job_disputes
      where job_id = job_row.id and resolved_at is null
    ) then
      perform public.notify_admins(
        job_row.id, 'pickup_review_blocked',
        'Pickup review needs an admin',
        'This pickup review has an open problem report, so it was not moved forward.',
        '/admin/requests/' || job_row.id::text,
        'pickup-review-blocked:' || job_row.id::text
      );
      continue;
    end if;

    select max(created_at) into picked_at
    from public.job_events
    where job_id = job_row.id
      and type = 'status'
      and data->>'to' = 'item_check';

    if picked_at is null then
      perform public.notify_admins(
        job_row.id, 'pickup_review_blocked',
        'Pickup review needs an admin',
        'This pickup review has no recorded pickup time, so it was not moved forward.',
        '/admin/requests/' || job_row.id::text,
        'pickup-review-blocked:' || job_row.id::text
      );
      continue;
    end if;

    update public.jobs
    set pickup_confirmed_at = coalesce(pickup_confirmed_at, picked_at),
        pickup_review_started_at = coalesce(pickup_review_started_at, picked_at),
        pickup_review_until = picked_at + interval '10 minutes'
    where id = job_row.id
      and status = 'item_check'
      and pickup_review_until is null;

    insert into public.audit_log (actor_id, action, target_type, target_id, data)
    values (
      null,
      'recover_pickup_review',
      'job',
      job_row.id,
      jsonb_build_object(
        'pickup_confirmed_at', picked_at,
        'pickup_review_until', picked_at + interval '10 minutes'
      )
    );
    recovered := recovered + 1;
  end loop;
  return recovered;
end;
$$;

revoke all on function public.recover_missing_pickup_reviews() from public, anon, authenticated;
grant execute on function public.recover_missing_pickup_reviews() to service_role;

create or replace function public.close_expired_pickup_reviews()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  closed_count integer := 0;
  job_id uuid;
begin
  perform public.recover_missing_pickup_reviews();
  for job_id in
    select id
    from public.jobs
    where status = 'item_check'
      and pickup_review_until is not null
      and pickup_review_until <= now()
    for update skip locked
  loop
    perform public.close_pickup_review(job_id);
    closed_count := closed_count + 1;
  end loop;
  return closed_count;
end;
$$;

create or replace function public.pickup_review_deadlines_ready()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select true;
$$;

revoke all on function public.pickup_review_deadlines_ready() from public, anon, authenticated;
grant execute on function public.pickup_review_deadlines_ready() to service_role;

-- Restore a review that already has a recorded pickup and no open problem.
-- The existing closer then advances it when the 10 minutes have passed.
select public.recover_missing_pickup_reviews();
select public.close_expired_pickup_reviews();
