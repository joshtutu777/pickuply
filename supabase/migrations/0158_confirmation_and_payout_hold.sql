-- New drivers wait 24 hours from the completed booking, not 48.
-- Stripe's funds date stays on available_on. It is not the hold clock.
-- Pending unpaid 48-hour holds move to 24 hours. Paid rows and disputes stay.
-- The delivery text links to that booking. Opening the link does not confirm it.

alter table public.ledger_entries
  add column if not exists hold_until timestamptz;

create or replace function public.booking_completed_at(target_job uuid)
returns timestamptz
language sql
stable
security definer
set search_path = public
as $$
  select case
    when j.customer_confirmed_at is not null and p.captured_at is not null
      then greatest(j.customer_confirmed_at, p.captured_at)
    else coalesce(j.customer_confirmed_at, p.captured_at)
  end
  from public.jobs j
  left join public.job_payments p on p.job_id = j.id
  where j.id = target_job;
$$;

revoke all on function public.booking_completed_at(uuid) from public, anon, authenticated;
grant execute on function public.booking_completed_at(uuid) to service_role;

create or replace function public.my_payout_wait()
returns interval
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  delay_hours integer;
  delay_seconds integer;
begin
  if auth.uid() is null then
    return null;
  end if;
  if public.driver_completed_jobs(auth.uid()) < 5 then
    return interval '24 hours';
  end if;
  select payout_delay_hours, payout_delay_seconds
  into delay_hours, delay_seconds
  from public.platform_settings
  where id = 1;
  if delay_seconds is not null then
    return make_interval(secs => delay_seconds);
  end if;
  return make_interval(hours => coalesce(delay_hours, 24));
end;
$$;

create or replace function public.post_driver_earnings(target_job uuid, available_on timestamptz)
returns void
language plpgsql
security definer
set search_path = public
as $function$
declare
  job_row public.jobs%rowtype;
  amount integer;
  next_status text;
  reason text;
  payouts_on boolean;
  completed_at timestamptz;
  delay_hours integer;
  delay_seconds integer;
  next_hold timestamptz;
begin
  select * into job_row from public.jobs where id = target_job for update;
  if not found or job_row.payment_status is distinct from 'captured' or job_row.assigned_driver_id is null then
    return;
  end if;
  if job_row.status is distinct from 'completed' then
    return;
  end if;
  amount := job_row.driver_pay_cents;
  if amount is null or amount <= 0 then
    return;
  end if;

  select coalesce(payouts_enabled, false) and coalesce(transfers_active, false) into payouts_on
  from public.driver_connect_accounts
  where driver_id = job_row.assigned_driver_id
    and livemode = coalesce((select stripe_livemode from public.job_payments where job_id = target_job), false);

  completed_at := public.booking_completed_at(target_job);
  select payout_delay_hours, payout_delay_seconds
  into delay_hours, delay_seconds
  from public.platform_settings
  where id = 1;
  if completed_at is null then
    next_hold := null;
  elsif public.driver_completed_jobs(job_row.assigned_driver_id) < 5 then
    next_hold := completed_at + interval '24 hours';
  elsif delay_seconds is not null then
    next_hold := completed_at + make_interval(secs => delay_seconds);
  else
    next_hold := completed_at + make_interval(hours => coalesce(delay_hours, 24));
  end if;

  if exists (select 1 from public.job_disputes where job_id = target_job and payout_hold) then
    next_status := 'held';
    reason := 'A problem report is open';
  elsif exists (select 1 from public.card_disputes where job_id = target_job and outcome is null) then
    next_status := 'held';
    reason := 'A card dispute is open';
  elsif not coalesce(payouts_on, false) then
    next_status := 'held_until_onboarding';
    reason := 'Needs payout setup';
  elsif public.driver_completed_jobs(job_row.assigned_driver_id) < 5 then
    next_status := 'pending';
    reason := 'Earnings stay held for 24 hours after a new driver finishes a job';
  else
    next_status := 'pending';
    reason := null;
  end if;

  insert into public.ledger_entries (
    job_id, driver_id, amount_cents, status, hold_reason, available_on, hold_until, entry_kind
  ) values (
    target_job, job_row.assigned_driver_id, amount, next_status, reason, available_on, next_hold, 'base'
  )
  on conflict (job_id) where entry_kind = 'base' do update
    set amount_cents = excluded.amount_cents,
        updated_at = now()
    where public.ledger_entries.amount_cents is distinct from excluded.amount_cents
      and public.ledger_entries.entry_kind = 'base'
      and public.ledger_entries.stripe_transfer_id is null
      and public.ledger_entries.external_method is null;
end;
$function$;

create or replace function public.refresh_ledger_readiness()
returns void
language plpgsql
security definer
set search_path = public
as $function$
declare
  delay_hours integer;
  delay_seconds integer;
begin
  select payout_delay_hours, payout_delay_seconds
  into delay_hours, delay_seconds
  from public.platform_settings
  where id = 1;

  update public.ledger_entries as entry
  set status = case
      when exists (
        select 1 from public.job_disputes
        where job_id = entry.job_id and payout_hold
      ) then 'held'
      when exists (
        select 1 from public.card_disputes
        where job_id = entry.job_id and outcome is null
      ) then 'held'
      when not exists (
        select 1 from public.driver_connect_accounts
        where driver_id = entry.driver_id and payouts_enabled
      ) then 'held_until_onboarding'
      when entry.available_on is not null
        and entry.available_on <= now()
        and entry.amount_cents > 0
        and exists (
          select 1 from public.jobs
          where jobs.id = entry.job_id
            and (
              jobs.status = 'completed'
              or (jobs.status = 'cancelled' and jobs.payment_status = 'captured')
            )
            and (
              (entry.hold_until is not null and entry.hold_until <= now())
              or (
                entry.hold_until is null
                and public.driver_completed_jobs(entry.driver_id) >= 5
                and public.booking_completed_at(jobs.id) <= now() - case
                  when delay_seconds is not null then make_interval(secs => delay_seconds)
                  else make_interval(hours => coalesce(delay_hours, 24))
                end
              )
            )
        ) then 'ready'
      else 'pending'
    end,
    hold_reason = case
      when exists (
        select 1 from public.job_disputes
        where job_id = entry.job_id and payout_hold
      ) then 'A problem report is open'
      when exists (
        select 1 from public.card_disputes
        where job_id = entry.job_id and outcome is null
      ) then 'A card dispute is open'
      when not exists (
        select 1 from public.driver_connect_accounts
        where driver_id = entry.driver_id and payouts_enabled
      ) then 'Finish payout setup before a transfer can be sent'
      when entry.hold_until is not null and entry.hold_until > now()
        and (
          entry.hold_reason like '%new driver%'
          or public.driver_completed_jobs(entry.driver_id) < 5
        ) then 'Earnings stay held for 24 hours after a new driver finishes a job'
      when entry.available_on is null or entry.available_on > now() then 'Waiting for the card payment to become available'
      else null
    end,
    updated_at = now()
  where entry.status in ('pending', 'held', 'held_until_onboarding', 'ready')
    and entry.stripe_transfer_id is null
    and entry.external_method is null;
end;
$function$;

do $$
declare
  missing integer;
  adjusted integer;
begin
  select count(*) into missing
  from public.ledger_entries as entry
  where entry.hold_reason = 'Earnings stay held for 48 hours after a new driver finishes a job'
    and entry.status in ('pending', 'ready')
    and entry.stripe_transfer_id is null
    and entry.external_method is null
    and not exists (
      select 1 from public.job_disputes
      where job_id = entry.job_id and payout_hold and resolved_at is null
    )
    and not exists (
      select 1 from public.card_disputes
      where job_id = entry.job_id and outcome is null
    )
    and public.booking_completed_at(entry.job_id) is null;
  if missing > 0 then
    raise exception 'a pending new-driver hold has no completion time';
  end if;

  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  select
    null,
    'adjust_new_driver_hold',
    'ledger_entry',
    entry.id,
    jsonb_build_object(
      'job_id', entry.job_id,
      'amount_cents', entry.amount_cents,
      'previous_reason', entry.hold_reason,
      'stripe_available_on', entry.available_on,
      'completed_at', public.booking_completed_at(entry.job_id),
      'hold_until', public.booking_completed_at(entry.job_id) + interval '24 hours'
    )
  from public.ledger_entries as entry
  where entry.hold_reason = 'Earnings stay held for 48 hours after a new driver finishes a job'
    and entry.status in ('pending', 'ready')
    and entry.stripe_transfer_id is null
    and entry.external_method is null
    and not exists (
      select 1 from public.job_disputes
      where job_id = entry.job_id and payout_hold and resolved_at is null
    )
    and not exists (
      select 1 from public.card_disputes
      where job_id = entry.job_id and outcome is null
    );

  update public.ledger_entries as entry
  set hold_until = public.booking_completed_at(entry.job_id) + interval '24 hours',
      hold_reason = 'Earnings stay held for 24 hours after a new driver finishes a job',
      updated_at = now()
  where entry.hold_reason = 'Earnings stay held for 48 hours after a new driver finishes a job'
    and entry.status in ('pending', 'ready')
    and entry.stripe_transfer_id is null
    and entry.external_method is null
    and not exists (
      select 1 from public.job_disputes
      where job_id = entry.job_id and payout_hold and resolved_at is null
    )
    and not exists (
      select 1 from public.card_disputes
      where job_id = entry.job_id and outcome is null
    );
  get diagnostics adjusted = row_count;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (null, 'adjust_new_driver_hold_count', 'ledger', null, jsonb_build_object('adjusted', adjusted));
end $$;

do $$
declare
  src text := pg_get_functiondef('public.notify_on_job()'::regprocedure);
begin
  if src not like '%Confirm your delivery. If you do not respond, this finishes 24 hours after delivery.%' then
    raise exception 'delivery confirmation text was not found';
  end if;
  execute replace(
    src,
    'Confirm your delivery. If you do not respond, this finishes 24 hours after delivery.',
    'Pickuply: Your delivery is complete! Please confirm you received your items: https://pickuplyapp.com/jobs/'' || new.id::text || '''
  );
end $$;

create or replace function public.confirmation_payout_ready()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'ledger_entries'
      and column_name = 'hold_until'
  );
$$;

revoke all on function public.confirmation_payout_ready() from public, anon, authenticated;
grant execute on function public.confirmation_payout_ready() to service_role;
