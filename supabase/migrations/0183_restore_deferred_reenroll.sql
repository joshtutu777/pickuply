-- Reconsider restore_deferred enrollments after the blocking payout finishes.
-- Full mode can return an eligible driver to enrolled without changing settlement rules.
-- This file is local until a hosted release is approved. It does not create a payout or transfer.

begin;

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
    and state in ('pending_schedule', 'restore_deferred', 'restore_pending')
    and excluded_at is null
    and not exists (
      select 1 from public.driver_bank_payouts payout
      where payout.driver_id = target_driver
        and payout.status in ('pending', 'in_transit')
    )
    and not exists (
      select 1 from public.stripe_payout_claims claim
      where claim.driver_id = target_driver
        and claim.state in ('open', 'sending', 'ambiguous')
    );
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
    and (
      enrollment.state is null
      or enrollment.state in ('pending_schedule', 'restored', 'restore_deferred', 'restore_pending')
    )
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

create or replace function public.note_payout_restore_failure(target_driver uuid, reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' and not public.is_migration_session() then
    raise exception 'only payout recovery can record a restoration failure';
  end if;
  update public.driver_payout_enrollments
  set restore_attempts = restore_attempts + 1,
      restore_error = left(btrim(coalesce(reason, 'Schedule restoration failed.')), 300),
      updated_at = now()
  where driver_id = target_driver
    and restore_pending
    and state in ('restore_pending', 'restore_deferred', 'excluded');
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

  -- A deferral whose payout already finished must not stay silent.
  update public.driver_payout_enrollments enrollment
  set restore_error = 'The deferred payout has finished. Enrollment or schedule restoration still needs to run.'
  where enrollment.state = 'restore_deferred'
    and enrollment.restore_pending
    and enrollment.updated_at < now() - interval '30 minutes'
    and not exists (
      select 1 from public.driver_bank_payouts payout
      where payout.driver_id = enrollment.driver_id
        and payout.status in ('pending', 'in_transit')
    )
    and not exists (
      select 1 from public.stripe_payout_claims claim
      where claim.driver_id = enrollment.driver_id
        and claim.state in ('open', 'sending', 'ambiguous')
    )
    and (
      enrollment.restore_error is null
      or enrollment.restore_error like 'The pilot payout is still open%'
      or enrollment.restore_error like 'The deferred payout has finished%'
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

revoke all on function public.complete_payout_enrollment(uuid) from public, anon, authenticated, service_role;
revoke all on function public.payout_enrollment_queue(boolean) from public, anon, authenticated, service_role;
revoke all on function public.note_payout_restore_failure(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.payout_watchdog() from public, anon, authenticated, service_role;

grant execute on function public.complete_payout_enrollment(uuid) to service_role;
grant execute on function public.payout_enrollment_queue(boolean) to service_role;
grant execute on function public.note_payout_restore_failure(uuid, text) to service_role;
grant execute on function public.payout_watchdog() to service_role;

insert into supabase_migrations.schema_migrations (version, name)
values ('0183', 'restore_deferred_reenroll');

notify pgrst, 'reload schema';

commit;
