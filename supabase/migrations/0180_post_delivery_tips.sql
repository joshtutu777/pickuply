-- Permanent post-delivery tips.
-- Reuses the existing tip tables when they are already present.
-- Does not change a booking payment, commission, or base driver earnings.
-- Does not charge or complete the historical unpaid tip rows.
-- A tip is credited only after a verified successful Stripe payment.
-- Pickuply takes no commission. The driver receives 100% of the tip.
-- Stripe's fee is recorded separately and is not deducted from the driver.

create table if not exists public.job_tips (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs (id),
  customer_id uuid not null references public.profiles (id),
  driver_id uuid not null references public.profiles (id),
  amount_cents integer not null check (amount_cents >= 100 and amount_cents <= 20000),
  status text not null check (status in ('pending', 'requires_action', 'succeeded', 'failed', 'refunded')),
  stripe_payment_intent_id text unique,
  stripe_charge_id text,
  stripe_fee_cents integer,
  refunded_cents integer not null default 0 check (refunded_cents >= 0),
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint job_tips_refund_cap check (refunded_cents <= amount_cents)
);

create table if not exists public.tip_refunds (
  id uuid primary key default gen_random_uuid(),
  tip_id uuid not null references public.job_tips (id),
  amount_cents integer not null check (amount_cents > 0),
  reason text not null,
  status text not null check (status in ('pending', 'succeeded', 'failed')),
  stripe_refund_id text unique,
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now()
);

create table if not exists public.deferred_tip_refunds (
  stripe_refund_id text primary key check (stripe_refund_id ~ '^re_[A-Za-z0-9]+$'),
  tip_refund_id uuid not null,
  amount_cents integer not null check (amount_cents > 0),
  succeeded boolean not null,
  applied_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.job_tips
  add column if not exists checkout_session_id text,
  add column if not exists stripe_livemode boolean,
  add column if not exists available_on timestamptz,
  add column if not exists dispute_id text,
  add column if not exists dispute_open boolean not null default false;

alter table public.ledger_entries
  add column if not exists entry_kind text not null default 'base',
  add column if not exists tip_id uuid;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'ledger_entries_entry_kind_check'
      and conrelid = 'public.ledger_entries'::regclass
  ) then
    alter table public.ledger_entries
      add constraint ledger_entries_entry_kind_check check (entry_kind in ('base', 'tip'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'ledger_entries_tip_id_fkey'
      and conrelid = 'public.ledger_entries'::regclass
  ) then
    alter table public.ledger_entries
      add constraint ledger_entries_tip_id_fkey foreign key (tip_id) references public.job_tips (id);
  end if;
end $$;

alter table public.ledger_entries drop constraint if exists ledger_entries_job_id_key;
create unique index if not exists ledger_entries_one_base
  on public.ledger_entries (job_id) where entry_kind = 'base';
create unique index if not exists ledger_entries_tip_id_key
  on public.ledger_entries (tip_id);
create unique index if not exists job_tips_one_collected
  on public.job_tips (job_id) where paid_at is not null;
create unique index if not exists job_tips_one_open
  on public.job_tips (job_id) where status in ('pending', 'requires_action');
create index if not exists job_tips_job_id_idx on public.job_tips (job_id);
create index if not exists job_tips_driver_id_idx on public.job_tips (driver_id);
create index if not exists job_tips_customer_id_idx on public.job_tips (customer_id);
create index if not exists job_tips_charge_id_idx on public.job_tips (stripe_charge_id);
create index if not exists tip_refunds_tip_id_idx on public.tip_refunds (tip_id);

alter table public.job_tips enable row level security;
alter table public.tip_refunds enable row level security;
alter table public.deferred_tip_refunds enable row level security;

-- The customer, the tipped driver, and an admin can read a tip. Nobody else can.
drop policy if exists job_tips_read on public.job_tips;
create policy job_tips_read on public.job_tips
  for select to authenticated
  using (customer_id = auth.uid() or driver_id = auth.uid() or is_admin());

-- An admin can read every tip refund. The customer can read refunds of their own tip.
drop policy if exists tip_refund_read on public.tip_refunds;
create policy tip_refund_read on public.tip_refunds
  for select to authenticated
  using (
    is_admin()
    or exists (
      select 1 from public.job_tips
      where job_tips.id = tip_refunds.tip_id
        and job_tips.customer_id = auth.uid()
    )
  );

-- Only an admin can read a delayed tip-refund record.
drop policy if exists deferred_tip_refunds_admin_read on public.deferred_tip_refunds;
create policy deferred_tip_refunds_admin_read on public.deferred_tip_refunds
  for select to authenticated
  using (is_admin());

revoke all on table public.job_tips from public, anon, authenticated;
revoke all on table public.tip_refunds from public, anon, authenticated;
revoke all on table public.deferred_tip_refunds from public, anon, authenticated;
grant select on table public.job_tips to authenticated;
grant select on table public.tip_refunds to authenticated;
grant select on table public.deferred_tip_refunds to authenticated;
grant all on table public.job_tips to service_role;
grant all on table public.tip_refunds to service_role;
grant all on table public.deferred_tip_refunds to service_role;

create or replace function public.tip_window_open(confirmed_at timestamptz)
returns boolean
language sql
stable
as $$
  select confirmed_at is not null and confirmed_at >= now() - interval '7 days';
$$;

create or replace function public.tip_eligibility(target_job uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  job_row public.jobs%rowtype;
  paid public.job_tips%rowtype;
  open_tip public.job_tips%rowtype;
begin
  if auth.uid() is null then
    return jsonb_build_object('eligible', false, 'reason', 'sign in required');
  end if;
  select * into job_row from public.jobs where id = target_job;
  if not found then
    return jsonb_build_object('eligible', false, 'reason', 'job not found');
  end if;
  if job_row.customer_id is distinct from auth.uid() and not public.is_admin() then
    return jsonb_build_object('eligible', false, 'reason', 'only the customer can tip');
  end if;
  if job_row.status is distinct from 'completed'
     or job_row.payment_status is distinct from 'captured'
     or job_row.assigned_driver_id is null
     or job_row.customer_confirmed_at is null then
    return jsonb_build_object('eligible', false, 'reason', 'a tip is available after delivery is confirmed');
  end if;
  select * into paid from public.job_tips where job_id = target_job and paid_at is not null;
  if found then
    return jsonb_build_object(
      'eligible', false,
      'reason', 'this job already has a tip',
      'tip_id', paid.id,
      'amount_cents', paid.amount_cents,
      'status', paid.status,
      'paid_at', paid.paid_at,
      'refunded_cents', paid.refunded_cents
    );
  end if;
  if not public.tip_window_open(job_row.customer_confirmed_at) then
    return jsonb_build_object('eligible', false, 'reason', 'the tip window has closed');
  end if;
  select * into open_tip
  from public.job_tips
  where job_id = target_job and status in ('pending', 'requires_action');
  return jsonb_build_object(
    'eligible', true,
    'reason', null,
    'driver_id', job_row.assigned_driver_id,
    'confirmed_at', job_row.customer_confirmed_at,
    'open_tip_id', open_tip.id,
    'open_amount_cents', open_tip.amount_cents,
    'checkout_session_id', open_tip.checkout_session_id
  );
end;
$$;

create or replace function public.begin_tip(target_job uuid, amount_cents integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  job_row public.jobs%rowtype;
  existing public.job_tips%rowtype;
  created public.job_tips%rowtype;
begin
  if auth.uid() is null then
    raise exception 'sign in required';
  end if;
  if amount_cents is null or amount_cents < 100 or amount_cents > 20000 then
    raise exception 'a tip must be from $1 to $200';
  end if;
  select * into job_row from public.jobs where id = target_job for update;
  if not found then
    raise exception 'job not found';
  end if;
  if job_row.customer_id is distinct from auth.uid() then
    raise exception 'only the customer can tip';
  end if;
  if job_row.status is distinct from 'completed'
     or job_row.payment_status is distinct from 'captured'
     or job_row.assigned_driver_id is null
     or job_row.customer_confirmed_at is null then
    raise exception 'a tip is available after delivery is confirmed';
  end if;
  if job_row.assigned_driver_id = auth.uid() then
    raise exception 'you cannot tip yourself';
  end if;
  if not public.tip_window_open(job_row.customer_confirmed_at) then
    raise exception 'the tip window has closed';
  end if;
  if exists (
    select 1 from public.job_tips
    where job_id = target_job and paid_at is not null
  ) then
    raise exception 'this job already has a tip';
  end if;
  select * into existing
  from public.job_tips
  where job_id = target_job and status in ('pending', 'requires_action')
  for update;
  if found then
    if existing.amount_cents is distinct from amount_cents then
      if existing.stripe_payment_intent_id is not null then
        raise exception 'a tip is already in progress';
      end if;
      update public.job_tips
      set amount_cents = begin_tip.amount_cents, updated_at = now()
      where id = existing.id
      returning * into existing;
    end if;
    return jsonb_build_object(
      'tip_id', existing.id,
      'amount_cents', existing.amount_cents,
      'status', existing.status,
      'driver_id', existing.driver_id,
      'checkout_session_id', existing.checkout_session_id
    );
  end if;
  insert into public.job_tips (job_id, customer_id, driver_id, amount_cents, status)
  values (target_job, job_row.customer_id, job_row.assigned_driver_id, amount_cents, 'pending')
  returning * into created;
  return jsonb_build_object(
    'tip_id', created.id,
    'amount_cents', created.amount_cents,
    'status', created.status,
    'driver_id', created.driver_id,
    'checkout_session_id', created.checkout_session_id
  );
end;
$$;

create or replace function public.record_tip_checkout(target_tip uuid, session_id text, payment_intent text, live boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  update public.job_tips
  set checkout_session_id = session_id,
      stripe_payment_intent_id = coalesce(stripe_payment_intent_id, payment_intent),
      stripe_livemode = live,
      updated_at = now()
  where id = target_tip
    and paid_at is null
    and status in ('pending', 'requires_action');
end;
$$;

create or replace function public.note_tip_intent(target_tip uuid, payment_intent text, next_status text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  if next_status not in ('pending', 'requires_action', 'failed') then
    raise exception 'that tip status is not valid';
  end if;
  update public.job_tips
  set stripe_payment_intent_id = coalesce(stripe_payment_intent_id, payment_intent),
      status = case when paid_at is null then next_status else status end,
      updated_at = now()
  where id = target_tip
    and (stripe_payment_intent_id is null or stripe_payment_intent_id = payment_intent);
end;
$$;

create or replace function public.fail_tip(target_tip uuid, payment_intent text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  update public.job_tips
  set status = 'failed',
      checkout_session_id = null,
      updated_at = now()
  where id = target_tip
    and paid_at is null
    and (payment_intent is null or stripe_payment_intent_id is null or stripe_payment_intent_id = payment_intent);
end;
$$;

drop function if exists public.confirm_tip_payment(uuid, text, text, integer, boolean);
drop function if exists public.confirm_tip_payment(uuid, text, text, integer, boolean, timestamptz);

create function public.confirm_tip_payment(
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
  return 'paid';
end;
$$;

create or replace function public.note_tip_dispute(charge_id text, dispute_id text, dispute_open boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  tip_row public.job_tips%rowtype;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  select * into tip_row from public.job_tips where stripe_charge_id = charge_id for update;
  if not found then
    return;
  end if;
  update public.job_tips
  set dispute_id = note_tip_dispute.dispute_id,
      dispute_open = note_tip_dispute.dispute_open,
      updated_at = now()
  where id = tip_row.id;
  update public.ledger_entries
  set status = case
        when note_tip_dispute.dispute_open then 'held'
        when status = 'held' and stripe_transfer_id is null then 'pending'
        else status
      end,
      hold_reason = case
        when note_tip_dispute.dispute_open then 'A card dispute is open'
        when hold_reason = 'A card dispute is open' then null
        else hold_reason
      end,
      updated_at = now()
  where tip_id = tip_row.id
    and stripe_transfer_id is null
    and external_method is null;
end;
$$;

create or replace function public.begin_tip_refund(target_tip uuid, amount_cents integer, reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  tip_row public.job_tips%rowtype;
  ledger_row public.ledger_entries%rowtype;
  refund_id uuid;
  remaining integer;
begin
  if not public.is_admin() then
    raise exception 'only an admin can refund a tip';
  end if;
  if amount_cents is null or amount_cents <= 0 or length(btrim(coalesce(reason, ''))) < 3 then
    raise exception 'enter an amount and a reason';
  end if;
  select * into tip_row from public.job_tips where id = target_tip for update;
  if not found or tip_row.paid_at is null or tip_row.stripe_charge_id is null then
    raise exception 'this tip cannot be refunded';
  end if;
  remaining := tip_row.amount_cents - tip_row.refunded_cents;
  if amount_cents > remaining then
    raise exception 'that refund is larger than the tip';
  end if;
  insert into public.tip_refunds (tip_id, amount_cents, reason, status, created_by)
  values (target_tip, amount_cents, left(btrim(reason), 500), 'pending', auth.uid())
  returning id into refund_id;
  select * into ledger_row from public.ledger_entries where tip_id = target_tip;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (
    auth.uid(), 'request_tip_refund', 'job_tip', target_tip,
    jsonb_build_object('refund_id', refund_id, 'amount_cents', amount_cents)
  );
  return jsonb_build_object(
    'refund_id', refund_id,
    'charge_id', tip_row.stripe_charge_id,
    'amount_cents', amount_cents,
    'transferred', ledger_row.status = 'transferred',
    'livemode', tip_row.stripe_livemode
  );
end;
$$;

create or replace function public.apply_tip_refund(target_refund uuid, stripe_refund_id text, succeeded boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  refund_row public.tip_refunds%rowtype;
  tip_row public.job_tips%rowtype;
  ledger_row public.ledger_entries%rowtype;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  select * into refund_row from public.tip_refunds where id = target_refund for update;
  if not found then
    raise exception 'tip refund not found';
  end if;
  if refund_row.status = 'succeeded' then
    return;
  end if;
  if not succeeded then
    update public.tip_refunds
    set status = 'failed', stripe_refund_id = coalesce(tip_refunds.stripe_refund_id, apply_tip_refund.stripe_refund_id)
    where id = target_refund;
    return;
  end if;
  select * into tip_row from public.job_tips where id = refund_row.tip_id for update;
  if refund_row.amount_cents > tip_row.amount_cents - tip_row.refunded_cents then
    raise exception 'that refund is larger than the tip';
  end if;
  update public.job_tips
  set refunded_cents = refunded_cents + refund_row.amount_cents,
      status = case
        when refunded_cents + refund_row.amount_cents = amount_cents then 'refunded'
        else status
      end,
      updated_at = now()
  where id = tip_row.id;
  update public.tip_refunds
  set status = 'succeeded', stripe_refund_id = apply_tip_refund.stripe_refund_id
  where id = target_refund;
  select * into ledger_row from public.ledger_entries where tip_id = tip_row.id for update;
  if ledger_row.id is null then
    return;
  end if;
  if ledger_row.status = 'transferred' then
    insert into public.recovery_obligations (ledger_id, job_id, driver_id, amount_cents, status, reason)
    values (
      ledger_row.id, ledger_row.job_id, ledger_row.driver_id, refund_row.amount_cents,
      'recovery_due', 'tip refund ' || target_refund::text
    );
  else
    update public.ledger_entries
    set amount_cents = greatest(amount_cents - refund_row.amount_cents, 0),
        updated_at = now()
    where id = ledger_row.id;
  end if;
end;
$$;

create or replace function public.refresh_ledger_readiness()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.ledger_entries as entry
  set status = case
      when exists (
        select 1 from public.job_disputes
        where job_id = entry.job_id and payout_hold
      ) then 'held'
      when entry.entry_kind = 'tip' and exists (
        select 1 from public.job_tips
        where id = entry.tip_id and dispute_open
      ) then 'held'
      when entry.entry_kind is distinct from 'tip' and exists (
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
      when entry.entry_kind = 'tip' and exists (
        select 1 from public.job_tips
        where id = entry.tip_id and dispute_open
      ) then 'A card dispute is open'
      when entry.entry_kind is distinct from 'tip' and exists (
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
      when entry.entry_kind = 'tip' and exists (
        select 1 from public.job_tips
        where id = entry.tip_id and dispute_open
      ) then entry.hold_until
      when entry.entry_kind is distinct from 'tip' and exists (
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
$$;

create or replace function public.ready_transfers(target_livemode boolean default false)
returns table (
  entry_id uuid,
  amount_cents integer,
  driver_id uuid,
  stripe_account_id text,
  charge_id text,
  job_id uuid
)
language sql
security definer
set search_path = public
as $$
  select
    ledger_entries.id,
    ledger_entries.amount_cents,
    ledger_entries.driver_id,
    driver_connect_accounts.stripe_account_id,
    coalesce(job_tips.stripe_charge_id, job_payments.charge_id),
    ledger_entries.job_id
  from public.ledger_entries
  join public.jobs on jobs.id = ledger_entries.job_id
  join public.driver_connect_accounts
    on driver_connect_accounts.driver_id = ledger_entries.driver_id
    and driver_connect_accounts.payouts_enabled
    and driver_connect_accounts.transfers_active
    and driver_connect_accounts.livemode = target_livemode
  left join public.job_payments on job_payments.job_id = ledger_entries.job_id
  left join public.job_tips on job_tips.id = ledger_entries.tip_id
  where ledger_entries.status = 'ready'
    and ledger_entries.amount_cents > 0
    and ledger_entries.stripe_transfer_id is null
    and (
      (
        ledger_entries.entry_kind = 'base'
        and job_payments.charge_id is not null
        and coalesce(job_payments.stripe_livemode, false) = target_livemode
      )
      or (
        ledger_entries.entry_kind = 'tip'
        and job_tips.status = 'succeeded'
        and job_tips.stripe_charge_id is not null
        and coalesce(job_tips.stripe_livemode, false) = target_livemode
        and job_tips.available_on is not null
        and job_tips.available_on <= now()
        and job_tips.dispute_open is not true
      )
    )
    and not exists (
      select 1 from public.job_disputes
      where job_id = ledger_entries.job_id and payout_hold
    )
    and (
      ledger_entries.entry_kind = 'tip'
      or not exists (
        select 1 from public.card_disputes
        where job_id = ledger_entries.job_id and outcome is null
      )
    );
$$;

drop function if exists public.driver_earnings_board();

create function public.driver_earnings_board()
returns table (
  ledger_id uuid,
  job_id uuid,
  amount_cents integer,
  status text,
  hold_reason text,
  available_on timestamptz,
  transfer_status text,
  recorded_at timestamptz,
  transferred_at timestamptz,
  area text,
  service text,
  captured_at timestamptz,
  payout_id text,
  payout_status text,
  payout_amount_cents integer,
  allocation_cents integer,
  arrival_date date,
  payout_initiated_at timestamptz,
  payout_paid_at timestamptz,
  destination_bank text,
  destination_last4 text,
  failure_message text,
  previous_status text,
  failed_at timestamptz,
  failure_balance_transaction text,
  balance_transaction text,
  return_funds_available boolean,
  entry_kind text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    ledger.id,
    ledger.job_id,
    ledger.amount_cents,
    ledger.status,
    ledger.hold_reason,
    ledger.available_on,
    ledger.transfer_status,
    ledger.created_at,
    case when ledger.status = 'transferred' then ledger.updated_at else null end,
    job.pickup_area,
    job.service::text,
    case when ledger.entry_kind = 'tip' then tip.paid_at else payment.captured_at end,
    payout.stripe_payout_id,
    payout.status,
    payout.amount_cents,
    allocation.amount_cents,
    payout.arrival_date,
    payout.initiated_at,
    payout.paid_at,
    payout.destination_bank,
    payout.destination_last4,
    payout.failure_message,
    payout.previous_status,
    payout.failed_at,
    payout.failure_balance_transaction,
    payout.balance_transaction,
    payout.return_funds_available,
    ledger.entry_kind
  from public.ledger_entries ledger
  join public.jobs job on job.id = ledger.job_id
  left join public.job_tips tip on tip.id = ledger.tip_id
  left join lateral (
    select captured_at
    from public.job_payments
    where job_id = ledger.job_id
    order by captured_at desc nulls last
    limit 1
  ) payment on true
  left join lateral (
    select allocation.amount_cents, allocation.stripe_payout_id
    from public.driver_payout_allocations allocation
    join public.driver_bank_payouts payout on payout.stripe_payout_id = allocation.stripe_payout_id
    where allocation.ledger_id = ledger.id
      and payout.status in ('pending', 'in_transit', 'paid', 'failed', 'canceled')
    order by payout.created_at desc
    limit 1
  ) allocation on true
  left join public.driver_bank_payouts payout on payout.stripe_payout_id = allocation.stripe_payout_id
  where ledger.driver_id = auth.uid();
$$;

revoke all on function public.tip_window_open(timestamptz) from public, anon, authenticated;
revoke all on function public.tip_eligibility(uuid) from public, anon;
revoke all on function public.begin_tip(uuid, integer) from public, anon;
revoke all on function public.record_tip_checkout(uuid, text, text, boolean) from public, anon, authenticated;
revoke all on function public.note_tip_intent(uuid, text, text) from public, anon, authenticated;
revoke all on function public.fail_tip(uuid, text) from public, anon, authenticated;
revoke all on function public.confirm_tip_payment(uuid, text, text, integer, boolean, timestamptz) from public, anon, authenticated;
revoke all on function public.note_tip_dispute(text, text, boolean) from public, anon, authenticated;
revoke all on function public.begin_tip_refund(uuid, integer, text) from public, anon;
revoke all on function public.apply_tip_refund(uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.driver_earnings_board() from public, anon;
grant execute on function public.tip_eligibility(uuid) to authenticated;
grant execute on function public.begin_tip(uuid, integer) to authenticated;
grant execute on function public.begin_tip_refund(uuid, integer, text) to authenticated;
grant execute on function public.record_tip_checkout(uuid, text, text, boolean) to service_role;
grant execute on function public.note_tip_intent(uuid, text, text) to service_role;
grant execute on function public.fail_tip(uuid, text) to service_role;
grant execute on function public.confirm_tip_payment(uuid, text, text, integer, boolean, timestamptz) to service_role;
grant execute on function public.note_tip_dispute(text, text, boolean) to service_role;
grant execute on function public.apply_tip_refund(uuid, text, boolean) to service_role;
grant execute on function public.driver_earnings_board() to authenticated;
grant execute on function public.ready_transfers(boolean) to service_role;
grant execute on function public.refresh_ledger_readiness() to service_role;

notify pgrst, 'reload schema';
