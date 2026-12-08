-- Stop accepting a paid-to-failed bank return.
-- This does not delete payout rows, allocation rows, ledger rows, or the saved failure transaction ids.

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
