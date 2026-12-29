-- Removes the booking checks added in 0198.
-- Do not apply this file to the hosted project unless the owner asks to roll 0198 back.
-- Run it in one transaction. Offers closed by a disciplinary removal stay closed.

create function pg_temp.patch(fn regprocedure, find text, replacement text)
returns void language plpgsql as $$
declare
  src text := replace(pg_get_functiondef(fn), chr(13), '');
  needle text := replace(find, chr(13), '');
begin
  if position(needle in src) = 0 then
    raise exception 'patch target not found in %: %', fn, needle;
  end if;
  execute replace(src, needle, replacement);
end;
$$;

drop trigger a_job_offers_guard_closed on public.job_offers;
drop function public.guard_closed_offer_direct_update();

select pg_temp.patch('public.record_review_discipline(uuid, text, text, public.driver_status)',
$find$  returning * into saved;
  update public.job_offers
  set status = 'expired', unavailable_at = now()
  where driver_id = target and status = 'active';
$find$,
$repl$  returning * into saved;
$repl$);

select pg_temp.patch('public.choose_offer(uuid)',
$find$if public.account_restriction_active(offer_row.driver_id) then$find$,
$repl$if public.account_is_suspended(offer_row.driver_id) then$repl$);

select pg_temp.patch('public.release_overdue_job(uuid)',
$find$and not public.account_restriction_active(offers.driver_id)$find$,
$repl$and not public.account_is_suspended(offers.driver_id)$repl$);

select pg_temp.patch('public.admin_assign_driver(uuid, uuid)',
$find$  if public.account_is_suspended(job_row.customer_id) then
    raise exception 'This request is no longer available.';
  end if;
  if not found
    or public.account_restriction_active(target_driver)
    or driver_row.status not in ('active', 'approved_new')$find$,
$repl$  if not found
    or driver_row.status not in ('active', 'approved_new')$repl$);

select pg_temp.patch(fn,
$find$and public.coverage_matches(drivers.profile_id, pickup_area)
    and not public.account_restriction_active(drivers.profile_id);$find$,
$repl$and public.coverage_matches(drivers.profile_id, pickup_area);$repl$)
from unnest(array['public.drivers_covering_pickup(text)', 'public.drivers_covering_pickup(text, uuid)']::regprocedure[]) fn;

select pg_temp.patch('public.reassign_flagged_job(uuid, uuid)',
$find$or public.account_restriction_active(next_driver) then$find$,
$repl$or public.account_is_suspended(next_driver) then$repl$);

select pg_temp.patch(fn,
$find$or public.account_restriction_active(new_driver)$find$,
$repl$or public.account_is_suspended(new_driver)$repl$)
from unnest(array[
  'public.replace_assigned_driver(uuid, uuid, integer, text, text, boolean, text)',
  'public.begin_higher_price_replacement(uuid, uuid, integer, text, text, boolean, text)']::regprocedure[]) fn;

drop function public.account_restriction_active(uuid);

drop function pg_temp.patch(regprocedure, text, text);
