-- Closes Dallas recruitment by locking the market again. Run as the database owner.
-- Locking turns every Dallas switch off and revokes any launch-stage
-- authorizations. Applications, memberships, credentials, and attribution are kept.
-- Georgia is not touched. Running it again when Dallas is already locked changes nothing.
-- One statement, so any error changes nothing.

do $$
declare
  reason text := 'Dallas recruitment rollback: relock the market and keep applications';
  tx public.markets%rowtype;
  kept bigint;
begin
  if to_regprocedure('public.set_market_stage_authorization(text, text, boolean, text)') is null then
    raise exception 'migration 0193 (launch stages) is not applied';
  end if;
  select * into tx from public.markets where slug = 'dallas-fort-worth' and not legacy_operating for update;
  if tx.id is null then
    raise exception 'the Dallas market is missing';
  end if;
  select count(*) into kept from public.driver_markets where market_id = tx.id;

  if not tx.activation_locked then
    perform public.set_market_activation_lock('dallas-fort-worth', true, reason);
  end if;

  select * into tx from public.markets where id = tx.id;
  if not tx.activation_locked
    or tx.recruitment_open or tx.requests_open or tx.paid_bookings_open
    or tx.driver_approval_authorized or tx.requests_authorized or tx.paid_bookings_authorized then
    raise exception 'Dallas was not fully locked';
  end if;
  if (select count(*) from public.driver_markets where market_id = tx.id) <> kept then
    raise exception 'Dallas applications changed during rollback';
  end if;
  raise notice 'Dallas is locked. % Dallas applications and memberships kept.', kept;
end;
$$;
