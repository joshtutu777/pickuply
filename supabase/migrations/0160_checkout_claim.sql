-- A second tap shares the checkout already being created.
-- A saved session is returned instead of starting another authorization.
-- A failed attempt can be released so the customer can retry.
-- The normal payment window is unchanged.

create or replace function public.prepare_checkout(target_job uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  job_row public.jobs%rowtype;
  payment_row public.job_payments%rowtype;
  next_attempt integer;
begin
  if auth.uid() is null then
    raise exception 'sign in required';
  end if;

  select * into job_row from public.jobs where id = target_job for update;
  if not found or job_row.customer_id is distinct from auth.uid() then
    raise exception 'only the customer can pay for this job';
  end if;
  if job_row.status is distinct from 'assigned' then
    raise exception 'this job is not waiting for payment';
  end if;
  if job_row.payment_status not in ('awaiting_payment', 'failed') then
    raise exception 'payment is not due';
  end if;
  if job_row.payment_due_at is null or job_row.payment_due_at <= now() then
    raise exception 'the payment window has closed';
  end if;
  if job_row.price_cents is null
    or coalesce(job_row.driver_pay_cents, 0) + coalesce(job_row.platform_fee_cents, 0) + coalesce(job_row.service_fee_cents, 0)
      is distinct from job_row.price_cents then
    raise exception 'the price breakdown does not add up';
  end if;
  if exists (
    select 1 from public.job_disputes
    where job_id = target_job and capture_hold
  ) then
    raise exception 'payment is on hold';
  end if;

  select * into payment_row
  from public.job_payments
  where job_id = target_job
  for update;

  if found and payment_row.checkout_session_id is not null then
    return jsonb_build_object(
      'attempt', payment_row.checkout_attempt,
      'amount_cents', job_row.price_cents,
      'driver_id', job_row.assigned_driver_id,
      'due_at', job_row.payment_due_at,
      'session_id', payment_row.checkout_session_id,
      'in_flight', false
    );
  end if;

  if found
    and payment_row.checkout_attempt > 0
    and payment_row.updated_at > now() - interval '15 seconds' then
    return jsonb_build_object(
      'attempt', payment_row.checkout_attempt,
      'amount_cents', job_row.price_cents,
      'driver_id', job_row.assigned_driver_id,
      'due_at', job_row.payment_due_at,
      'session_id', null,
      'in_flight', true
    );
  end if;

  insert into public.job_payments (job_id, checkout_attempt, checkout_driver_id)
  values (target_job, 1, job_row.assigned_driver_id)
  on conflict (job_id) do update
    set checkout_attempt = public.job_payments.checkout_attempt + 1,
        checkout_driver_id = excluded.checkout_driver_id,
        updated_at = now()
  returning checkout_attempt into next_attempt;

  return jsonb_build_object(
    'attempt', next_attempt,
    'amount_cents', job_row.price_cents,
    'driver_id', job_row.assigned_driver_id,
    'due_at', job_row.payment_due_at,
    'session_id', null,
    'in_flight', false
  );
end;
$function$;

create or replace function public.release_checkout_claim(target_job uuid, attempt integer)
returns void
language plpgsql
security definer
set search_path = public
as $function$
begin
  if auth.uid() is null then
    raise exception 'sign in required';
  end if;
  if not exists (
    select 1 from public.jobs
    where id = target_job and customer_id = auth.uid()
  ) then
    raise exception 'only the customer can pay for this job';
  end if;

  update public.job_payments
  set updated_at = now() - interval '1 minute'
  where job_id = target_job
    and checkout_attempt = attempt
    and checkout_session_id is null;
end;
$function$;

create or replace function public.advance_expired_checkout(target_job uuid, stale_session text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  job_row public.jobs%rowtype;
  payment_row public.job_payments%rowtype;
  next_attempt integer;
begin
  if auth.uid() is null then
    raise exception 'sign in required';
  end if;

  select * into job_row from public.jobs where id = target_job for update;
  if not found or job_row.customer_id is distinct from auth.uid() then
    raise exception 'only the customer can pay for this job';
  end if;
  if job_row.status is distinct from 'assigned'
    or job_row.payment_status not in ('awaiting_payment', 'failed')
    or job_row.payment_due_at is null
    or job_row.payment_due_at <= now() then
    raise exception 'the payment window has closed';
  end if;

  select * into payment_row
  from public.job_payments
  where job_id = target_job
  for update;
  if not found then
    raise exception 'checkout attempt does not match';
  end if;

  if payment_row.checkout_session_id is distinct from stale_session then
    if payment_row.checkout_session_id is not null then
      return jsonb_build_object(
        'attempt', payment_row.checkout_attempt,
        'amount_cents', job_row.price_cents,
        'driver_id', job_row.assigned_driver_id,
        'due_at', job_row.payment_due_at,
        'session_id', payment_row.checkout_session_id,
        'in_flight', false
      );
    end if;
    if payment_row.updated_at > now() - interval '15 seconds' then
      return jsonb_build_object(
        'attempt', payment_row.checkout_attempt,
        'amount_cents', job_row.price_cents,
        'driver_id', job_row.assigned_driver_id,
        'due_at', job_row.payment_due_at,
        'session_id', null,
        'in_flight', true
      );
    end if;
    raise exception 'checkout attempt does not match';
  end if;

  update public.job_payments
  set checkout_session_id = null,
      checkout_attempt = checkout_attempt + 1,
      updated_at = now()
  where job_id = target_job
    and checkout_session_id = stale_session
  returning checkout_attempt into next_attempt;
  if next_attempt is null then
    raise exception 'checkout attempt does not match';
  end if;

  return jsonb_build_object(
    'attempt', next_attempt,
    'amount_cents', job_row.price_cents,
    'driver_id', job_row.assigned_driver_id,
    'due_at', job_row.payment_due_at,
    'session_id', null,
    'in_flight', false
  );
end;
$function$;

revoke all on function public.release_checkout_claim(uuid, integer) from public, anon, service_role;
grant execute on function public.release_checkout_claim(uuid, integer) to authenticated;

revoke all on function public.advance_expired_checkout(uuid, text) from public, anon, service_role;
grant execute on function public.advance_expired_checkout(uuid, text) to authenticated;

create or replace function public.checkout_claim_ready()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from pg_proc proc
    join pg_namespace namespace on namespace.oid = proc.pronamespace
    where namespace.nspname = 'public'
      and proc.proname = 'release_checkout_claim'
  ) and exists (
    select 1
    from pg_proc proc
    join pg_namespace namespace on namespace.oid = proc.pronamespace
    where namespace.nspname = 'public'
      and proc.proname = 'advance_expired_checkout'
  );
$$;

revoke all on function public.checkout_claim_ready() from public, anon, authenticated;
grant execute on function public.checkout_claim_ready() to service_role;

notify pgrst, 'reload schema';
