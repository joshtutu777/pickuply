-- Associates one existing paid bank payout with earnings that were already verified.
-- It does not create a payment, transfer, refund, or bank payout.
-- This is not a migration. Do not run it against the hosted database until a separate review approves that execution.
-- Default use is a dry run: pass false for execute. A dry run still belongs inside a transaction that rolls back.

create or replace function public.allocate_verified_historical_payout(
  payout_id text,
  ledger_ids uuid[],
  amount_cents integer[],
  transfer_ids text[],
  expected_account_id text,
  expected_payout_cents integer,
  expected_livemode boolean,
  execute boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  payout public.driver_bank_payouts%rowtype;
  item_count integer;
  proposed_sum integer := 0;
  existing_count integer;
  exact_count integer;
  large_count integer;
  only_ids uuid[];
  large_id uuid;
  row_id uuid;
  row_amount integer;
  row_transfer text;
  row_remaining integer;
  row_index integer;
begin
  if not public.is_migration_session() and (not public.is_admin() or public.actor_is_test()) then
    raise exception 'only a real admin can allocate a historical payout';
  end if;
  item_count := coalesce(array_length(ledger_ids, 1), 0);
  if item_count = 0
    or item_count is distinct from coalesce(array_length(amount_cents, 1), 0)
    or item_count is distinct from coalesce(array_length(transfer_ids, 1), 0)
    or (select count(distinct value) from unnest(ledger_ids) as value) <> item_count
  then
    return jsonb_build_object('outcome', 'refused', 'reason', 'The payout and earnings were not listed explicitly.');
  end if;

  select * into payout
  from public.driver_bank_payouts bank
  where bank.stripe_payout_id = allocate_verified_historical_payout.payout_id
  for update;
  if not found then
    return jsonb_build_object('outcome', 'refused', 'reason', 'That bank payout was not found.');
  end if;
  if payout.status is distinct from 'paid'
    or payout.amount_cents is distinct from expected_payout_cents
    or payout.livemode is distinct from expected_livemode
    or payout.currency is distinct from 'usd'
  then
    return jsonb_build_object('outcome', 'refused', 'reason', 'The payout changed since it was checked.');
  end if;
  if not exists (
    select 1
    from public.driver_connect_accounts account
    where account.driver_id = payout.driver_id
      and account.stripe_account_id = expected_account_id
      and account.livemode = expected_livemode
  ) then
    return jsonb_build_object('outcome', 'refused', 'reason', 'The Stripe account does not match this driver.');
  end if;

  select count(*) into existing_count
  from public.driver_payout_allocations allocation
  where allocation.stripe_payout_id = payout.stripe_payout_id
    and allocation.reversed_at is null;
  if existing_count > 0 then
    if existing_count = item_count and not exists (
      select 1
      from unnest(ledger_ids, amount_cents) as proposed(ledger_id, amount_cents)
      where not exists (
        select 1
        from public.driver_payout_allocations allocation
        where allocation.stripe_payout_id = payout.stripe_payout_id
          and allocation.ledger_id = proposed.ledger_id
          and allocation.amount_cents = proposed.amount_cents
          and allocation.reversed_at is null
      )
    ) then
      return jsonb_build_object('outcome', 'already_allocated', 'payout_id', payout.stripe_payout_id);
    end if;
    return jsonb_build_object('outcome', 'refused', 'reason', 'This payout is already allocated to different earnings.');
  end if;

  for row_index in 1..item_count loop
    row_id := ledger_ids[row_index];
    row_amount := amount_cents[row_index];
    row_transfer := transfer_ids[row_index];
    perform 1 from public.ledger_entries where id = row_id for update;
    select public.ledger_payout_remaining(ledger.id)
      into row_remaining
    from public.ledger_entries ledger
    where ledger.id = row_id
      and ledger.driver_id = payout.driver_id
      and ledger.status = 'transferred'
      and ledger.stripe_transfer_id = row_transfer
      and ledger.external_method is null;
    if row_remaining is null or row_amount is null or row_amount <= 0 or row_amount > row_remaining then
      return jsonb_build_object('outcome', 'refused', 'reason', 'The earnings changed since they were checked.');
    end if;
    proposed_sum := proposed_sum + row_amount;
  end loop;
  if proposed_sum <> payout.amount_cents then
    return jsonb_build_object('outcome', 'refused', 'reason', 'The allocation does not match the payout amount.');
  end if;

  with recursive earn as (
    select ledger.id,
           public.ledger_payout_remaining(ledger.id) as remaining,
           row_number() over (order by ledger.id) as n
    from public.ledger_entries ledger
    where ledger.driver_id = payout.driver_id
      and ledger.status = 'transferred'
      and ledger.stripe_transfer_id is not null
      and ledger.external_method is null
      and public.ledger_payout_remaining(ledger.id) > 0
  ),
  walk as (
    select n, array[id] as ids, remaining as total, 1 as depth
    from earn
    union all
    select earn.n, walk.ids || earn.id, walk.total + earn.remaining, walk.depth + 1
    from walk
    join earn on earn.n > walk.n
    where walk.total < payout.amount_cents
      and walk.depth < 12
  )
  select count(*) into exact_count from walk where total = payout.amount_cents;

  if (select count(*) from public.ledger_entries ledger
      where ledger.driver_id = payout.driver_id
        and ledger.status = 'transferred'
        and public.ledger_payout_remaining(ledger.id) > 0) > 12
  then
    return jsonb_build_object('outcome', 'ambiguous', 'reason', 'Too many earnings are open for an automatic match.');
  end if;

  if exact_count > 1 then
    return jsonb_build_object('outcome', 'ambiguous', 'reason', 'More than one set of earnings matches this payout.');
  elsif exact_count = 1 then
    with recursive earn as (
      select ledger.id,
             public.ledger_payout_remaining(ledger.id) as remaining,
             row_number() over (order by ledger.id) as n
      from public.ledger_entries ledger
      where ledger.driver_id = payout.driver_id
        and ledger.status = 'transferred'
        and ledger.stripe_transfer_id is not null
        and ledger.external_method is null
        and public.ledger_payout_remaining(ledger.id) > 0
    ),
    walk as (
      select n, array[id] as ids, remaining as total, 1 as depth
      from earn
      union all
      select earn.n, walk.ids || earn.id, walk.total + earn.remaining, walk.depth + 1
      from walk
      join earn on earn.n > walk.n
      where walk.total < payout.amount_cents
        and walk.depth < 12
    )
    select ids into only_ids from walk where total = payout.amount_cents;
    if (
      select array_agg(value order by value) from unnest(only_ids) as value
    ) is distinct from (
      select array_agg(value order by value) from unnest(ledger_ids) as value
    ) then
      return jsonb_build_object('outcome', 'refused', 'reason', 'Those earnings are not the unique match for this payout.');
    end if;
    for row_index in 1..item_count loop
      if amount_cents[row_index] is distinct from public.ledger_payout_remaining(ledger_ids[row_index]) then
        return jsonb_build_object('outcome', 'refused', 'reason', 'The allocation does not match the earning.');
      end if;
    end loop;
  else
    select count(*)::integer, (array_agg(ledger.id))[1]
      into large_count, large_id
    from public.ledger_entries ledger
    where ledger.driver_id = payout.driver_id
      and ledger.status = 'transferred'
      and ledger.stripe_transfer_id is not null
      and ledger.external_method is null
      and public.ledger_payout_remaining(ledger.id) >= payout.amount_cents;
    if large_count = 0 then
      return jsonb_build_object('outcome', 'refused', 'reason', 'The earnings do not cover this payout.');
    end if;
    if large_count > 1 then
      return jsonb_build_object('outcome', 'ambiguous', 'reason', 'More than one earning could cover this payout.');
    end if;
    if item_count <> 1 or ledger_ids[1] is distinct from large_id or amount_cents[1] is distinct from payout.amount_cents then
      return jsonb_build_object('outcome', 'refused', 'reason', 'That earning is not the unique match for this payout.');
    end if;
  end if;

  if execute is distinct from true then
    return jsonb_build_object(
      'outcome', 'dry_run',
      'payout_id', payout.stripe_payout_id,
      'ledger_ids', to_jsonb(ledger_ids),
      'amount_cents', to_jsonb(amount_cents)
    );
  end if;

  for row_index in 1..item_count loop
    insert into public.driver_payout_allocations (stripe_payout_id, ledger_id, amount_cents)
    values (payout.stripe_payout_id, ledger_ids[row_index], amount_cents[row_index]);
  end loop;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (
    auth.uid(),
    'historical_payout_allocated',
    'driver_bank_payout',
    null,
    jsonb_build_object(
      'payout_id', payout.stripe_payout_id,
      'ledger_ids', to_jsonb(ledger_ids),
      'amount_cents', to_jsonb(amount_cents)
    )
  );
  return jsonb_build_object('outcome', 'allocated', 'payout_id', payout.stripe_payout_id);
end;
$$;

revoke all on function public.allocate_verified_historical_payout(text, uuid[], integer[], text[], text, integer, boolean, boolean) from public, anon, authenticated, service_role;
grant execute on function public.allocate_verified_historical_payout(text, uuid[], integer[], text[], text, integer, boolean, boolean) to authenticated;
