-- Restores the single-driver payout controls from 0168.
-- Does not delete payouts, allocations, transfers, or earnings.
-- Do not apply this file to the hosted project unless the owner asks to roll 0169 back.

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
      where settings.id = 1 and settings.automated_payouts_enabled
    )
    and public.payout_pilot_matches(ledger.driver_id, target_livemode)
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
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only the payout scheduler can start a payout';
  end if;
  select settings.automated_payouts_enabled
    into payouts_on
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
      if not coalesce(payouts_on, false) or not public.payout_pilot_matches(target_driver, target_livemode) then
        update public.stripe_payout_claims
        set state = 'canceled',
            failure_message = 'The payout pilot or automation switch changed before the payout was sent.',
            updated_at = now()
        where id = claim.id
          and stripe_payout_id is null
          and state in ('open', 'sending', 'ambiguous');
        return jsonb_build_object(
          'action', case when coalesce(payouts_on, false) then 'refused' else 'disabled' end,
          'claim_id', claim.id,
          'reason', case
            when coalesce(payouts_on, false) then 'This driver is not the payout pilot.'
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
  if not coalesce(payouts_on, false) then
    return jsonb_build_object('action', 'disabled', 'claim_id', null, 'reason', 'Automated bank payouts are off.');
  end if;
  if not public.payout_pilot_matches(target_driver, target_livemode) then
    return jsonb_build_object('action', 'refused', 'claim_id', null, 'reason', 'This driver is not the payout pilot.');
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
    where settings.id = 1 and settings.automated_payouts_enabled
  ) or not public.payout_pilot_matches(claim.driver_id, claim.livemode) then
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
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'set_automated_payouts', 'platform_settings', null, jsonb_build_object('enabled', coalesce(enabled, false)));
end;
$$;

delete from public.cron_job_runs where job_name = 'payout-recovery';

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

drop function if exists public.admin_payout_rollout_summary();
drop function if exists public.payout_watchdog();
drop function if exists public.mark_payout_restored(uuid);
drop function if exists public.record_payout_recovery_heartbeat();
drop function if exists public.record_payout_scheduler_heartbeat();
drop function if exists public.payout_enrollment_queue(boolean);
drop function if exists public.mark_payout_review(uuid, text);
drop function if exists public.complete_payout_enrollment(uuid);
drop function if exists public.save_payout_enrollment(uuid, boolean, text, integer);
drop function if exists public.set_payout_exclusion(uuid, boolean, text);
drop function if exists public.set_payout_operating_mode(text);
drop function if exists public.queue_payout_restorations();
drop function if exists public.payout_rollout_allows(uuid, boolean);
drop function if exists public.payout_history_is_clear(uuid);
drop function if exists public.payout_mode_active();

drop table if exists public.driver_payout_enrollments;

alter table public.platform_settings
  drop column if exists payout_operating_mode,
  drop column if exists payout_scheduler_at,
  drop column if exists payout_recovery_at,
  drop column if exists payout_watchdog_at,
  drop column if exists payout_scheduler_stale;

delete from supabase_migrations.schema_migrations where version = '0169';

notify pgrst, 'reload schema';
