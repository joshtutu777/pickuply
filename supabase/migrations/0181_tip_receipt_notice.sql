-- Tip confirmation also tells the customer, once.
-- A webhook retry or a second confirmation does not send the notice again.
-- This does not change a booking payment, commission, or base driver earnings.

create or replace function public.confirm_tip_payment(
  target_tip uuid,
  payment_intent text,
  charge_id text,
  fee_cents integer,
  live boolean,
  available_on timestamptz default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  tip_row public.job_tips%rowtype;
  job_row public.jobs%rowtype;
  customer_name text;
  dollars text;
  net_cents integer;
  mode_live boolean;
  next_status text;
  reason text;
  payouts_on boolean;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  select payments_mode = 'live' into mode_live from public.platform_settings where id = 1;
  if coalesce(live, false) is distinct from coalesce(mode_live, false) then
    raise exception 'this tip does not match the payment mode';
  end if;
  select * into tip_row from public.job_tips where id = target_tip for update;
  if not found then
    raise exception 'tip not found';
  end if;
  if tip_row.stripe_payment_intent_id is not null and tip_row.stripe_payment_intent_id is distinct from payment_intent then
    raise exception 'this tip already has a payment';
  end if;
  if tip_row.paid_at is not null then
    if tip_row.stripe_fee_cents is null and fee_cents is not null then
      update public.job_tips
      set stripe_fee_cents = fee_cents,
          available_on = coalesce(public.job_tips.available_on, confirm_tip_payment.available_on),
          updated_at = now()
      where id = target_tip;
    end if;
    return 'duplicate';
  end if;
  select * into job_row from public.jobs where id = tip_row.job_id for update;
  if job_row.status is distinct from 'completed'
     or job_row.payment_status is distinct from 'captured'
     or job_row.assigned_driver_id is distinct from tip_row.driver_id
     or job_row.customer_id is distinct from tip_row.customer_id then
    raise exception 'this tip is not for a confirmed completed booking';
  end if;
  if job_row.is_test and coalesce(live, false) then
    raise exception 'a test job cannot take a live charge';
  end if;
  net_cents := greatest(tip_row.amount_cents - tip_row.refunded_cents, 0);
  update public.job_tips
  set status = case when refunded_cents >= amount_cents then 'refunded' else 'succeeded' end,
      stripe_payment_intent_id = payment_intent,
      stripe_charge_id = charge_id,
      stripe_fee_cents = fee_cents,
      stripe_livemode = live,
      available_on = confirm_tip_payment.available_on,
      paid_at = now(),
      updated_at = now()
  where id = target_tip;

  select coalesce(payouts_enabled, false) and coalesce(transfers_active, false) into payouts_on
  from public.driver_connect_accounts
  where driver_id = tip_row.driver_id
    and livemode = coalesce(live, false);

  if tip_row.dispute_open then
    next_status := 'held';
    reason := 'A card dispute is open';
  elsif exists (select 1 from public.job_disputes where job_id = tip_row.job_id and payout_hold) then
    next_status := 'held';
    reason := 'A problem report is open';
  elsif not coalesce(payouts_on, false) then
    next_status := 'held_until_onboarding';
    reason := 'Needs payout setup';
  else
    next_status := 'pending';
    reason := case
      when confirm_tip_payment.available_on is null or confirm_tip_payment.available_on > now()
        then 'Waiting for the card payment to become available'
      else null
    end;
  end if;

  insert into public.ledger_entries (
    job_id, driver_id, amount_cents, status, hold_reason, available_on, entry_kind, tip_id
  ) values (
    tip_row.job_id, tip_row.driver_id, net_cents, next_status, reason,
    confirm_tip_payment.available_on, 'tip', target_tip
  )
  on conflict (tip_id) do nothing;

  if net_cents = 0 then
    return 'paid';
  end if;
  select coalesce(nullif(split_part(btrim(full_name), ' ', 1), ''), 'Your customer')
  into customer_name
  from public.profiles
  where id = tip_row.customer_id;
  dollars := case
    when net_cents % 100 = 0 then '$' || (net_cents / 100)::text
    else '$' || to_char(net_cents / 100.0, 'FM999990.00')
  end;
  perform public.enqueue_notification(
    tip_row.driver_id,
    tip_row.job_id,
    'tip',
    'You got a tip',
    'You got a ' || dollars || ' tip from ' || customer_name || '!',
    '/driver/earnings',
    'tip:' || target_tip::text
  );
  perform public.enqueue_notification(
    tip_row.customer_id,
    tip_row.job_id,
    'tip_receipt',
    'Tip paid',
    'Your ' || dollars || ' tip is paid. 100% goes to your driver. Your receipt is on this booking.',
    '/jobs/' || tip_row.job_id::text,
    'tip-receipt:' || target_tip::text
  );
  return 'paid';
end;
$$;

revoke all on function public.confirm_tip_payment(uuid, text, text, integer, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.confirm_tip_payment(uuid, text, text, integer, boolean, timestamptz) to service_role;

notify pgrst, 'reload schema';
