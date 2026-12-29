-- Keeps active account restrictions in force on the remaining booking paths.
-- Deletion, admin release, and status changes already keep the restriction
-- itself (0191). These paths could still book a restricted driver:
--   an offer sent before a disciplinary removal stayed open and bookable;
--   admin assignment ignored suspensions and restricted phones;
--   replacement ignored restricted phones;
--   a driver could reopen an offer that a suspension had closed.
-- Ordinary declines, pauses, and existing bookings are unchanged.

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

-- Suspended, removed for cause, or using a restricted phone.
create function public.account_restriction_active(target uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.account_needs_phone_restriction(target) or public.profile_phone_restricted(target);
$$;
revoke all on function public.account_restriction_active(uuid) from public, anon, authenticated, service_role;

-- A disciplinary removal closes open offers, as a suspension does.
select pg_temp.patch('public.record_review_discipline(uuid, text, text, public.driver_status)',
$find$  returning * into saved;
$find$,
$repl$  returning * into saved;
  update public.job_offers
  set status = 'expired', unavailable_at = now()
  where driver_id = target and status = 'active';
$repl$);

-- Covers offers left open before this migration.
select pg_temp.patch('public.choose_offer(uuid)',
$find$if public.account_is_suspended(offer_row.driver_id) then$find$,
$repl$if public.account_restriction_active(offer_row.driver_id) then$repl$);

select pg_temp.patch('public.release_overdue_job(uuid)',
$find$and not public.account_is_suspended(offers.driver_id)$find$,
$repl$and not public.account_restriction_active(offers.driver_id)$repl$);

select pg_temp.patch('public.admin_assign_driver(uuid, uuid)',
$find$  if not found
    or driver_row.status not in ('active', 'approved_new')$find$,
$repl$  if public.account_is_suspended(job_row.customer_id) then
    raise exception 'This request is no longer available.';
  end if;
  if not found
    or public.account_restriction_active(target_driver)
    or driver_row.status not in ('active', 'approved_new')$repl$);

select pg_temp.patch(fn,
$find$and public.coverage_matches(drivers.profile_id, pickup_area);$find$,
$repl$and public.coverage_matches(drivers.profile_id, pickup_area)
    and not public.account_restriction_active(drivers.profile_id);$repl$)
from unnest(array['public.drivers_covering_pickup(text)', 'public.drivers_covering_pickup(text, uuid)']::regprocedure[]) fn;

select pg_temp.patch('public.reassign_flagged_job(uuid, uuid)',
$find$or public.account_is_suspended(next_driver) then$find$,
$repl$or public.account_restriction_active(next_driver) then$repl$);

select pg_temp.patch(fn,
$find$or public.account_is_suspended(new_driver)$find$,
$repl$or public.account_restriction_active(new_driver)$repl$)
from unnest(array[
  'public.replace_assigned_driver(uuid, uuid, integer, text, text, boolean, text)',
  'public.begin_higher_price_replacement(uuid, uuid, integer, text, text, boolean, text)']::regprocedure[]) fn;

-- unavailable_at marks an offer closed by a suspension, a disciplinary removal,
-- or Stop Driving. Only owner functions may change that. Runs as the caller so
-- current_user shows a direct API write.
create function public.guard_closed_offer_direct_update()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon')
    and (new.unavailable_at is distinct from old.unavailable_at
      or (old.unavailable_at is not null and new.status = 'active')) then
    raise exception 'that offer is no longer available' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_closed_offer_direct_update() from public, anon, authenticated, service_role;
create trigger a_job_offers_guard_closed before update on public.job_offers
  for each row execute function public.guard_closed_offer_direct_update();

drop function pg_temp.patch(regprocedure, text, text);
