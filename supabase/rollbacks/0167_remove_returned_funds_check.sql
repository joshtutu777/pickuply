-- Removes the admin returned-funds check.
-- Payout rows, booking allocations, and any availability already recorded stay in place.
-- Do not apply this file to the hosted project unless the owner asks to roll 0167 back.

drop function if exists public.confirm_returned_funds(text, text, boolean);
