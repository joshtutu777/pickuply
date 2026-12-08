-- Automated standard bank payouts stay off until a real admin turns them on.
-- A payout uses the connected account's available balance. It does not advance Pickuply funds.
-- Do not apply this file to the hosted project until the owner approves it.

alter table public.platform_settings
  add column automated_payouts_enabled boolean not null default false;

alter table public.driver_bank_payouts
  drop constraint driver_bank_payouts_status_check;

alter table public.driver_bank_payouts
  add constraint driver_bank_payouts_status_check
  check (status in ('pending', 'paid', 'failed', 'canceled'));

alter table public.driver_bank_payouts
  add column currency text not null default 'usd',
  add column method text,
  add column automatic boolean,
  add column arrival_date date,
  add column destination_bank text,
  add column destination_last4 text,
  add column fee_cents integer,
  add column failure_code text,
  add column failure_message text,
  add column initiated_at timestamptz,
  add column paid_at timestamptz,
  add column livemode boolean,
  add column source text not null default 'webhook',
  add column idempotency_key text,
  add column attempt_token text,
  add column notify boolean not null default false,
  add column updated_at timestamptz not null default now();

alter table public.driver_bank_payouts
  add constraint driver_bank_payouts_source check (source in ('webhook', 'api', 'historical')),
  add constraint driver_bank_payouts_last4 check (destination_last4 is null or destination_last4 ~ '^[0-9]{4}$'),
  add constraint driver_bank_payouts_fee check (fee_cents is null or fee_cents >= 0),
  add constraint driver_bank_payouts_currency check (currency = 'usd');

create table public.stripe_payout_claims (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.profiles (id),
  livemode boolean not null,
  amount_cents integer not null check (amount_cents > 0),
  currency text not null default 'usd' check (currency = 'usd'),
  idempotency_key text not null unique,
  attempt_token text not null unique,
  destination_id text,
  destination_last4 text,
  allocation jsonb not null default '[]'::jsonb,
  state text not null default 'sending',
  stripe_payout_id text unique,
  failure_kind text,
  failure_message text,
  block_released_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint stripe_payout_claims_state check (state in ('open', 'sending', 'ambiguous', 'recorded', 'failed', 'canceled')),
  constraint stripe_payout_claims_failure check (
    failure_kind is null or failure_kind in ('funding', 'permanent', 'uncertain', 'temporary', 'eligibility')
  ),
  constraint stripe_payout_claims_payout_id check (
    stripe_payout_id is null or stripe_payout_id ~ '^po_[A-Za-z0-9]+$'
  ),
  constraint stripe_payout_claims_last4 check (
    destination_last4 is null or destination_last4 ~ '^[0-9]{4}$'
  )
);

create unique index stripe_payout_claims_one_active
  on public.stripe_payout_claims (driver_id, livemode)
  where state in ('open', 'sending', 'ambiguous');

create table public.driver_payout_allocations (
  id uuid primary key default gen_random_uuid(),
  stripe_payout_id text not null references public.driver_bank_payouts (stripe_payout_id),
  ledger_id uuid not null references public.ledger_entries (id),
  amount_cents integer not null check (amount_cents > 0),
  created_at timestamptz not null default now(),
  unique (stripe_payout_id, ledger_id)
);

create index driver_payout_allocations_ledger on public.driver_payout_allocations (ledger_id);

create table public.payout_reconciliation_exceptions (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.profiles (id),
  stripe_payout_id text,
  amount_cents integer,
  reason text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  constraint payout_reconciliation_exceptions_reason check (char_length(btrim(reason)) between 1 and 300)
);

create unique index payout_reconciliation_exceptions_open
  on public.payout_reconciliation_exceptions (driver_id, coalesce(stripe_payout_id, ''), reason)
  where resolved_at is null;

alter table public.stripe_payout_claims enable row level security;
alter table public.driver_payout_allocations enable row level security;
alter table public.payout_reconciliation_exceptions enable row level security;

create policy stripe_payout_claims_read on public.stripe_payout_claims
  for select to authenticated
  using (driver_id = auth.uid() or public.is_admin());

create policy driver_payout_allocations_read on public.driver_payout_allocations
  for select to authenticated
  using (
    public.is_admin()
    or exists (
      select 1 from public.ledger_entries
      where ledger_entries.id = driver_payout_allocations.ledger_id
        and ledger_entries.driver_id = auth.uid()
    )
  );

create policy payout_reconciliation_exceptions_read on public.payout_reconciliation_exceptions
  for select to authenticated
  using (public.is_admin());

revoke all on public.stripe_payout_claims from public, anon, authenticated;
revoke all on public.driver_payout_allocations from public, anon, authenticated;
revoke all on public.payout_reconciliation_exceptions from public, anon, authenticated;
grant select on public.stripe_payout_claims to authenticated;
grant select on public.driver_payout_allocations to authenticated;
grant select on public.payout_reconciliation_exceptions to authenticated;

create or replace function public.ledger_payout_remaining(target_ledger uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select ledger.amount_cents - coalesce((
    select sum(allocation.amount_cents)::integer
    from public.driver_payout_allocations allocation
    join public.driver_bank_payouts payout on payout.stripe_payout_id = allocation.stripe_payout_id
    where allocation.ledger_id = ledger.id
      and payout.status in ('pending', 'paid')
  ), 0)
  from public.ledger_entries ledger
  where ledger.id = target_ledger;
$$;

create or replace function public.payout_failure_is_permanent(code text)
returns boolean
language sql
immutable
as $$
  select coalesce(code, '') in (
    'account_closed', 'account_frozen', 'bank_account_restricted', 'bank_ownership_changed',
    'could_not_process', 'debit_not_authorized', 'declined', 'incorrect_account_holder_name',
    'invalid_account_number', 'no_account', 'unsupported_card'
  );
$$;

create or replace function public.next_payout_status(current_status text, incoming_status text)
returns text
language sql
immutable
as $$
  select case
    when incoming_status not in ('pending', 'paid', 'failed', 'canceled') then current_status
    when current_status is null then incoming_status
    when current_status in ('paid', 'failed') then current_status
    when current_status = 'canceled' and incoming_status = 'pending' then current_status
    else incoming_status
  end;
$$;

create or replace function public.payout_money(cents integer)
returns text
language sql
immutable
as $$
  select case
    when cents is null then ''
    when cents % 100 = 0 then '$' || (cents / 100)::text
    else '$' || trim(to_char(cents / 100.0, 'FM999999990.00'))
  end;
$$;

create or replace function public.note_payout_exception(
  target_driver uuid,
  payout_id text,
  amount_cents integer,
  reason text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.payout_reconciliation_exceptions (driver_id, stripe_payout_id, amount_cents, reason)
  values (target_driver, nullif(payout_id, ''), amount_cents, left(btrim(reason), 300))
  on conflict do nothing;
end;
$$;

create or replace function public.payout_driver_blocked(target_driver uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.payout_reconciliation_exceptions
    where driver_id = target_driver and resolved_at is null
  );
$$;

create or replace function public.classify_payout_match(target_driver uuid, target_amount integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  row_count integer;
  match_count integer := 0;
  matched jsonb;
begin
  if target_amount is null or target_amount <= 0 then
    return jsonb_build_object('outcome', 'none');
  end if;
  select count(*) into row_count
  from public.ledger_entries
  where driver_id = target_driver
    and status = 'transferred'
    and stripe_transfer_id is not null
    and external_method is null
    and public.ledger_payout_remaining(id) = amount_cents
    and public.ledger_payout_remaining(id) > 0;
  if row_count > 12 then
    return jsonb_build_object('outcome', 'too_many');
  end if;
  with recursive rows as (
    select id, public.ledger_payout_remaining(id) as amount_cents,
      row_number() over (order by created_at, id) as n
    from public.ledger_entries
    where driver_id = target_driver
      and status = 'transferred'
      and stripe_transfer_id is not null
      and external_method is null
      and public.ledger_payout_remaining(id) = amount_cents
      and public.ledger_payout_remaining(id) > 0
  ),
  subsets as (
    select jsonb_build_array(id) as ids, amount_cents as total, n from rows
    union all
    select subsets.ids || jsonb_build_array(rows.id), subsets.total + rows.amount_cents, rows.n
    from subsets
    join rows on rows.n > subsets.n
    where subsets.total < target_amount
  )
  select count(*)::integer,
    case when count(*) = 1 then (jsonb_agg(ids))->0 else null end
  into match_count, matched
  from subsets
  where total = target_amount;
  if match_count = 1 then
    return jsonb_build_object('outcome', 'unique', 'ledger_ids', matched);
  end if;
  if match_count > 1 then
    return jsonb_build_object('outcome', 'ambiguous');
  end if;
  return jsonb_build_object('outcome', 'none');
end;
$$;

create or replace function public.begin_payout_send(
  target_driver uuid,
  target_livemode boolean,
  amount_cents integer,
  destination_last4 text,
  destination_id text,
  confirm_absent boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  claim public.stripe_payout_claims%rowtype;
  plan jsonb := '[]'::jsonb;
  left_cents integer;
  take integer;
  row record;
  claim_id uuid;
  token text;
  key text;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only the payout scheduler can start a payout';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(target_driver::text || ':' || target_livemode::text, 0));

  select * into claim
  from public.stripe_payout_claims
  where driver_id = target_driver
    and livemode = target_livemode
    and state in ('open', 'sending', 'ambiguous')
  for update;

  if found then
    if confirm_absent and claim.stripe_payout_id is null and claim.updated_at > now() - interval '23 hours' then
      update public.stripe_payout_claims
      set state = 'sending', updated_at = now()
      where id = claim.id;
      return jsonb_build_object(
        'action', 'send',
        'claim_id', claim.id,
        'idempotency_key', claim.idempotency_key,
        'attempt_token', claim.attempt_token,
        'payout_id', null,
        'amount_cents', claim.amount_cents,
        'destination_id', claim.destination_id,
        'reason', null
      );
    end if;
    return jsonb_build_object(
      'action', case when claim.stripe_payout_id is null then 'lookup' else 'recorded' end,
      'claim_id', claim.id,
      'idempotency_key', claim.idempotency_key,
      'attempt_token', claim.attempt_token,
      'payout_id', claim.stripe_payout_id,
      'amount_cents', claim.amount_cents,
      'destination_id', claim.destination_id,
      'reason', null
    );
  end if;

  if confirm_absent then
    return jsonb_build_object('action', 'refused', 'claim_id', null, 'reason', 'There is no payout attempt to resume.');
  end if;
  if not exists (select 1 from public.platform_settings where id = 1 and automated_payouts_enabled) then
    return jsonb_build_object('action', 'disabled', 'claim_id', null, 'reason', 'Automated bank payouts are off.');
  end if;
  if amount_cents is null or amount_cents <= 0 or coalesce(destination_last4, '') !~ '^[0-9]{4}$' or coalesce(destination_id, '') = '' then
    return jsonb_build_object('action', 'refused', 'claim_id', null, 'reason', 'The payout amount or bank account is not valid.');
  end if;
  if public.payout_driver_blocked(target_driver) then
    return jsonb_build_object('action', 'blocked', 'claim_id', null, 'reason', 'A payout needs admin review before another one can start.');
  end if;
  if exists (
    select 1 from public.driver_bank_payouts
    where driver_id = target_driver and status = 'pending'
  ) then
    return jsonb_build_object('action', 'blocked', 'claim_id', null, 'reason', 'A bank payout is already pending.');
  end if;
  if exists (
    select 1 from public.stripe_payout_claims
    where driver_id = target_driver
      and livemode = target_livemode
      and state = 'failed'
      and failure_kind = 'permanent'
      and stripe_payout_claims.destination_last4 = begin_payout_send.destination_last4
      and block_released_at is null
  ) then
    return jsonb_build_object('action', 'blocked', 'claim_id', null, 'reason', 'The last bank payout failed and the bank on file has not changed.');
  end if;

  left_cents := amount_cents;
  for row in
    select ledger.id, public.ledger_payout_remaining(ledger.id) as remaining
    from public.ledger_entries ledger
    join public.driver_connect_accounts account
      on account.driver_id = ledger.driver_id
     and account.livemode = target_livemode
    where ledger.driver_id = target_driver
      and ledger.status = 'transferred'
      and ledger.stripe_transfer_id is not null
      and ledger.external_method is null
      and coalesce(ledger.transfer_status, 'created') = 'created'
      and account.payouts_enabled
      and account.disabled_reason is null
      and not exists (
        select 1 from public.job_disputes
        where job_id = ledger.job_id and payout_hold and resolved_at is null
      )
      and not exists (
        select 1 from public.card_disputes
        where job_id = ledger.job_id and outcome is null
      )
    order by ledger.created_at, ledger.id
    for update of ledger
  loop
    exit when left_cents = 0;
    if row.remaining is null or row.remaining <= 0 then
      continue;
    end if;
    take := least(row.remaining, left_cents);
    plan := plan || jsonb_build_array(jsonb_build_object('ledger_id', row.id, 'amount_cents', take));
    left_cents := left_cents - take;
  end loop;
  if left_cents <> 0 then
    return jsonb_build_object('action', 'refused', 'claim_id', null, 'reason', 'The available earnings do not cover that payout.');
  end if;

  claim_id := gen_random_uuid();
  token := 'payatt_' || replace(claim_id::text, '-', '');
  key := 'payout:' || claim_id::text;
  insert into public.stripe_payout_claims (
    id, driver_id, livemode, amount_cents, idempotency_key, attempt_token,
    destination_id, destination_last4, allocation, state
  ) values (
    claim_id, target_driver, target_livemode, amount_cents, key, token,
    destination_id, destination_last4, plan, 'sending'
  );
  return jsonb_build_object(
    'action', 'send',
    'claim_id', claim_id,
    'idempotency_key', key,
    'attempt_token', token,
    'payout_id', null,
    'amount_cents', amount_cents,
    'destination_id', destination_id,
    'reason', null
  );
exception
  when unique_violation then
    return jsonb_build_object('action', 'lookup', 'claim_id', null, 'reason', 'Another payout attempt is already open.');
end;
$$;

create or replace function public.payout_claim_is_clear(target_claim uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  claim public.stripe_payout_claims%rowtype;
  item jsonb;
  ledger_id uuid;
  needed integer;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only the payout scheduler can check a payout';
  end if;
  select * into claim from public.stripe_payout_claims where id = target_claim for update;
  if not found or claim.state <> 'sending' or claim.stripe_payout_id is not null then
    return false;
  end if;
  for item in select * from jsonb_array_elements(claim.allocation)
  loop
    ledger_id := (item->>'ledger_id')::uuid;
    needed := (item->>'amount_cents')::integer;
    perform 1 from public.ledger_entries where id = ledger_id for update;
    if public.ledger_payout_remaining(ledger_id) < needed then
      return false;
    end if;
    if exists (
      select 1
      from public.ledger_entries ledger
      where ledger.id = ledger_id
        and (
          exists (
            select 1 from public.job_disputes
            where job_id = ledger.job_id and payout_hold and resolved_at is null
          )
          or exists (
            select 1 from public.card_disputes
            where job_id = ledger.job_id and outcome is null
          )
        )
    ) then
      return false;
    end if;
  end loop;
  return true;
end;
$$;

create or replace function public.cancel_payout_claim(target_claim uuid, reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only the payout scheduler can cancel a payout attempt';
  end if;
  update public.stripe_payout_claims
  set state = 'canceled', failure_message = left(coalesce(reason, ''), 300), updated_at = now()
  where id = target_claim and stripe_payout_id is null and state in ('open', 'sending', 'ambiguous');
end;
$$;

create or replace function public.note_payout_unknown(target_claim uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only the payout scheduler can record a payout attempt';
  end if;
  update public.stripe_payout_claims
  set state = 'ambiguous', failure_kind = 'uncertain', updated_at = now()
  where id = target_claim and stripe_payout_id is null and state = 'sending';
end;
$$;

create or replace function public.note_payout_failed(
  target_claim uuid,
  kind text,
  reason text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only the payout scheduler can record a payout failure';
  end if;
  if kind not in ('permanent', 'temporary', 'uncertain') then
    return;
  end if;
  update public.stripe_payout_claims
  set state = case when kind = 'uncertain' then 'ambiguous' else 'failed' end,
      failure_kind = kind,
      failure_message = left(coalesce(reason, ''), 300),
      updated_at = now()
  where id = target_claim and stripe_payout_id is null and state in ('sending', 'ambiguous');
end;
$$;

create or replace function public.attach_payout_allocation(target_claim uuid, payout_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  claim public.stripe_payout_claims%rowtype;
  item jsonb;
  total integer := 0;
begin
  select * into claim from public.stripe_payout_claims where id = target_claim;
  if not found then
    return false;
  end if;
  for item in select * from jsonb_array_elements(claim.allocation)
  loop
    total := total + (item->>'amount_cents')::integer;
  end loop;
  if total <> claim.amount_cents or total <= 0 then
    perform public.note_payout_exception(claim.driver_id, payout_id, claim.amount_cents, 'The payout amount does not match the saved earnings split.');
    return false;
  end if;
  for item in select * from jsonb_array_elements(claim.allocation)
  loop
    insert into public.driver_payout_allocations (stripe_payout_id, ledger_id, amount_cents)
    values (payout_id, (item->>'ledger_id')::uuid, (item->>'amount_cents')::integer)
    on conflict (stripe_payout_id, ledger_id) do nothing;
  end loop;
  return true;
end;
$$;

create or replace function public.notify_driver_payout(
  target_driver uuid,
  payout_id text,
  payout_status text,
  amount_cents integer,
  arrival_label text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  title text;
  body text;
  kind text;
begin
  if payout_status = 'pending' then
    kind := 'payout_initiated';
    title := 'Bank payout started';
    body := 'Pickuply started a bank payout of ' || public.payout_money(amount_cents) || '. '
      || coalesce(nullif(arrival_label, ''), 'Stripe has not given an arrival date.')
      || ' The bank may post later. This is not a guaranteed time.';
  elsif payout_status = 'paid' then
    kind := 'payout_paid';
    title := 'Bank payout marked paid';
    body := 'Stripe marked your bank payout of ' || public.payout_money(amount_cents) || ' paid. Check your bank for the deposit.';
  elsif payout_status = 'failed' then
    kind := 'payout_failed';
    title := 'Bank payout needs attention';
    body := 'Your bank payout did not go through. Open payout setup and check the bank Stripe has on file.';
  else
    return;
  end if;
  perform public.enqueue_notification(
    target_driver, null, kind, title, left(body, 400), '/driver/earnings',
    kind || ':' || payout_id
  );
end;
$$;

create or replace function public.apply_payout_webhook(
  account_id text,
  payout_id text,
  payout_status text,
  amount_cents integer,
  arrival_date date,
  payout_method text,
  automatic boolean,
  failure_code text,
  failure_message text,
  attempt_token text,
  fee_cents integer,
  initiated_at timestamptz,
  arrival_label text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  driver uuid;
  existing public.driver_bank_payouts%rowtype;
  claim public.stripe_payout_claims%rowtype;
  claim_found boolean := false;
  merged text;
  live boolean;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only the payout recorder can save a bank payout';
  end if;
  if payout_id is null or payout_id !~ '^po_[A-Za-z0-9]+$' then
    return;
  end if;
  if payout_status not in ('pending', 'paid', 'failed', 'canceled') then
    return;
  end if;
  select driver_id, livemode into driver, live
  from public.driver_connect_accounts
  where stripe_account_id = account_id
  order by livemode desc
  limit 1;
  if driver is null then
    return;
  end if;
  select * into existing from public.driver_bank_payouts where stripe_payout_id = payout_id for update;
  merged := public.next_payout_status(existing.status, payout_status);
  if existing.stripe_payout_id is null then
    insert into public.driver_bank_payouts (
      stripe_payout_id, driver_id, amount_cents, status, arrival_date, method, automatic,
      failure_code, failure_message, attempt_token, fee_cents, initiated_at, paid_at,
      livemode, source, notify, updated_at
    ) values (
      payout_id, driver, amount_cents, merged, arrival_date, payout_method, automatic,
      failure_code, left(coalesce(failure_message, ''), 300), nullif(attempt_token, ''), fee_cents,
      coalesce(initiated_at, now()),
      case when merged = 'paid' then now() else null end,
      live,
      'webhook',
      initiated_at is not null and initiated_at > now() - interval '2 hours',
      now()
    );
  else
    update public.driver_bank_payouts
    set status = merged,
        amount_cents = coalesce(driver_bank_payouts.amount_cents, apply_payout_webhook.amount_cents),
        arrival_date = coalesce(driver_bank_payouts.arrival_date, apply_payout_webhook.arrival_date),
        method = coalesce(driver_bank_payouts.method, payout_method),
        automatic = coalesce(driver_bank_payouts.automatic, apply_payout_webhook.automatic),
        failure_code = coalesce(apply_payout_webhook.failure_code, driver_bank_payouts.failure_code),
        failure_message = coalesce(nullif(apply_payout_webhook.failure_message, ''), driver_bank_payouts.failure_message),
        fee_cents = coalesce(driver_bank_payouts.fee_cents, apply_payout_webhook.fee_cents),
        paid_at = case
          when merged = 'paid' then coalesce(driver_bank_payouts.paid_at, now())
          else driver_bank_payouts.paid_at
        end,
        updated_at = now()
    where stripe_payout_id = payout_id
      and status is distinct from merged;
  end if;

  select * into claim
  from public.stripe_payout_claims
  where stripe_payout_id = payout_id
     or (
       stripe_payout_claims.attempt_token = apply_payout_webhook.attempt_token
       and apply_payout_webhook.attempt_token is not null
       and stripe_payout_claims.attempt_token <> ''
     )
  order by created_at
  limit 1;
  claim_found := found;
  if claim_found and merged in ('pending', 'paid') then
    update public.stripe_payout_claims
    set stripe_payout_id = payout_id, state = 'recorded', updated_at = now()
    where id = claim.id and (stripe_payout_id is null or stripe_payout_id = payout_id);
    if not exists (select 1 from public.driver_payout_allocations where stripe_payout_id = payout_id) then
      perform public.attach_payout_allocation(claim.id, payout_id);
    end if;
  end if;
  if merged in ('failed', 'canceled') then
    delete from public.driver_payout_allocations where stripe_payout_id = payout_id;
    if claim_found then
      update public.stripe_payout_claims
      set state = 'failed',
          failure_kind = case when public.payout_failure_is_permanent(apply_payout_webhook.failure_code) then 'permanent' else 'temporary' end,
          failure_message = left(coalesce(apply_payout_webhook.failure_message, ''), 300),
          updated_at = now()
      where id = claim.id;
    end if;
  end if;

  if existing.status is distinct from merged
    and coalesce((select notify from public.driver_bank_payouts where stripe_payout_id = payout_id), false)
    and coalesce((select source from public.driver_bank_payouts where stripe_payout_id = payout_id), '') <> 'historical' then
    perform public.notify_driver_payout(driver, payout_id, merged, coalesce(amount_cents, existing.amount_cents), arrival_label);
  end if;
end;
$$;

create or replace function public.record_bank_payout(
  account_id text,
  payout_id text,
  payout_status text,
  amount_cents integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.apply_payout_webhook(
    account_id, payout_id, payout_status, amount_cents,
    null, null, null, null, null, null, null, null, null
  );
end;
$$;

create or replace function public.record_claimed_payout(
  target_claim uuid,
  payout_id text,
  payout_status text,
  amount_cents integer,
  arrival_date date,
  payout_method text,
  automatic boolean,
  destination_bank text,
  destination_last4 text,
  failure_code text,
  failure_message text,
  fee_cents integer,
  initiated_at timestamptz,
  arrival_label text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  claim public.stripe_payout_claims%rowtype;
  saved boolean;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only the payout scheduler can record a payout';
  end if;
  if payout_id is null or payout_id !~ '^po_[A-Za-z0-9]+$' then
    return false;
  end if;
  select * into claim from public.stripe_payout_claims where id = target_claim for update;
  if not found then
    return false;
  end if;
  if claim.stripe_payout_id is not null and claim.stripe_payout_id <> payout_id then
    perform public.note_payout_exception(claim.driver_id, payout_id, amount_cents, 'This payout attempt already has a different payout.');
    return false;
  end if;
  insert into public.driver_bank_payouts (
    stripe_payout_id, driver_id, amount_cents, status, currency, method, automatic, arrival_date,
    destination_bank, destination_last4, fee_cents, failure_code, failure_message, initiated_at,
    livemode, source, idempotency_key, attempt_token, notify
  ) values (
    payout_id, claim.driver_id, coalesce(amount_cents, claim.amount_cents),
    coalesce(nullif(payout_status, ''), 'pending'),
    'usd', coalesce(payout_method, 'standard'), coalesce(automatic, false), arrival_date,
    destination_bank, coalesce(destination_last4, claim.destination_last4), fee_cents, failure_code,
    left(coalesce(failure_message, ''), 300), coalesce(initiated_at, now()),
    claim.livemode, 'api', claim.idempotency_key, claim.attempt_token, true
  )
  on conflict (stripe_payout_id) do update
    set status = public.next_payout_status(driver_bank_payouts.status, excluded.status),
        arrival_date = coalesce(driver_bank_payouts.arrival_date, excluded.arrival_date),
        destination_bank = coalesce(driver_bank_payouts.destination_bank, excluded.destination_bank),
        destination_last4 = coalesce(driver_bank_payouts.destination_last4, excluded.destination_last4),
        fee_cents = coalesce(driver_bank_payouts.fee_cents, excluded.fee_cents),
        updated_at = now();
  update public.stripe_payout_claims
  set stripe_payout_id = payout_id, state = 'recorded', updated_at = now()
  where id = claim.id;
  saved := public.attach_payout_allocation(claim.id, payout_id);
  if exists (
    select 1 from public.driver_bank_payouts
    where stripe_payout_id = payout_id and source = 'api' and notify
  ) then
    perform public.notify_driver_payout(
      claim.driver_id, payout_id, coalesce(nullif(payout_status, ''), 'pending'),
      coalesce(amount_cents, claim.amount_cents), arrival_label
    );
  end if;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (
    null, 'bank_payout_recorded', 'profile', claim.driver_id,
    jsonb_build_object('payout_id', payout_id, 'amount_cents', coalesce(amount_cents, claim.amount_cents), 'claim_id', claim.id)
  );
  return saved;
end;
$$;

create or replace function public.apply_historical_payout(
  target_driver uuid,
  payout_id text,
  amount_cents integer,
  arrival_date date,
  automatic boolean,
  destination_last4 text,
  destination_bank text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  match jsonb;
  ledger_id uuid;
  actor uuid := auth.uid();
begin
  if not (public.is_admin() and not public.actor_is_test()) and not public.is_migration_session() then
    raise exception 'only a real admin can match a past payout';
  end if;
  if payout_id is null or payout_id !~ '^po_[A-Za-z0-9]+$' or amount_cents is null or amount_cents <= 0 then
    raise exception 'a payout id and amount are required';
  end if;
  if exists (select 1 from public.driver_payout_allocations where stripe_payout_id = payout_id) then
    return jsonb_build_object('outcome', 'already_matched');
  end if;
  match := public.classify_payout_match(target_driver, amount_cents);
  if match->>'outcome' is distinct from 'unique' then
    perform public.note_payout_exception(
      target_driver, payout_id, amount_cents,
      case match->>'outcome'
        when 'ambiguous' then 'More than one combination of earnings matches this payout.'
        when 'too_many' then 'Too many unpaid earnings to match this payout safely.'
        else 'No unpaid earnings match this payout.'
      end
    );
    return match;
  end if;
  insert into public.driver_bank_payouts (
    stripe_payout_id, driver_id, amount_cents, status, method, automatic, arrival_date,
    destination_bank, destination_last4, source, notify, livemode
  ) values (
    payout_id, target_driver, amount_cents, 'paid', 'standard', automatic, arrival_date,
    destination_bank, destination_last4, 'historical', false,
    (
      select case when count(distinct account.livemode) = 1 then bool_or(account.livemode) else null end
      from public.driver_connect_accounts account
      where account.driver_id = target_driver
    )
  )
  on conflict (stripe_payout_id) do nothing;
  for ledger_id in
    select value::uuid from jsonb_array_elements_text(match->'ledger_ids') as value
  loop
    insert into public.driver_payout_allocations (stripe_payout_id, ledger_id, amount_cents)
    select payout_id, ledger_id, public.ledger_payout_remaining(ledger_id)
    where public.ledger_payout_remaining(ledger_id) > 0
    on conflict do nothing;
  end loop;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (
    actor, 'historical_payout_matched', 'profile', target_driver,
    jsonb_build_object('payout_id', payout_id, 'amount_cents', amount_cents)
  );
  return jsonb_build_object('outcome', 'matched');
end;
$$;

create or replace function public.set_automated_payouts(enabled boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() or public.actor_is_test() then
    raise exception 'only a real admin can change bank payouts';
  end if;
  update public.platform_settings
  set automated_payouts_enabled = coalesce(enabled, false), updated_at = now()
  where id = 1;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'set_automated_payouts', 'platform_settings', null, jsonb_build_object('enabled', coalesce(enabled, false)));
end;
$$;

create or replace function public.resolve_payout_exception(target_exception uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() or public.actor_is_test() then
    raise exception 'only a real admin can resolve a payout exception';
  end if;
  update public.payout_reconciliation_exceptions
  set resolved_at = now()
  where id = target_exception and resolved_at is null;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'resolve_payout_exception', 'profile', null, jsonb_build_object('exception_id', target_exception));
end;
$$;

create or replace function public.release_payout_block(target_claim uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() or public.actor_is_test() then
    raise exception 'only a real admin can release a payout block';
  end if;
  update public.stripe_payout_claims
  set block_released_at = now(), updated_at = now()
  where id = target_claim and state = 'failed' and failure_kind = 'permanent';
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'release_payout_block', 'profile', null, jsonb_build_object('claim_id', target_claim));
end;
$$;

create or replace function public.payout_automation_enabled()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select automated_payouts_enabled from public.platform_settings where id = 1), false);
$$;

create or replace function public.payout_candidates(target_livemode boolean)
returns table (driver_id uuid, stripe_account_id text, remaining_cents integer)
language sql
stable
security definer
set search_path = public
as $$
  select ledger.driver_id, account.stripe_account_id, sum(public.ledger_payout_remaining(ledger.id))::integer
  from public.ledger_entries ledger
  join public.driver_connect_accounts account
    on account.driver_id = ledger.driver_id
   and account.livemode = target_livemode
  where ledger.status = 'transferred'
    and ledger.stripe_transfer_id is not null
    and ledger.external_method is null
    and coalesce(ledger.transfer_status, 'created') = 'created'
    and account.payouts_enabled
    and account.disabled_reason is null
    and public.ledger_payout_remaining(ledger.id) > 0
    and not public.payout_driver_blocked(ledger.driver_id)
    and not exists (
      select 1 from public.job_disputes
      where job_id = ledger.job_id and payout_hold and resolved_at is null
    )
    and not exists (
      select 1 from public.card_disputes
      where job_id = ledger.job_id and outcome is null
    )
    and not exists (
      select 1 from public.stripe_payout_claims claim
      where claim.driver_id = ledger.driver_id
        and claim.livemode = target_livemode
        and claim.state in ('open', 'sending', 'ambiguous')
    )
  group by ledger.driver_id, account.stripe_account_id;
$$;

create or replace function public.payout_claims_to_recover(target_livemode boolean)
returns table (
  claim_id uuid,
  driver_id uuid,
  stripe_account_id text,
  amount_cents integer,
  idempotency_key text,
  attempt_token text,
  created_at timestamptz,
  stripe_payout_id text
)
language sql
stable
security definer
set search_path = public
as $$
  select claim.id, claim.driver_id, account.stripe_account_id, claim.amount_cents,
    claim.idempotency_key, claim.attempt_token, claim.created_at, claim.stripe_payout_id
  from public.stripe_payout_claims claim
  join public.driver_connect_accounts account
    on account.driver_id = claim.driver_id
   and account.livemode = claim.livemode
  where claim.livemode = target_livemode
    and claim.state in ('sending', 'ambiguous')
    and claim.stripe_payout_id is null;
$$;

create or replace function public.flag_stale_payout_earnings()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  row record;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only the scheduler can flag waiting payouts';
  end if;
  if not public.payout_automation_enabled() then
    return;
  end if;
  for row in
    select candidate.driver_id, candidate.remaining_cents
    from public.payout_candidates(false) candidate
    union all
    select candidate.driver_id, candidate.remaining_cents
    from public.payout_candidates(true) candidate
  loop
    if exists (
      select 1 from public.ledger_entries
      where driver_id = row.driver_id
        and status = 'transferred'
        and public.ledger_payout_remaining(id) > 0
        and updated_at < now() - interval '30 minutes'
    ) and not exists (
      select 1 from public.driver_bank_payouts
      where driver_id = row.driver_id and status = 'pending'
    ) then
      perform public.notify_admins(
        null, 'payout_waiting', 'Bank payout has not started',
        'Earnings have been in a driver Stripe account for more than 30 minutes without a bank payout.',
        '/admin/payouts',
        'stale-bank-payout:' || row.driver_id::text || ':' || to_char(now() at time zone 'utc', 'YYYY-MM-DD-HH24')
      );
    end if;
  end loop;
end;
$$;

create or replace function public.note_missed_schedules()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  row record;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only the scheduler can check missed runs';
  end if;
  for row in
    select job_name, finished_at
    from public.cron_job_runs
    where job_name in ('payouts', 'transfers')
      and finished_at < now() - interval '25 minutes'
  loop
    perform public.notify_admins(
      null, 'schedule_missed', 'A scheduled job did not run',
      'The ' || row.job_name || ' job has not finished for more than 25 minutes. Transfers and payouts stay on their own switches.',
      '/admin/health',
      'missed-schedule:' || row.job_name || ':' || row.finished_at::text
    );
  end loop;
end;
$$;

create or replace function public.driver_earnings_board()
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
  failure_message text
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
    payment.captured_at,
    payout.stripe_payout_id,
    payout.status,
    payout.amount_cents,
    allocation.amount_cents,
    payout.arrival_date,
    payout.initiated_at,
    payout.paid_at,
    payout.destination_bank,
    payout.destination_last4,
    payout.failure_message
  from public.ledger_entries ledger
  join public.jobs job on job.id = ledger.job_id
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
      and payout.status in ('pending', 'paid', 'failed')
    order by payout.created_at desc
    limit 1
  ) allocation on true
  left join public.driver_bank_payouts payout on payout.stripe_payout_id = allocation.stripe_payout_id
  where ledger.driver_id = auth.uid();
$$;

create or replace function public.driver_payout_statements()
returns table (
  stripe_payout_id text,
  amount_cents integer,
  status text,
  arrival_date date,
  initiated_at timestamptz,
  paid_at timestamptz,
  destination_bank text,
  destination_last4 text,
  failure_message text,
  allocations jsonb
)
language sql
stable
security definer
set search_path = public
as $$
  select
    payout.stripe_payout_id,
    payout.amount_cents,
    payout.status,
    payout.arrival_date,
    payout.initiated_at,
    payout.paid_at,
    payout.destination_bank,
    payout.destination_last4,
    payout.failure_message,
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'ledger_id', allocation.ledger_id,
        'job_id', ledger.job_id,
        'amount_cents', allocation.amount_cents,
        'area', job.pickup_area
      ) order by ledger.created_at)
      from public.driver_payout_allocations allocation
      join public.ledger_entries ledger on ledger.id = allocation.ledger_id
      join public.jobs job on job.id = ledger.job_id
      where allocation.stripe_payout_id = payout.stripe_payout_id
    ), '[]'::jsonb)
  from public.driver_bank_payouts payout
  where payout.driver_id = auth.uid()
  order by payout.created_at desc;
$$;

create or replace function public.admin_unpaid_earnings()
returns table (
  ledger_id uuid,
  driver_id uuid,
  job_id uuid,
  remaining_cents integer,
  updated_at timestamptz,
  payouts_enabled boolean,
  disabled_reason text,
  is_test boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select
    ledger.id,
    ledger.driver_id,
    ledger.job_id,
    public.ledger_payout_remaining(ledger.id),
    ledger.updated_at,
    coalesce(account.payouts_enabled, false),
    account.disabled_reason,
    coalesce(profile.is_test, false)
  from public.ledger_entries ledger
  join public.profiles profile on profile.id = ledger.driver_id
  left join public.driver_connect_accounts account
    on account.driver_id = ledger.driver_id
   and account.livemode = (select payments_mode = 'live' from public.platform_settings where id = 1)
  where public.is_admin()
    and ledger.status = 'transferred'
    and public.ledger_payout_remaining(ledger.id) > 0;
$$;

create or replace function public.notify_ledger_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.status in ('held', 'held_until_onboarding') then
      perform public.enqueue_notification(
        new.driver_id, new.job_id, 'earnings_held',
        'Earnings held',
        coalesce(new.hold_reason, 'These earnings are held.'),
        '/driver/earnings',
        'earnings-held:' || new.id::text || ':' || new.status
      );
    end if;
    return new;
  end if;

  if new.status = 'transferred' and old.status is distinct from 'transferred' then
    perform public.enqueue_notification(
      new.driver_id, new.job_id, 'transfer_sent',
      'Earnings are in your Stripe account',
      'Your earnings are in your Stripe account. This is not a bank deposit.',
      '/driver/earnings',
      'transfer-sent:' || new.id::text
    );
  elsif new.transfer_status = 'failed' and old.transfer_status is distinct from 'failed' then
    perform public.enqueue_notification(
      new.driver_id, new.job_id, 'transfer_failed',
      'Transfer not sent',
      coalesce(new.hold_reason, 'The transfer could not be sent. It will be tried again.'),
      '/driver/earnings',
      'transfer-failed:' || new.id::text
    );
    perform public.notify_admins(
      new.job_id, 'transfer_failed',
      'Transfer failed',
      coalesce(new.hold_reason, 'A driver transfer failed.'),
      '/admin/payouts',
      'transfer-failed-admin:' || new.id::text
    );
  elsif new.status = 'externally_paid' and old.status is distinct from 'externally_paid' then
    perform public.enqueue_notification(
      new.driver_id, new.job_id, 'external_payment',
      'Paid outside Stripe',
      'An admin recorded this earning as paid outside Stripe.',
      '/driver/earnings',
      'external-payment:' || new.id::text
    );
  elsif new.status in ('held', 'held_until_onboarding') and old.status is distinct from new.status then
    perform public.enqueue_notification(
      new.driver_id, new.job_id, 'earnings_held',
      'Earnings held',
      coalesce(new.hold_reason, 'These earnings are held.'),
      '/driver/earnings',
      'earnings-held:' || new.id::text || ':' || new.status
    );
  end if;
  return new;
end;
$$;

alter table public.cron_job_runs drop constraint cron_job_runs_name;
alter table public.cron_job_runs add constraint cron_job_runs_name check (
  job_name in (
    'funnel-retention',
    'payment-deadlines',
    'notifications',
    'auto-complete',
    'transfers',
    'sms',
    'payouts'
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
    'payouts'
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

revoke all on function public.ledger_payout_remaining(uuid) from public, anon, authenticated, service_role;
revoke all on function public.payout_failure_is_permanent(text) from public, anon, authenticated, service_role;
revoke all on function public.next_payout_status(text, text) from public, anon, authenticated, service_role;
revoke all on function public.payout_money(integer) from public, anon, authenticated, service_role;
revoke all on function public.note_payout_exception(uuid, text, integer, text) from public, anon, authenticated, service_role;
revoke all on function public.payout_driver_blocked(uuid) from public, anon, authenticated, service_role;
revoke all on function public.classify_payout_match(uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.begin_payout_send(uuid, boolean, integer, text, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.payout_claim_is_clear(uuid) from public, anon, authenticated, service_role;
revoke all on function public.cancel_payout_claim(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.note_payout_unknown(uuid) from public, anon, authenticated, service_role;
revoke all on function public.note_payout_failed(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.attach_payout_allocation(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.notify_driver_payout(uuid, text, text, integer, text) from public, anon, authenticated, service_role;
revoke all on function public.apply_payout_webhook(text, text, text, integer, date, text, boolean, text, text, text, integer, timestamptz, text) from public, anon, authenticated, service_role;
revoke all on function public.record_claimed_payout(uuid, text, text, integer, date, text, boolean, text, text, text, text, integer, timestamptz, text) from public, anon, authenticated, service_role;
revoke all on function public.apply_historical_payout(uuid, text, integer, date, boolean, text, text) from public, anon, authenticated, service_role;
revoke all on function public.set_automated_payouts(boolean) from public, anon, authenticated, service_role;
revoke all on function public.resolve_payout_exception(uuid) from public, anon, authenticated, service_role;
revoke all on function public.release_payout_block(uuid) from public, anon, authenticated, service_role;
revoke all on function public.payout_automation_enabled() from public, anon, authenticated, service_role;
revoke all on function public.payout_candidates(boolean) from public, anon, authenticated, service_role;
revoke all on function public.payout_claims_to_recover(boolean) from public, anon, authenticated, service_role;
revoke all on function public.flag_stale_payout_earnings() from public, anon, authenticated, service_role;
revoke all on function public.note_missed_schedules() from public, anon, authenticated, service_role;
revoke all on function public.driver_earnings_board() from public, anon, authenticated, service_role;
revoke all on function public.driver_payout_statements() from public, anon, authenticated, service_role;
revoke all on function public.admin_unpaid_earnings() from public, anon, authenticated, service_role;

grant execute on function public.payout_failure_is_permanent(text) to authenticated;
grant execute on function public.next_payout_status(text, text) to authenticated;
grant execute on function public.begin_payout_send(uuid, boolean, integer, text, text, boolean) to service_role;
grant execute on function public.payout_claim_is_clear(uuid) to service_role;
grant execute on function public.cancel_payout_claim(uuid, text) to service_role;
grant execute on function public.note_payout_unknown(uuid) to service_role;
grant execute on function public.note_payout_failed(uuid, text, text) to service_role;
grant execute on function public.apply_payout_webhook(text, text, text, integer, date, text, boolean, text, text, text, integer, timestamptz, text) to service_role;
grant execute on function public.record_claimed_payout(uuid, text, text, integer, date, text, boolean, text, text, text, text, integer, timestamptz, text) to service_role;
grant execute on function public.note_payout_exception(uuid, text, integer, text) to service_role;
grant execute on function public.apply_historical_payout(uuid, text, integer, date, boolean, text, text) to authenticated;
grant execute on function public.set_automated_payouts(boolean) to authenticated;
grant execute on function public.resolve_payout_exception(uuid) to authenticated;
grant execute on function public.release_payout_block(uuid) to authenticated;
grant execute on function public.payout_automation_enabled() to service_role;
grant execute on function public.payout_candidates(boolean) to service_role;
grant execute on function public.payout_claims_to_recover(boolean) to service_role;
grant execute on function public.flag_stale_payout_earnings() to service_role;
grant execute on function public.note_missed_schedules() to service_role;
grant execute on function public.driver_earnings_board() to authenticated;
grant execute on function public.driver_payout_statements() to authenticated;
grant execute on function public.admin_unpaid_earnings() to authenticated;
