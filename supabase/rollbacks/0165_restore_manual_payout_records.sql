-- Removes automated bank payouts and restores the previous payout record.
-- Payouts that Stripe already sent are not reversed. Run this only on the local database
-- until the owner approves a hosted rollback.

drop function if exists public.admin_unpaid_earnings();
drop function if exists public.driver_payout_statements();
drop function if exists public.driver_earnings_board();
drop function if exists public.note_missed_schedules();
drop function if exists public.flag_stale_payout_earnings();
drop function if exists public.payout_claims_to_recover(boolean);
drop function if exists public.payout_candidates(boolean);
drop function if exists public.payout_automation_enabled();
drop function if exists public.release_payout_block(uuid);
drop function if exists public.resolve_payout_exception(uuid);
drop function if exists public.set_automated_payouts(boolean);
drop function if exists public.apply_historical_payout(uuid, text, integer, date, boolean, text, text);
drop function if exists public.record_claimed_payout(uuid, text, text, integer, date, text, boolean, text, text, text, text, integer, timestamptz, text);
drop function if exists public.attach_payout_allocation(uuid, text);
drop function if exists public.note_payout_failed(uuid, text, text);
drop function if exists public.note_payout_unknown(uuid);
drop function if exists public.cancel_payout_claim(uuid, text);
drop function if exists public.payout_claim_is_clear(uuid);
drop function if exists public.begin_payout_send(uuid, boolean, integer, text, text, boolean);
drop function if exists public.classify_payout_match(uuid, integer);
drop function if exists public.payout_driver_blocked(uuid);
drop function if exists public.note_payout_exception(uuid, text, integer, text);
drop function if exists public.notify_driver_payout(uuid, text, text, integer, text);
drop function if exists public.payout_money(integer);
drop function if exists public.next_payout_status(text, text);
drop function if exists public.payout_failure_is_permanent(text);
drop function if exists public.ledger_payout_remaining(uuid);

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
as $function$
declare
  driver uuid;
begin
  if payout_status not in ('pending', 'paid', 'failed') then
    return;
  end if;
  select driver_id into driver from public.driver_connect_accounts where stripe_account_id = account_id;
  if driver is null then
    return;
  end if;
  insert into public.driver_bank_payouts (stripe_payout_id, driver_id, amount_cents, status)
  values (payout_id, driver, amount_cents, payout_status)
  on conflict (stripe_payout_id) do update
    set status = excluded.status, amount_cents = excluded.amount_cents;
end;
$function$;

drop function if exists public.apply_payout_webhook(text, text, text, integer, date, text, boolean, text, text, text, integer, timestamptz, text);

drop table if exists public.driver_payout_allocations;
drop table if exists public.payout_reconciliation_exceptions;
drop table if exists public.stripe_payout_claims;

alter table public.driver_bank_payouts
  drop constraint if exists driver_bank_payouts_source,
  drop constraint if exists driver_bank_payouts_last4,
  drop constraint if exists driver_bank_payouts_fee,
  drop constraint if exists driver_bank_payouts_currency;

alter table public.driver_bank_payouts
  drop column if exists currency,
  drop column if exists method,
  drop column if exists automatic,
  drop column if exists arrival_date,
  drop column if exists destination_bank,
  drop column if exists destination_last4,
  drop column if exists fee_cents,
  drop column if exists failure_code,
  drop column if exists failure_message,
  drop column if exists initiated_at,
  drop column if exists paid_at,
  drop column if exists livemode,
  drop column if exists source,
  drop column if exists idempotency_key,
  drop column if exists attempt_token,
  drop column if exists notify,
  drop column if exists updated_at;

alter table public.driver_bank_payouts drop constraint if exists driver_bank_payouts_status_check;
alter table public.driver_bank_payouts
  add constraint driver_bank_payouts_status_check
  check (status in ('pending', 'paid', 'failed'));

alter table public.platform_settings drop column if exists automated_payouts_enabled;

alter table public.cron_job_runs drop constraint if exists cron_job_runs_name;
alter table public.cron_job_runs add constraint cron_job_runs_name check (
  job_name in (
    'funnel-retention',
    'payment-deadlines',
    'notifications',
    'auto-complete',
    'transfers',
    'sms'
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
    'sms'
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
      'Transfer sent',
      'Stripe is sending your earnings to your payout account. This is not a bank deposit yet.',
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
