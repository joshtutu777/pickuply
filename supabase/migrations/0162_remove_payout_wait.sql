-- Drivers no longer wait on an internal clock before a transfer.
-- Completed-delivery count and the platform payout delay are not transfer gates.
-- A transfer still waits for captured payment, Stripe funds, an eligible Connect account,
-- and a clear dispute record. This does not send a transfer or change an amount.

create or replace function public.my_payout_wait()
returns interval
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return null;
  end if;
  return interval '0';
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

  if exists (select 1 from public.job_disputes where job_id = target_job and payout_hold) then
    next_status := 'held';
    reason := 'A problem report is open';
  elsif exists (select 1 from public.card_disputes where job_id = target_job and outcome is null) then
    next_status := 'held';
    reason := 'A card dispute is open';
  elsif not coalesce(payouts_on, false) then
    next_status := 'held_until_onboarding';
    reason := 'Needs payout setup';
  elsif available_on is null or available_on > now() then
    next_status := 'pending';
    reason := 'Waiting for the card payment to become available';
  else
    next_status := 'pending';
    reason := null;
  end if;

  insert into public.ledger_entries (
    job_id, driver_id, amount_cents, status, hold_reason, available_on, hold_until, entry_kind
  ) values (
    target_job, job_row.assigned_driver_id, amount, next_status, reason, available_on, null, 'base'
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
begin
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
      when entry.available_on is null or entry.available_on > now() then 'Waiting for the card payment to become available'
      else null
    end,
    hold_until = case
      when exists (
        select 1 from public.job_disputes
        where job_id = entry.job_id and payout_hold
      ) then entry.hold_until
      when exists (
        select 1 from public.card_disputes
        where job_id = entry.job_id and outcome is null
      ) then entry.hold_until
      else null
    end,
    updated_at = now()
  where entry.status in ('pending', 'held', 'held_until_onboarding', 'ready')
    and entry.stripe_transfer_id is null
    and entry.external_method is null;
end;
$function$;

insert into public.audit_log (actor_id, action, target_type, target_id, data)
select
  null,
  'remove_internal_payout_wait',
  'ledger_entry',
  entry.id,
  jsonb_build_object(
    'job_id', entry.job_id,
    'amount_cents', entry.amount_cents,
    'previous_status', entry.status,
    'previous_reason', entry.hold_reason,
    'previous_hold_until', entry.hold_until,
    'available_on', entry.available_on
  )
from public.ledger_entries as entry
where entry.status in ('pending', 'ready')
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
  and (
    entry.hold_until is not null
    or entry.hold_reason like '%new driver%'
    or entry.hold_reason like '%48 hours%'
    or entry.hold_reason like '%24 hours%'
  );

update public.ledger_entries as entry
set hold_until = null,
    hold_reason = case
      when entry.available_on is null or entry.available_on > now()
        then 'Waiting for the card payment to become available'
      else null
    end,
    updated_at = now()
where entry.status in ('pending', 'ready')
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
  and (
    entry.hold_until is not null
    or entry.hold_reason like '%new driver%'
    or entry.hold_reason like '%48 hours%'
    or entry.hold_reason like '%24 hours%'
  );

select public.refresh_ledger_readiness();

create or replace function public.payout_wait_removed()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select position('driver_completed_jobs' in pg_get_functiondef('public.refresh_ledger_readiness()'::regprocedure)) = 0
    and position('available_on <= now()' in pg_get_functiondef('public.refresh_ledger_readiness()'::regprocedure)) > 0
    and position('job_disputes' in pg_get_functiondef('public.refresh_ledger_readiness()'::regprocedure)) > 0
    and position('driver_completed_jobs' in pg_get_functiondef('public.post_driver_earnings(uuid, timestamptz)'::regprocedure)) = 0;
$$;

revoke all on function public.payout_wait_removed() from public, anon, authenticated;
grant execute on function public.payout_wait_removed() to service_role;

notify pgrst, 'reload schema';
