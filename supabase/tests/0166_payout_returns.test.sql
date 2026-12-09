-- Paid bank returns, in-transit status, and a non-destructive rollback check.
-- Uses the local synthetic payouts and rolls every change back.

begin;

update public.platform_settings set payout_operating_mode = 'pilot' where id = 1;

create extension if not exists pgtap with schema extensions;
set local search_path to public, extensions;
select plan(31);

select is(public.payout_automation_enabled(), false, 'automated bank payouts stay off');

select public.apply_payout_webhook(
  'acct_localshot', 'po_localtransit', 'pending', 1000, '2026-12-09', 'standard', false,
  null, null, null, 0, now(), null, null, 'txn_localtransit', null
);
select public.apply_payout_webhook(
  'acct_localshot', 'po_localtransit', 'in_transit', 1000, '2026-12-09', 'standard', false,
  null, null, null, 0, now(), null, null, 'txn_localtransit', null
);
select is(
  (select status from public.driver_bank_payouts where stripe_payout_id = 'po_localtransit'),
  'in_transit',
  'a pending payout can move in transit'
);
select public.apply_payout_webhook(
  'acct_localshot', 'po_localtransit', 'pending', 1000, '2026-12-09', 'standard', false,
  null, null, null, 0, now(), null, null, 'txn_localtransit', null
);
select is(
  (select status from public.driver_bank_payouts where stripe_payout_id = 'po_localtransit'),
  'in_transit',
  'a late pending event does not pull an in-transit payout backward'
);
select public.apply_payout_webhook(
  'acct_localshot', 'po_localtransit', 'paid', 1000, '2026-12-09', 'standard', false,
  null, null, null, 0, now(), null, null, 'txn_localtransit', null
);
select is(
  (select status from public.driver_bank_payouts where stripe_payout_id = 'po_localtransit'),
  'paid',
  'an in-transit payout can be marked paid'
);

select public.apply_payout_webhook(
  'acct_localshot', 'po_localfailpend', 'pending', 500, null, 'standard', false,
  null, null, null, 0, now(), null, null, null, null
);
select public.apply_payout_webhook(
  'acct_localshot', 'po_localfailpend', 'failed', 500, null, 'standard', false,
  'account_closed', 'The bank account is closed.', null, 0, now(), null, 'txn_localfailpend', null, false
);
select is(
  (select status from public.driver_bank_payouts where stripe_payout_id = 'po_localfailpend'),
  'failed',
  'a pending payout can fail'
);

select public.apply_payout_webhook(
  'acct_localshot', 'po_localfailmove', 'in_transit', 500, null, 'standard', false,
  null, null, null, 0, now(), null, null, null, null
);
select public.apply_payout_webhook(
  'acct_localshot', 'po_localfailmove', 'failed', 500, null, 'standard', false,
  'could_not_process', 'The bank could not process this payout.', null, 0, now(), null, 'txn_localfailmove', null, false
);
select is(
  (select status from public.driver_bank_payouts where stripe_payout_id = 'po_localfailmove'),
  'failed',
  'an in-transit payout can fail'
);

select public.apply_payout_webhook(
  'acct_localshot', 'po_localshotpaid', 'failed', 15725, '2026-12-04', 'standard', false,
  'account_closed', 'The bank returned this payout.', null, 0, now(), null, null, 'txn_localpaid157', null
);
select is(
  (select status from public.driver_bank_payouts where stripe_payout_id = 'po_localshotpaid'),
  'paid',
  'a bank return without a failure transaction does not mark the payout failed'
);
select is(
  (select count(*)::int from public.payout_reconciliation_exceptions
    where stripe_payout_id = 'po_localshotpaid'
      and reason = 'A bank return was reported without a Stripe failure balance transaction.'
      and resolved_at is null),
  1,
  'a missing failure transaction opens one exception'
);
select is(
  (select count(*)::int from public.driver_payout_allocations
    where stripe_payout_id = 'po_localshotpaid' and reversed_at is null),
  2,
  'the booking lines stay active until the return is verified'
);

select public.apply_payout_webhook(
  'acct_localshot', 'po_localshotpaid', 'failed', 15725, '2026-12-04', 'standard', false,
  'account_closed', 'The bank returned this payout.', null, 0, now(), null,
  'txn_localreturn157', 'txn_localpaid157', false
);
select is(
  (select status from public.driver_bank_payouts where stripe_payout_id = 'po_localshotpaid'),
  'failed',
  'a verified bank return changes the paid payout to failed'
);
select is(
  (select previous_status from public.driver_bank_payouts where stripe_payout_id = 'po_localshotpaid'),
  'paid',
  'the original paid status is kept as the previous status'
);
select is(
  (select amount_cents from public.driver_bank_payouts where stripe_payout_id = 'po_localshotpaid'),
  15725,
  'the original payout amount stays $157.25'
);
select is(
  (select failure_balance_transaction from public.driver_bank_payouts where stripe_payout_id = 'po_localshotpaid'),
  'txn_localreturn157',
  'the Stripe failure transaction is saved'
);
select is(
  (select count(*)::int from public.driver_payout_allocations where stripe_payout_id = 'po_localshotpaid'),
  2,
  'both booking associations remain'
);
select is(
  (select coalesce(sum(amount_cents), 0)::int from public.driver_payout_allocations where stripe_payout_id = 'po_localshotpaid'),
  15725,
  'the historical allocated amounts still add up to $157.25'
);
select is(
  (select count(*)::int from public.driver_payout_allocations where stripe_payout_id = 'po_localshotpaid' and reversed_at is not null),
  2,
  'the active allocation is reversed without deleting the rows'
);
select is(
  (select coalesce(sum(amount_cents), 0)::int from public.driver_bank_payouts
    where stripe_payout_id in ('po_localshotpaid', 'po_localshotpend') and status = 'paid'),
  0,
  'the returned $157.25 is no longer counted as a successful bank payout'
);
select is(
  (select public.ledger_payout_remaining('a1650000-0000-4000-8000-000000000201')),
  0,
  'returned funds that are not available yet stay on hold'
);
select is(
  (select count(*)::int from public.payout_reconciliation_exceptions
    where stripe_payout_id = 'po_localshotpaid'
      and reason = 'A paid bank payout was returned and needs reconciliation.'
      and resolved_at is null),
  1,
  'the return opens one reconciliation exception'
);

select public.apply_payout_webhook(
  'acct_localshot', 'po_localshotpaid', 'failed', 15725, '2026-12-04', 'standard', false,
  'account_closed', 'The bank returned this payout.', null, 0, now(), null,
  'txn_localreturn157', 'txn_localpaid157', false
);
select is(
  (select count(*)::int from public.payout_reconciliation_exceptions
    where stripe_payout_id = 'po_localshotpaid'
      and reason = 'A paid bank payout was returned and needs reconciliation.'
      and resolved_at is null),
  1,
  'a duplicate failure event does not open a second exception'
);

select public.apply_payout_webhook(
  'acct_localshot', 'po_localshotpaid', 'paid', 15725, '2026-12-04', 'standard', false,
  null, null, null, 0, now(), null, null, 'txn_localpaid157', null
);
select public.apply_payout_webhook(
  'acct_localshot', 'po_localshotpaid', 'pending', 15725, '2026-12-04', 'standard', false,
  null, null, null, 0, now(), null, null, 'txn_localpaid157', null
);
select is(
  (select status from public.driver_bank_payouts where stripe_payout_id = 'po_localshotpaid'),
  'failed',
  'a late paid or pending event does not undo a verified failure'
);

select is(
  (select count(*)::int from public.ledger_entries where stripe_transfer_id in ('tr_localshota', 'tr_localshotb', 'tr_localshotc')),
  3,
  'the return does not create another Stripe transfer'
);
select is(
  (select count(*)::int from public.driver_bank_payouts where stripe_payout_id in ('po_localshotpaid', 'po_localshotpend')),
  2,
  'the return does not create another bank payout for the original bookings'
);

update public.platform_settings
set automated_payouts_enabled = true,
    payout_pilot_driver_id = '1329f574-7068-4d02-b13b-8050505b87b1'
where id = 1;
select is(
  (public.begin_payout_send('1329f574-7068-4d02-b13b-8050505b87b1', false, 15725, '9297', 'ba_localshot', false)->>'action'),
  'blocked',
  'an open return exception blocks another bank payout'
);
update public.platform_settings set automated_payouts_enabled = false where id = 1;

select public.apply_payout_webhook(
  'acct_localshot', 'po_localshotpaid', 'failed', 15725, '2026-12-04', 'standard', false,
  'account_closed', 'The bank returned this payout.', null, 0, now(), null,
  'txn_localreturn157', 'txn_localpaid157', true
);
select is(
  (public.ledger_payout_remaining('a1650000-0000-4000-8000-000000000201')
    + public.ledger_payout_remaining('a1650000-0000-4000-8000-000000000202')),
  0,
  'available returned funds stay on hold while reconciliation is open'
);

update public.payout_reconciliation_exceptions
set resolved_at = now()
where stripe_payout_id = 'po_localshotpaid'
  and reason = 'A paid bank payout was returned and needs reconciliation.'
  and resolved_at is null;
select is(
  (public.ledger_payout_remaining('a1650000-0000-4000-8000-000000000201')
    + public.ledger_payout_remaining('a1650000-0000-4000-8000-000000000202')),
  15725,
  'reconciled returned earnings are no longer held twice'
);
select is(
  (public.begin_payout_send('1329f574-7068-4d02-b13b-8050505b87b1', false, 15725, '9297', 'ba_localshot', false)->>'action'),
  'disabled',
  'reconciling a return does not start a payout while automation is off'
);
select is(public.payout_automation_enabled(), false, 'the payout switch is off at the end of the return scenario');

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

create or replace function public.next_payout_status(current_status text, incoming_status text, return_verified boolean)
returns text
language sql
immutable
as $$
  select public.next_payout_status(current_status, incoming_status);
$$;

select is(
  public.next_payout_status('paid', 'failed', true),
  'paid',
  'the rollback stops a later paid payout from becoming failed'
);
select is(
  (select count(*)::int from public.driver_payout_allocations where stripe_payout_id = 'po_localshotpaid'),
  2,
  'the rollback does not erase the booking allocations'
);
select is(
  (select count(*)::int from public.driver_bank_payouts where stripe_payout_id = 'po_localshotpaid'),
  1,
  'the rollback does not erase the payout'
);

select * from finish();
rollback;
