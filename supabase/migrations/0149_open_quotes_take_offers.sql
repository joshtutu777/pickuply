-- An open quote stays on the driver list even when no payout is saved.
-- Drivers send offers. They do not claim it before the customer chooses one.
-- A payout copied from an earlier choice does not turn the quote into a claim.
-- A fixed price is still accepted through submit_offer. This does not change those rows.

create or replace function public.quote_visible_to_drivers(
  method public.pricing_method,
  driver_pay integer,
  quote_expires timestamptz
)
returns boolean
language sql
stable
as $$
  select method is distinct from 'quote'
    or quote_expires is null
    or quote_expires > now();
$$;

create or replace function public.submit_offer(
  target_job uuid,
  kind text,
  earnings_cents integer,
  reason text,
  proposed_date text default null,
  proposed_time text default null,
  window_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $function$
declare
  uid uuid := auth.uid();
  job_row public.jobs%rowtype;
  breakdown jsonb;
  offer_kind public.offer_kind;
  outside boolean := false;
  offer_id uuid;
  sched_start timestamptz;
  sched_end timestamptz;
  sched_window uuid;
  offer_amount integer;
begin
  perform public.assert_driver_can_take_job(target_job, 'offer');
  if exists (
    select 1 from public.job_offers
    where job_id = target_job and driver_id = uid and status = 'active'
  ) then
    raise exception 'withdraw your current offer before sending another';
  end if;
  select * into job_row from public.jobs where id = target_job for update;
  if not found or job_row.status <> 'open' then
    raise exception 'offers are only allowed on open jobs';
  end if;
  if not (job_row.pricing_method = 'fixed' and kind = 'accept')
    and (
      earnings_cents is null
      or earnings_cents < coalesce(public.offer_minimum_cents(job_row.service), 0)
    ) then
    raise exception 'offer amount is below the minimum';
  end if;
  if job_row.pricing_method = 'quote' then
    breakdown := public.price_breakdown('forward', earnings_cents);
    offer_kind := 'offer';
  elsif job_row.pricing_method = 'fixed' and kind = 'accept' then
    breakdown := public.price_breakdown('accept', job_row.offer_cents);
    offer_kind := 'accept';
  else
    breakdown := public.price_breakdown('forward', earnings_cents);
    offer_amount := (breakdown->>'subtotal_cents')::integer;
    if job_row.pricing_method = 'fixed' then
      if offer_amount = job_row.offer_cents then
        raise exception 'accept the posted price instead of countering with the same total';
      end if;
      offer_kind := 'counter';
      outside := true;
    elsif offer_amount between job_row.budget_min_cents and job_row.budget_max_cents then
      offer_kind := 'offer';
    else
      offer_kind := 'counter';
      outside := true;
    end if;
  end if;
  perform set_config('pickuply.offer_priced', 'yes', true);
  select picked.start_at, picked.end_at, picked.chosen_window
    into sched_start, sched_end, sched_window
    from public.offer_schedule(target_job, proposed_date, proposed_time, window_id) as picked;
  perform set_config('pickuply.schedule_write', 'yes', true);
  insert into public.job_offers (
    job_id, driver_id, kind, driver_amount_cents, platform_fee_cents, service_fee_cents,
    customer_total_cents, commission_bps, reason, outside_range, status, expires_at,
    proposed_pickup_start, proposed_pickup_end, pickup_window_id
  ) values (
    target_job, uid, offer_kind,
    (breakdown->>'driver_earnings_cents')::integer,
    (breakdown->>'platform_fee_cents')::integer,
    (breakdown->>'service_fee_cents')::integer,
    (breakdown->>'customer_total_cents')::integer,
    (breakdown->>'commission_bps')::integer,
    nullif(btrim(coalesce(reason, '')), ''),
    outside, 'active', null, sched_start, sched_end, sched_window
  )
  returning id into offer_id;
  perform set_config('pickuply.schedule_write', '', true);
  return offer_id;
end;
$function$;

create or replace function public.claim_job(
  target_job uuid,
  proposed_date text default null,
  proposed_time text default null,
  window_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $function$
declare
  uid uuid := auth.uid();
  job_row public.jobs%rowtype;
  sched_start timestamptz;
  sched_end timestamptz;
  sched_window uuid;
begin
  if uid is null then
    raise exception 'sign in required';
  end if;

  select * into job_row
  from public.jobs
  where id = target_job
  for update;

  if not found or job_row.status <> 'open' or job_row.pricing_method <> 'quote' then
    raise exception 'job already taken';
  end if;
  if job_row.driver_pay_cents is null then
    raise exception 'this quote is not ready for drivers';
  end if;
  if job_row.quote_expires_at is not null and job_row.quote_expires_at <= now() then
    raise exception 'this quote has expired';
  end if;

  perform public.assert_driver_can_take_job(target_job, 'claim');

  if job_row.accepted_offer_id is null then
    raise exception 'the customer chooses an offer before a driver is assigned';
  end if;

  select picked.start_at, picked.end_at, picked.chosen_window
    into sched_start, sched_end, sched_window
    from public.offer_schedule(target_job, proposed_date, proposed_time, window_id) as picked;
  perform set_config('pickuply.job_claimed', 'yes', true);
  perform set_config('pickuply.schedule_write', 'yes', true);
  update public.jobs
  set
    status = 'assigned',
    assigned_driver_id = uid,
    payment_status = 'awaiting_payment',
    payment_due_at = public.payment_due_at(),
    scheduled_pickup_start = case
      when job_row.pickup_availability is null then scheduled_pickup_start
      else sched_start
    end,
    scheduled_pickup_end = case
      when job_row.pickup_availability is null then scheduled_pickup_end
      else sched_end
    end
  where id = target_job;
  perform set_config('pickuply.schedule_write', '', true);

  insert into public.job_events (job_id, actor_id, type, data)
  values (target_job, uid, 'claimed', jsonb_build_object('to', 'assigned'));
end;
$function$;

grant execute on function public.quote_visible_to_drivers(public.pricing_method, integer, timestamptz) to service_role;
