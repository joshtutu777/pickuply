-- Full payout rollout stays disabled. This does not create a payout, transfer, or Stripe schedule change.
-- Apply on the local database only until a hosted release is approved.

begin;

alter table public.platform_settings
  add column payout_operating_mode text not null default 'disabled'
    check (payout_operating_mode in ('disabled', 'pilot', 'all')),
  add column payout_scheduler_at timestamptz,
  add column payout_recovery_at timestamptz,
  add column payout_watchdog_at timestamptz,
  add column payout_scheduler_stale boolean not null default false;

comment on column public.platform_settings.payout_operating_mode is
  'disabled pays nobody. pilot pays the selected driver. all pays enrolled live drivers. The emergency stop still has to be on.';

create table public.driver_payout_enrollments (
  driver_id uuid primary key references public.profiles (id) on delete cascade,
  livemode boolean not null,
  state text not null check (state in (
    'pending_schedule', 'enrolled', 'restore_pending', 'restore_deferred', 'restored', 'excluded', 'needs_review'
  )),
  original_interval text not null,
  original_delay_days integer,
  enrolled_at timestamptz,
  last_eligibility_at timestamptz,
  last_eligibility_ok boolean,
  restore_pending boolean not null default false,
  restore_error text,
  restore_attempts integer not null default 0,
  excluded_at timestamptz,
  exclusion_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.driver_payout_enrollments enable row level security;

create policy driver_payout_enrollments_admin_read
  on public.driver_payout_enrollments for select
  to authenticated
  using (public.is_admin());

create or replace function public.payout_mode_active()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select payout_operating_mode in ('pilot', 'all')
    from public.platform_settings
    where id = 1
  ), false);
$$;

create or replace function public.payout_history_is_clear(target_driver uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select not exists (
    select 1
    from public.driver_bank_payouts payout
    where payout.driver_id = target_driver
      and payout.status = 'paid'
      and payout.amount_cents > coalesce((
        select sum(allocation.amount_cents)::integer
        from public.driver_payout_allocations allocation
        where allocation.stripe_payout_id = payout.stripe_payout_id
          and allocation.reversed_at is null
      ), 0)
  )
  and not public.payout_driver_blocked(target_driver);
$$;

create or replace function public.payout_rollout_allows(target_driver uuid, target_livemode boolean)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case settings.payout_operating_mode
    when 'pilot' then public.payout_pilot_matches(target_driver, target_livemode)
    when 'all' then exists (
      select 1
      from public.profiles driver
      join public.driver_payout_enrollments enrollment on enrollment.driver_id = driver.id
      where driver.id = target_driver
        and enrollment.state = 'enrolled'
        and enrollment.livemode = target_livemode
        and enrollment.excluded_at is null
        and (
          (target_livemode and driver.is_test is false)
          or (not target_livemode and driver.is_test is true)
        )
    )
    else false
  end
  from public.platform_settings settings
  where settings.id = 1;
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
    and exists (
      select 1 from public.platform_settings settings
      where settings.id = 1
        and settings.automated_payouts_enabled
        and settings.payout_operating_mode in ('pilot', 'all')
    )
    and public.payout_rollout_allows(ledger.driver_id, target_livemode)
    and not public.payout_driver_blocked(ledger.driver_id)
    and not exists (
      select 1 from public.recovery_obligations recovery
      where recovery.driver_id = ledger.driver_id and recovery.status = 'recovery_due'
    )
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
  payouts_on boolean := false;
  mode_on boolean := false;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only the payout scheduler can start a payout';
  end if;
  select settings.automated_payouts_enabled, public.payout_mode_active()
    into payouts_on, mode_on
  from public.platform_settings settings
  where settings.id = 1
  for update;
  perform pg_advisory_xact_lock(hashtextextended(target_driver::text || ':' || target_livemode::text, 0));

  select * into claim
  from public.stripe_payout_claims
  where driver_id = target_driver
    and livemode = target_livemode
    and state in ('open', 'sending', 'ambiguous')
  for update;

  if found then
    if confirm_absent and claim.stripe_payout_id is null and claim.updated_at > now() - interval '23 hours' then
      if not coalesce(payouts_on, false) or not coalesce(mode_on, false) or not public.payout_rollout_allows(target_driver, target_livemode) then
        update public.stripe_payout_claims
        set state = 'canceled',
            failure_message = 'The payout mode or automation switch changed before the payout was sent.',
            updated_at = now()
        where id = claim.id
          and stripe_payout_id is null
          and state in ('open', 'sending', 'ambiguous');
        return jsonb_build_object(
          'action', case when coalesce(payouts_on, false) and coalesce(mode_on, false) then 'refused' else 'disabled' end,
          'claim_id', claim.id,
          'reason', case
            when coalesce(payouts_on, false) and coalesce(mode_on, false) then 'This driver is not eligible for the current payout mode.'
            else 'Automated bank payouts are off.'
          end
        );
      end if;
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
  if not coalesce(payouts_on, false) or not coalesce(mode_on, false) then
    return jsonb_build_object('action', 'disabled', 'claim_id', null, 'reason', 'Automated bank payouts are off.');
  end if;
  if not public.payout_rollout_allows(target_driver, target_livemode) then
    return jsonb_build_object('action', 'refused', 'claim_id', null, 'reason', 'This driver is not eligible for the current payout mode.');
  end if;
  if amount_cents is null or amount_cents <= 0 or coalesce(destination_last4, '') !~ '^[0-9]{4}$' or coalesce(destination_id, '') = '' then
    return jsonb_build_object('action', 'refused', 'claim_id', null, 'reason', 'The payout amount or bank account is not valid.');
  end if;
  if public.payout_driver_blocked(target_driver) then
    return jsonb_build_object('action', 'blocked', 'claim_id', null, 'reason', 'A payout needs admin review before another one can start.');
  end if;
  if exists (
    select 1 from public.recovery_obligations
    where driver_id = target_driver and status = 'recovery_due'
  ) then
    return jsonb_build_object('action', 'blocked', 'claim_id', null, 'reason', 'A recovery is still open.');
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
  perform 1 from public.platform_settings where id = 1 for update;
  select * into claim from public.stripe_payout_claims where id = target_claim for update;
  if not found or claim.state <> 'sending' or claim.stripe_payout_id is not null then
    return false;
  end if;
  if not exists (
    select 1 from public.platform_settings settings
    where settings.id = 1
      and settings.automated_payouts_enabled
      and settings.payout_operating_mode in ('pilot', 'all')
  ) or not public.payout_rollout_allows(claim.driver_id, claim.livemode) then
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

create or replace function public.queue_payout_restorations()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.driver_payout_enrollments enrollment
  set state = case
        when exists (
          select 1 from public.driver_bank_payouts payout
          where payout.driver_id = enrollment.driver_id
            and payout.status in ('pending', 'in_transit')
        ) or exists (
          select 1 from public.stripe_payout_claims claim
          where claim.driver_id = enrollment.driver_id
            and claim.state in ('open', 'sending', 'ambiguous')
        ) then 'restore_deferred'
        else 'restore_pending'
      end,
      restore_pending = true,
      updated_at = now()
  where enrollment.state = 'enrolled';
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
  perform 1 from public.platform_settings where id = 1 for update;
  update public.platform_settings
  set automated_payouts_enabled = coalesce(enabled, false), updated_at = now()
  where id = 1;
  if not coalesce(enabled, false) then
    perform public.queue_payout_restorations();
  end if;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'set_automated_payouts', 'platform_settings', null, jsonb_build_object('enabled', coalesce(enabled, false)));
end;
$$;

create or replace function public.set_payout_operating_mode(target_mode text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  payouts_on boolean;
begin
  if not public.is_admin() or public.actor_is_test() then
    raise exception 'only a real admin can change the payout mode';
  end if;
  if coalesce(target_mode, '') not in ('disabled', 'pilot', 'all') then
    raise exception 'that payout mode is not available';
  end if;
  select settings.automated_payouts_enabled
    into payouts_on
  from public.platform_settings settings
  where settings.id = 1
  for update;
  if coalesce(payouts_on, false) and target_mode <> 'disabled' then
    raise exception 'turn automated payouts off before changing the payout mode';
  end if;
  update public.platform_settings
  set payout_operating_mode = target_mode, updated_at = now()
  where id = 1;
  if target_mode = 'disabled' then
    perform public.queue_payout_restorations();
  end if;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'set_payout_operating_mode', 'platform_settings', null, jsonb_build_object('mode', target_mode));
end;
$$;

create or replace function public.set_payout_exclusion(target_driver uuid, excluded boolean, reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() or public.actor_is_test() then
    raise exception 'only a real admin can change a payout exclusion';
  end if;
  if target_driver is null then
    raise exception 'choose a driver';
  end if;
  if coalesce(excluded, false) then
    insert into public.driver_payout_enrollments (
      driver_id, livemode, state, original_interval, original_delay_days,
      restore_pending, excluded_at, exclusion_reason
    )
    select account.driver_id,
           account.livemode,
           'excluded',
           'daily',
           2,
           false,
           now(),
           left(btrim(coalesce(reason, 'Excluded by an admin.')), 300)
    from public.driver_connect_accounts account
    where account.driver_id = target_driver
    order by account.livemode desc
    limit 1
    on conflict (driver_id) do update
    set excluded_at = now(),
        exclusion_reason = left(btrim(coalesce(reason, 'Excluded by an admin.')), 300),
        updated_at = now();
    update public.driver_payout_enrollments enrollment
    set state = case
          when exists (
            select 1 from public.driver_bank_payouts payout
            where payout.driver_id = enrollment.driver_id
              and payout.status in ('pending', 'in_transit')
          ) or exists (
            select 1 from public.stripe_payout_claims claim
            where claim.driver_id = enrollment.driver_id
              and claim.state in ('open', 'sending', 'ambiguous')
          ) then 'restore_deferred'
          else 'restore_pending'
        end,
        restore_pending = true,
        updated_at = now()
    where enrollment.driver_id = target_driver
      and enrollment.state in ('enrolled', 'pending_schedule');
  else
    update public.driver_payout_enrollments
    set state = case
          when state in ('restore_pending', 'restore_deferred', 'enrolled', 'pending_schedule') then 'enrolled'
          else 'restored'
        end,
        excluded_at = null,
        exclusion_reason = null,
        restore_pending = false,
        updated_at = now()
    where driver_id = target_driver;
  end if;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (
    auth.uid(),
    'set_payout_exclusion',
    'profile',
    target_driver,
    jsonb_build_object('excluded', coalesce(excluded, false), 'reason', left(btrim(coalesce(reason, '')), 300))
  );
end;
$$;

create or replace function public.save_payout_enrollment(
  target_driver uuid,
  target_livemode boolean,
  original_interval text,
  original_delay integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only the payout scheduler can save an enrollment';
  end if;
  if original_interval is null or original_interval not in ('manual', 'daily', 'weekly', 'monthly') then
    raise exception 'the original payout schedule could not be recorded';
  end if;
  insert into public.driver_payout_enrollments (
    driver_id, livemode, state, original_interval, original_delay_days
  ) values (
    target_driver, target_livemode, 'pending_schedule', original_interval, original_delay
  )
  on conflict (driver_id) do update
  set state = 'pending_schedule',
      livemode = excluded.livemode,
      original_interval = case
        when public.driver_payout_enrollments.state = 'restored' then excluded.original_interval
        else public.driver_payout_enrollments.original_interval
      end,
      original_delay_days = case
        when public.driver_payout_enrollments.state = 'restored' then excluded.original_delay_days
        else public.driver_payout_enrollments.original_delay_days
      end,
      updated_at = now()
  where public.driver_payout_enrollments.state in ('restored', 'pending_schedule')
    and public.driver_payout_enrollments.excluded_at is null;
end;
$$;

create or replace function public.complete_payout_enrollment(target_driver uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only the payout scheduler can finish an enrollment';
  end if;
  update public.driver_payout_enrollments
  set state = 'enrolled',
      enrolled_at = coalesce(enrolled_at, now()),
      restore_pending = false,
      restore_error = null,
      last_eligibility_at = now(),
      last_eligibility_ok = true,
      updated_at = now()
  where driver_id = target_driver
    and state = 'pending_schedule'
    and excluded_at is null;
end;
$$;

create or replace function public.mark_payout_review(target_driver uuid, reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only the payout scheduler can hold an enrollment';
  end if;
  insert into public.driver_payout_enrollments (
    driver_id, livemode, state, original_interval, original_delay_days, restore_error, last_eligibility_at, last_eligibility_ok
  )
  select account.driver_id, account.livemode, 'needs_review', 'daily', 2, left(btrim(reason), 300), now(), false
  from public.driver_connect_accounts account
  where account.driver_id = target_driver
  on conflict (driver_id) do update
  set state = 'needs_review',
      restore_error = left(btrim(reason), 300),
      last_eligibility_at = now(),
      last_eligibility_ok = false,
      updated_at = now()
  where public.driver_payout_enrollments.state is distinct from 'enrolled';
end;
$$;

create or replace function public.payout_enrollment_queue(target_livemode boolean)
returns table (
  driver_id uuid,
  stripe_account_id text,
  state text,
  history_clear boolean,
  original_interval text,
  original_delay_days integer
)
language sql
stable
security definer
set search_path = public
as $$
  select account.driver_id,
         account.stripe_account_id,
         enrollment.state,
         public.payout_history_is_clear(account.driver_id),
         enrollment.original_interval,
         enrollment.original_delay_days
  from public.driver_connect_accounts account
  join public.profiles driver on driver.id = account.driver_id
  join public.drivers record on record.profile_id = account.driver_id
  left join public.driver_payout_enrollments enrollment on enrollment.driver_id = account.driver_id
  where account.livemode = target_livemode
    and account.payouts_enabled
    and account.disabled_reason is null
    and record.status in ('approved_new', 'active', 'paused')
    and (
      (target_livemode and driver.is_test is false)
      or (not target_livemode and driver.is_test is true)
    )
    and exists (
      select 1 from public.platform_settings settings
      where settings.id = 1
        and settings.automated_payouts_enabled
        and settings.payout_operating_mode = 'all'
    )
    and (enrollment.state is null or enrollment.state in ('pending_schedule', 'restored'))
    and enrollment.excluded_at is null
    and not exists (
      select 1 from public.driver_bank_payouts payout
      where payout.driver_id = account.driver_id
        and payout.status in ('pending', 'in_transit')
    )
    and not exists (
      select 1 from public.stripe_payout_claims claim
      where claim.driver_id = account.driver_id
        and claim.state in ('open', 'sending', 'ambiguous')
    )
    and not exists (
      select 1 from public.recovery_obligations recovery
      where recovery.driver_id = account.driver_id and recovery.status = 'recovery_due'
    )
    and not exists (
      select 1
      from public.ledger_entries ledger
      join public.job_disputes dispute on dispute.job_id = ledger.job_id
      where ledger.driver_id = account.driver_id
        and dispute.payout_hold
        and dispute.resolved_at is null
    )
    and not exists (
      select 1
      from public.ledger_entries ledger
      join public.card_disputes dispute on dispute.job_id = ledger.job_id
      where ledger.driver_id = account.driver_id
        and dispute.outcome is null
    );
$$;

create or replace function public.record_payout_scheduler_heartbeat()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only the payout scheduler can record its heartbeat';
  end if;
  update public.platform_settings
  set payout_scheduler_at = now(), payout_scheduler_stale = false, updated_at = now()
  where id = 1;
end;
$$;

create or replace function public.record_payout_recovery_heartbeat()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only payout recovery can record its heartbeat';
  end if;
  update public.platform_settings
  set payout_recovery_at = now(), updated_at = now()
  where id = 1;
end;
$$;

create or replace function public.mark_payout_restored(target_driver uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only payout recovery can finish a restoration';
  end if;
  update public.driver_payout_enrollments
  set state = case when excluded_at is null then 'restored' else 'excluded' end,
      restore_pending = false,
      restore_error = null,
      updated_at = now()
  where driver_id = target_driver
    and state in ('restore_pending', 'restore_deferred')
    and not exists (
      select 1 from public.driver_bank_payouts payout
      where payout.driver_id = target_driver and payout.status in ('pending', 'in_transit')
    )
    and not exists (
      select 1 from public.stripe_payout_claims claim
      where claim.driver_id = target_driver and claim.state in ('open', 'sending', 'ambiguous')
    );
end;
$$;

create or replace function public.payout_watchdog()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  secret_ready boolean := false;
begin
  update public.platform_settings
  set payout_watchdog_at = now(),
      payout_scheduler_stale = (
        automated_payouts_enabled
        and payout_operating_mode in ('pilot', 'all')
        and (payout_scheduler_at is null or payout_scheduler_at < now() - interval '20 minutes')
      ),
      updated_at = now()
  where id = 1;

  if not public.payout_automation_enabled() or not public.payout_mode_active() then
    perform public.queue_payout_restorations();
  end if;

  update public.driver_payout_enrollments enrollment
  set state = 'restore_deferred', updated_at = now()
  where enrollment.restore_pending
    and enrollment.state in ('restore_pending', 'excluded')
    and (
      exists (
        select 1 from public.driver_bank_payouts payout
        where payout.driver_id = enrollment.driver_id
          and payout.status in ('pending', 'in_transit')
      )
      or exists (
        select 1 from public.stripe_payout_claims claim
        where claim.driver_id = enrollment.driver_id
          and claim.state in ('open', 'sending', 'ambiguous')
      )
    );

  begin
    secret_ready := to_regclass('vault.decrypted_secrets') is not null
      and exists (select 1 from vault.decrypted_secrets where name = 'pickuply_stripe_secret');
  exception
    when others then
      secret_ready := false;
  end;

  if not secret_ready then
    update public.driver_payout_enrollments
    set restore_error = 'Independent Stripe restoration is not configured.',
        updated_at = now()
    where restore_pending
      and state = 'restore_pending'
      and restore_error is null;
  end if;
end;
$$;

create or replace function public.admin_payout_rollout_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  settings public.platform_settings%rowtype;
begin
  if not public.is_admin() or public.actor_is_test() then
    return '{}'::jsonb;
  end if;
  select * into settings from public.platform_settings where id = 1;
  return jsonb_build_object(
    'mode', settings.payout_operating_mode,
    'enabled', settings.automated_payouts_enabled,
    'scheduler_at', settings.payout_scheduler_at,
    'recovery_at', settings.payout_recovery_at,
    'watchdog_at', settings.payout_watchdog_at,
    'scheduler_stale', settings.payout_scheduler_stale,
    'connected_live', (
      select count(*) from public.driver_connect_accounts account
      join public.profiles driver on driver.id = account.driver_id
      where account.livemode is true and driver.is_test is false
    ),
    'enrolled', (select count(*) from public.driver_payout_enrollments where state = 'enrolled'),
    'awaiting_enrollment', (select count(*) from public.driver_payout_enrollments where state = 'pending_schedule'),
    'excluded', (select count(*) from public.driver_payout_enrollments where excluded_at is not null),
    'needs_review', (select count(*) from public.driver_payout_enrollments where state = 'needs_review'),
    'restore_pending', (select count(*) from public.driver_payout_enrollments where state = 'restore_pending'),
    'restore_deferred', (select count(*) from public.driver_payout_enrollments where state = 'restore_deferred'),
    'pending_payouts', (
      select count(*) from public.driver_bank_payouts payout
      join public.profiles driver on driver.id = payout.driver_id
      where payout.status in ('pending', 'in_transit') and driver.is_test is false
    ),
    'failed_payouts', (
      select count(*) from public.driver_bank_payouts payout
      join public.profiles driver on driver.id = payout.driver_id
      where payout.status = 'failed' and driver.is_test is false
    ),
    'exceptions', (select count(*) from public.payout_reconciliation_exceptions where resolved_at is null),
    'eligible', (
      select count(*)
      from public.driver_connect_accounts account
      join public.profiles driver on driver.id = account.driver_id
      join public.drivers record on record.profile_id = account.driver_id
      where account.livemode is true
        and driver.is_test is false
        and account.payouts_enabled
        and account.disabled_reason is null
        and record.status in ('approved_new', 'active', 'paused')
        and public.payout_history_is_clear(account.driver_id)
        and not exists (
          select 1 from public.driver_payout_enrollments enrollment
          where enrollment.driver_id = account.driver_id and enrollment.excluded_at is not null
        )
        and not exists (
          select 1 from public.driver_bank_payouts payout
          where payout.driver_id = account.driver_id and payout.status in ('pending', 'in_transit')
        )
        and not exists (
          select 1 from public.stripe_payout_claims claim
          where claim.driver_id = account.driver_id and claim.state in ('open', 'sending', 'ambiguous')
        )
        and not exists (
          select 1 from public.recovery_obligations recovery
          where recovery.driver_id = account.driver_id and recovery.status = 'recovery_due'
        )
    ),
    'ineligible', (
      select count(*)
      from public.driver_connect_accounts account
      join public.profiles driver on driver.id = account.driver_id
      where account.livemode is true
        and driver.is_test is false
        and not (
          account.payouts_enabled
          and account.disabled_reason is null
          and exists (
            select 1 from public.drivers record
            where record.profile_id = account.driver_id
              and record.status in ('approved_new', 'active', 'paused')
          )
          and public.payout_history_is_clear(account.driver_id)
          and not exists (
            select 1 from public.driver_payout_enrollments enrollment
            where enrollment.driver_id = account.driver_id and enrollment.excluded_at is not null
          )
          and not exists (
            select 1 from public.driver_bank_payouts payout
            where payout.driver_id = account.driver_id and payout.status in ('pending', 'in_transit')
          )
          and not exists (
            select 1 from public.stripe_payout_claims claim
            where claim.driver_id = account.driver_id and claim.state in ('open', 'sending', 'ambiguous')
          )
          and not exists (
            select 1 from public.recovery_obligations recovery
            where recovery.driver_id = account.driver_id and recovery.status = 'recovery_due'
          )
        )
    )
  );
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
    'payouts',
    'payout-recovery'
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
    'payouts',
    'payout-recovery'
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

revoke all on function public.payout_mode_active() from public, anon, authenticated, service_role;
revoke all on function public.payout_history_is_clear(uuid) from public, anon, authenticated, service_role;
revoke all on function public.payout_rollout_allows(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.queue_payout_restorations() from public, anon, authenticated, service_role;
revoke all on function public.set_payout_operating_mode(text) from public, anon, authenticated, service_role;
revoke all on function public.set_payout_exclusion(uuid, boolean, text) from public, anon, authenticated, service_role;
revoke all on function public.save_payout_enrollment(uuid, boolean, text, integer) from public, anon, authenticated, service_role;
revoke all on function public.complete_payout_enrollment(uuid) from public, anon, authenticated, service_role;
revoke all on function public.mark_payout_review(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.payout_enrollment_queue(boolean) from public, anon, authenticated, service_role;
revoke all on function public.record_payout_scheduler_heartbeat() from public, anon, authenticated, service_role;
revoke all on function public.record_payout_recovery_heartbeat() from public, anon, authenticated, service_role;
revoke all on function public.mark_payout_restored(uuid) from public, anon, authenticated, service_role;
revoke all on function public.payout_watchdog() from public, anon, authenticated, service_role;
revoke all on function public.admin_payout_rollout_summary() from public, anon, authenticated, service_role;

grant execute on function public.set_payout_operating_mode(text) to authenticated;
grant execute on function public.set_payout_exclusion(uuid, boolean, text) to authenticated;
grant execute on function public.admin_payout_rollout_summary() to authenticated;
grant execute on function public.save_payout_enrollment(uuid, boolean, text, integer) to service_role;
grant execute on function public.complete_payout_enrollment(uuid) to service_role;
grant execute on function public.mark_payout_review(uuid, text) to service_role;
grant execute on function public.payout_enrollment_queue(boolean) to service_role;
grant execute on function public.record_payout_scheduler_heartbeat() to service_role;
grant execute on function public.record_payout_recovery_heartbeat() to service_role;
grant execute on function public.mark_payout_restored(uuid) to service_role;
grant execute on function public.payout_watchdog() to service_role;

insert into public.driver_payout_enrollments (
  driver_id, livemode, state, original_interval, original_delay_days, restore_pending, restore_error
)
select account.driver_id, true, 'restore_deferred', 'daily', 2, true,
       'The pilot payout is still open. Restore the daily schedule only after it finishes.'
from public.driver_connect_accounts account
where account.stripe_account_id = 'acct_1Ub29QDGm0M28Q4c'
  and account.livemode is true
on conflict (driver_id) do nothing;

insert into supabase_migrations.schema_migrations (version, name)
values ('0169', 'payout_rollout');

notify pgrst, 'reload schema';

commit;
