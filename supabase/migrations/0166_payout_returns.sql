-- Bank returns and the in-transit payout status.
-- A paid payout can become failed only when Stripe gives a failure balance transaction.
-- Allocation rows stay. Active payout totals ignore a returned payout.
-- This file is local until a separate hosted approval. Automated payouts stay off.

begin;

alter table public.driver_bank_payouts
  drop constraint driver_bank_payouts_status_check;

alter table public.driver_bank_payouts
  add constraint driver_bank_payouts_status_check
  check (status in ('pending', 'in_transit', 'paid', 'failed', 'canceled'));

alter table public.driver_bank_payouts
  add column previous_status text,
  add column failed_at timestamptz,
  add column balance_transaction text,
  add column failure_balance_transaction text,
  add column return_funds_available boolean;

alter table public.driver_bank_payouts
  add constraint driver_bank_payouts_previous_status check (
    previous_status is null or previous_status in ('pending', 'in_transit', 'paid', 'failed', 'canceled')
  ),
  add constraint driver_bank_payouts_balance_transaction check (
    balance_transaction is null or balance_transaction ~ '^txn_[A-Za-z0-9]+$'
  ),
  add constraint driver_bank_payouts_failure_balance_transaction check (
    failure_balance_transaction is null or failure_balance_transaction ~ '^txn_[A-Za-z0-9]+$'
  );

alter table public.driver_payout_allocations
  add column reversed_at timestamptz;

create or replace function public.next_payout_status(current_status text, incoming_status text, return_verified boolean)
returns text
language sql
immutable
as $$
  select case
    when incoming_status not in ('pending', 'in_transit', 'paid', 'failed', 'canceled') then current_status
    when current_status is null or current_status = incoming_status then incoming_status
    when current_status in ('failed', 'canceled') then current_status
    when current_status = 'paid' and incoming_status = 'failed' and return_verified then 'failed'
    when current_status = 'paid' then 'paid'
    when current_status = 'in_transit' and incoming_status in ('paid', 'failed') then incoming_status
    when current_status = 'in_transit' then 'in_transit'
    when current_status = 'pending' and incoming_status in ('in_transit', 'paid', 'failed', 'canceled') then incoming_status
    else current_status
  end;
$$;

create or replace function public.next_payout_status(current_status text, incoming_status text)
returns text
language sql
immutable
as $$
  select public.next_payout_status(current_status, incoming_status, false);
$$;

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
      and (
        (
          allocation.reversed_at is null
          and payout.status in ('pending', 'in_transit', 'paid')
        )
        or (
          payout.status = 'failed'
          and payout.previous_status = 'paid'
          and (
            payout.return_funds_available is distinct from true
            or exists (
              select 1
              from public.payout_reconciliation_exceptions exception
              where exception.driver_id = payout.driver_id
                and exception.stripe_payout_id = payout.stripe_payout_id
                and exception.resolved_at is null
                and exception.reason = 'A paid bank payout was returned and needs reconciliation.'
            )
          )
        )
      )
  ), 0)
  from public.ledger_entries ledger
  where ledger.id = target_ledger;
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
      select 1 from public.driver_bank_payouts payout
      where payout.driver_id = ledger.driver_id
        and payout.status in ('pending', 'in_transit')
    )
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

drop function public.apply_payout_webhook(text, text, text, integer, date, text, boolean, text, text, text, integer, timestamptz, text);

create function public.apply_payout_webhook(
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
  arrival_label text,
  failure_balance_transaction text default null,
  balance_transaction text default null,
  return_funds_available boolean default null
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
  verified boolean;
  return_reason constant text := 'A paid bank payout was returned and needs reconciliation.';
  missing_reason constant text := 'A bank return was reported without a Stripe failure balance transaction.';
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only the payout recorder can save a bank payout';
  end if;
  if payout_id is null or payout_id !~ '^po_[A-Za-z0-9]+$' then
    return;
  end if;
  if payout_status not in ('pending', 'in_transit', 'paid', 'failed', 'canceled') then
    return;
  end if;
  if failure_balance_transaction is not null and failure_balance_transaction !~ '^txn_[A-Za-z0-9]+$' then
    failure_balance_transaction := null;
  end if;
  if balance_transaction is not null and balance_transaction !~ '^txn_[A-Za-z0-9]+$' then
    balance_transaction := null;
  end if;
  verified := payout_status = 'failed' and failure_balance_transaction is not null;

  select driver_id, livemode into driver, live
  from public.driver_connect_accounts
  where stripe_account_id = account_id
  order by livemode desc
  limit 1;
  if driver is null then
    return;
  end if;

  select * into existing from public.driver_bank_payouts where stripe_payout_id = payout_id for update;
  merged := public.next_payout_status(existing.status, payout_status, verified);

  if existing.status = 'paid' and payout_status = 'failed' and not verified then
    perform public.note_payout_exception(
      driver,
      payout_id,
      coalesce(existing.amount_cents, amount_cents),
      missing_reason
    );
  end if;

  if existing.stripe_payout_id is null then
    insert into public.driver_bank_payouts (
      stripe_payout_id, driver_id, amount_cents, status, arrival_date, method, automatic,
      failure_code, failure_message, attempt_token, fee_cents, initiated_at, paid_at,
      livemode, source, notify, updated_at, balance_transaction, failure_balance_transaction,
      return_funds_available, failed_at
    ) values (
      payout_id, driver, amount_cents, merged, arrival_date, payout_method, automatic,
      failure_code, left(coalesce(failure_message, ''), 300), nullif(attempt_token, ''), fee_cents,
      coalesce(initiated_at, now()),
      case when merged = 'paid' then now() else null end,
      live,
      'webhook',
      initiated_at is not null and initiated_at > now() - interval '2 hours',
      now(),
      balance_transaction,
      failure_balance_transaction,
      case when return_funds_available is true then true else null end,
      case when merged = 'failed' then now() else null end
    );
  else
    update public.driver_bank_payouts
    set status = merged,
        previous_status = case
          when driver_bank_payouts.status is distinct from merged then driver_bank_payouts.status
          else driver_bank_payouts.previous_status
        end,
        amount_cents = coalesce(driver_bank_payouts.amount_cents, apply_payout_webhook.amount_cents),
        arrival_date = coalesce(driver_bank_payouts.arrival_date, apply_payout_webhook.arrival_date),
        method = coalesce(driver_bank_payouts.method, payout_method),
        automatic = coalesce(driver_bank_payouts.automatic, apply_payout_webhook.automatic),
        failure_code = coalesce(apply_payout_webhook.failure_code, driver_bank_payouts.failure_code),
        failure_message = coalesce(nullif(apply_payout_webhook.failure_message, ''), driver_bank_payouts.failure_message),
        fee_cents = coalesce(driver_bank_payouts.fee_cents, apply_payout_webhook.fee_cents),
        balance_transaction = coalesce(driver_bank_payouts.balance_transaction, apply_payout_webhook.balance_transaction),
        failure_balance_transaction = coalesce(driver_bank_payouts.failure_balance_transaction, apply_payout_webhook.failure_balance_transaction),
        return_funds_available = case
          when apply_payout_webhook.return_funds_available is true then true
          else driver_bank_payouts.return_funds_available
        end,
        failed_at = case
          when merged = 'failed' then coalesce(driver_bank_payouts.failed_at, now())
          else driver_bank_payouts.failed_at
        end,
        paid_at = case
          when merged = 'paid' then coalesce(driver_bank_payouts.paid_at, now())
          else driver_bank_payouts.paid_at
        end,
        updated_at = now()
    where stripe_payout_id = payout_id
      and (
        driver_bank_payouts.status is distinct from merged
        or (apply_payout_webhook.failure_balance_transaction is not null and driver_bank_payouts.failure_balance_transaction is null)
        or (apply_payout_webhook.balance_transaction is not null and driver_bank_payouts.balance_transaction is null)
        or (apply_payout_webhook.return_funds_available is true and driver_bank_payouts.return_funds_available is distinct from true)
      );
  end if;

  if existing.status = 'paid' and merged = 'failed' then
    perform public.note_payout_exception(
      driver,
      payout_id,
      coalesce(existing.amount_cents, amount_cents),
      return_reason
    );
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

  if claim_found and merged in ('pending', 'in_transit', 'paid') then
    update public.stripe_payout_claims
    set stripe_payout_id = payout_id, state = 'recorded', updated_at = now()
    where id = claim.id and (stripe_payout_id is null or stripe_payout_id = payout_id);
    if not exists (
      select 1 from public.driver_payout_allocations
      where stripe_payout_id = payout_id and reversed_at is null
    ) then
      perform public.attach_payout_allocation(claim.id, payout_id);
    end if;
  end if;

  if merged in ('failed', 'canceled') then
    update public.driver_payout_allocations
    set reversed_at = coalesce(reversed_at, now())
    where stripe_payout_id = payout_id
      and reversed_at is null;
    if claim_found and merged = 'failed' and existing.status is distinct from 'paid' then
      update public.stripe_payout_claims
      set state = 'failed',
          failure_kind = case when public.payout_failure_is_permanent(apply_payout_webhook.failure_code) then 'permanent' else 'temporary' end,
          failure_message = left(coalesce(apply_payout_webhook.failure_message, ''), 300),
          updated_at = now()
      where id = claim.id;
    end if;
  end if;

  if existing.status = 'paid' and merged = 'failed'
    and coalesce((select notify from public.driver_bank_payouts where stripe_payout_id = payout_id), false)
    and coalesce((select source from public.driver_bank_payouts where stripe_payout_id = payout_id), '') <> 'historical' then
    perform public.enqueue_notification(
      driver,
      null,
      'payout_failed',
      'Bank payout needs attention',
      'The bank payout was unsuccessful and is under review. Pickuply has not started another payout.',
      '/driver/earnings',
      'payout_failed:' || payout_id
    );
  elsif existing.status is distinct from merged
    and coalesce((select notify from public.driver_bank_payouts where stripe_payout_id = payout_id), false)
    and coalesce((select source from public.driver_bank_payouts where stripe_payout_id = payout_id), '') <> 'historical' then
    perform public.notify_driver_payout(driver, payout_id, merged, coalesce(amount_cents, existing.amount_cents), arrival_label);
  end if;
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
    select 1 from public.driver_bank_payouts
    where driver_id = target_driver and status = 'in_transit'
  ) then
    return jsonb_build_object('action', 'blocked', 'claim_id', null, 'reason', 'A bank payout is already on the way to the bank.');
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

drop function public.driver_earnings_board();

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
  return_funds_available boolean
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
    payout.failure_message,
    payout.previous_status,
    payout.failed_at,
    payout.failure_balance_transaction,
    payout.balance_transaction,
    payout.return_funds_available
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
      and payout.status in ('pending', 'in_transit', 'paid', 'failed', 'canceled')
    order by payout.created_at desc
    limit 1
  ) allocation on true
  left join public.driver_bank_payouts payout on payout.stripe_payout_id = allocation.stripe_payout_id
  where ledger.driver_id = auth.uid();
$$;

drop function public.driver_payout_statements();

create function public.driver_payout_statements()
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
  allocations jsonb,
  previous_status text,
  failed_at timestamptz,
  failure_balance_transaction text,
  balance_transaction text,
  return_funds_available boolean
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
        'area', job.pickup_area,
        'reversed_at', allocation.reversed_at
      ) order by ledger.created_at)
      from public.driver_payout_allocations allocation
      join public.ledger_entries ledger on ledger.id = allocation.ledger_id
      join public.jobs job on job.id = ledger.job_id
      where allocation.stripe_payout_id = payout.stripe_payout_id
    ), '[]'::jsonb),
    payout.previous_status,
    payout.failed_at,
    payout.failure_balance_transaction,
    payout.balance_transaction,
    payout.return_funds_available
  from public.driver_bank_payouts payout
  where payout.driver_id = auth.uid()
  order by payout.created_at desc;
$$;

revoke all on function public.next_payout_status(text, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.next_payout_status(text, text) from public, anon, authenticated, service_role;
revoke all on function public.apply_payout_webhook(text, text, text, integer, date, text, boolean, text, text, text, integer, timestamptz, text, text, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.driver_earnings_board() from public, anon, authenticated, service_role;
revoke all on function public.driver_payout_statements() from public, anon, authenticated, service_role;

grant execute on function public.next_payout_status(text, text) to authenticated;
grant execute on function public.next_payout_status(text, text, boolean) to authenticated;
grant execute on function public.apply_payout_webhook(text, text, text, integer, date, text, boolean, text, text, text, integer, timestamptz, text, text, text, boolean) to service_role;
grant execute on function public.driver_earnings_board() to authenticated;
grant execute on function public.driver_payout_statements() to authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('0166', 'payout_returns');

notify pgrst, 'reload schema';

commit;
