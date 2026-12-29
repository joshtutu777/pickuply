-- Undoes 0193_launch_stages. Run inside a transaction, newest rollback first.
-- Roll the app back first. After this, an unlocked market can again have drivers
-- approved and requests opened by an admin, so this refuses while a new market
-- is unlocked. Lock it first with scripts/sql/dallas-recruitment-rollback.sql.
-- Applications and audit_log rows are kept. Notifications already sent keep their text.
-- Changed functions are restored by reversing only the 0193 edits, so edits from
-- earlier migrations in the same functions survive.

do $$
begin
  if exists (select 1 from public.markets where not legacy_operating and not activation_locked) then
    raise exception 'lock every new market before rolling back 0193';
  end if;
end;
$$;

create function pg_temp.unpatch(fn regprocedure, find text, replacement text)
returns void language plpgsql as $$
declare
  src text := replace(pg_get_functiondef(fn), chr(13), '');
  needle text := replace(find, chr(13), '');
begin
  if position(needle in src) = 0 then
    raise exception 'rollback target not found in %: %', fn, needle;
  end if;
  execute replace(src, needle, replacement);
end;
$$;

select pg_temp.unpatch('public.announcement_recipients(jsonb, text)',
  $r$    and people.role is distinct from 'admin'
    and (
      input.kind not in ('drivers', 'online_drivers', 'city_drivers', 'needs_documents')
      or people.driver_status is null
      or public.driver_prelaunch_market(people.id) is null
    )$r$,
  $f$    and people.role is distinct from 'admin'$f$);
select pg_temp.unpatch('public.transactional_job_drivers(uuid)',
  $r$    and public.driver_can_work_market(d.profile_id, j.market_id)
    and public.driver_prelaunch_market(d.profile_id) is null$r$,
  $f$    and public.driver_can_work_market(d.profile_id, j.market_id)$f$);
select pg_temp.unpatch('public.notify_drivers_of_open_job(public.jobs)',
  $r$      and public.driver_can_work_market(d.profile_id, job_row.market_id)
      and public.driver_prelaunch_market(d.profile_id) is null$r$,
  $f$      and public.driver_can_work_market(d.profile_id, job_row.market_id)$f$);
select pg_temp.unpatch('public.remind_payout_setup(uuid)',
  $r$    case when public.driver_prelaunch_market(target) is null
      then 'Add your payout details so Pickuply can pay you after a completed job. Earnings stay held until this is done.'
      else 'You can add your payout details before Pickuply launches in ' || public.driver_prelaunch_market(target)
        || '. Work and earnings are not guaranteed.' end,$r$,
  $f$    'Add your payout details so Pickuply can pay you after a completed job. Earnings stay held until this is done.',$f$);
select pg_temp.unpatch('public.review_driver(uuid, text, text, boolean)',
  $r$      case when public.driver_prelaunch_market(target_driver) is null then 'You''re ready to drive'
        else 'You''re approved for ' || public.driver_prelaunch_market(target_driver) end,
      case when public.driver_prelaunch_market(target_driver) is null
        then 'You''re ready to drive! Switch Online whenever you''re ready to start accepting jobs.'
        else 'You''re approved to join the Pickuply driver network in ' || public.driver_prelaunch_market(target_driver)
          || '. We have not launched there yet. Work and earnings are not guaranteed.' end,$r$,
  $f$      'You''re ready to drive',
      'You''re ready to drive! Switch Online whenever you''re ready to start accepting jobs.',$f$);
select pg_temp.unpatch('public.driver_can_browse_market(uuid, uuid)',
  $r$and (dm.status = 'follows_account'
        or ((dm.status = 'approved' or (dm.status = 'pending' and dm.is_home))
          and public.market_allows_driver_approval(dm.market_id)))$r$,
  $f$and (dm.status in ('follows_account', 'approved') or (dm.status = 'pending' and dm.is_home))$f$);
select pg_temp.unpatch('public.driver_can_work_market(uuid, uuid)',
  $r$or (dm.status = 'approved' and public.market_allows_driver_approval(dm.market_id)
          and public.driver_market_credentials_ok(driver, dm.market_id))$r$,
  $f$or (dm.status = 'approved' and public.driver_market_credentials_ok(driver, dm.market_id))$f$);
select pg_temp.unpatch('public.assert_driver_can_take_job(uuid, text)',
  $r$  if public.driver_held_by_launch_stage(uid) then
    raise exception 'Pickuply has not launched in your area yet. You cannot go Online or take jobs there.';
  end if;
  if public.account_is_suspended(uid) then$r$,
  $f$  if public.account_is_suspended(uid) then$f$);
select pg_temp.unpatch('public.set_driver_online(boolean)',
  $r$  if go_online then
    if public.driver_held_by_launch_stage(uid) then
      raise exception 'Pickuply has not launched in your area yet. You cannot go Online or take jobs there.';
    end if;
$r$,
  $f$  if go_online then
$f$);
select pg_temp.unpatch('public.review_driver_market(uuid, uuid, text, text)',
  $r$  if decision = 'approved' then
    if not public.market_allows_driver_approval(target_market) then
      raise exception 'driver approval in this market needs the owner''s authorization first';
    end if;
    if not in_account_review and ($r$,
  $f$  if decision = 'approved' then
    if not in_account_review and ($f$);
select pg_temp.unpatch('public.set_market_activation_lock(text, boolean, text)',
  $r$'database_user', session_user, 'revoked_stages', revoked));$r$,
  $f$'database_user', session_user));$f$);
select pg_temp.unpatch('public.set_market_activation_lock(text, boolean, text)',
  $r$  if locked then
    select to_jsonb(array_remove(array[
      case when m.driver_approval_authorized then 'driver_approval' end,
      case when m.requests_authorized then 'customer_requests' end,
      case when m.paid_bookings_authorized then 'paid_bookings' end
    ], null)) into revoked from public.markets m where m.id = target;
  end if;
  update public.markets set$r$,
  $f$  update public.markets set$f$);
select pg_temp.unpatch('public.set_market_activation_lock(text, boolean, text)',
  $r$  target uuid;
  revoked jsonb := '[]'::jsonb;$r$,
  $f$  target uuid;$f$);

drop function pg_temp.unpatch(regprocedure, text, text);

drop trigger drivers_market_launch_stage on public.drivers;
drop trigger driver_markets_launch_stage on public.driver_markets;
drop trigger markets_launch_stage_revoked on public.markets;
drop trigger markets_launch_stage on public.markets;

drop function public.set_market_stage_authorization(text, text, boolean, text);
drop function public.guard_driver_launch_stage();
drop function public.guard_membership_launch_stage();
drop function public.hold_drivers_after_stage_revoked();
drop function public.guard_market_launch_stage();
drop function public.driver_prelaunch_market(uuid);
drop function public.driver_held_by_launch_stage(uuid);
drop function public.market_allows_driver_approval(uuid);

alter table public.markets
  drop constraint markets_public_name,
  drop constraint markets_legacy_stages,
  drop constraint markets_stages_locked,
  drop constraint markets_requests_stage,
  drop constraint markets_paid_bookings_stage,
  drop column public_name,
  drop column driver_approval_authorized,
  drop column requests_authorized,
  drop column paid_bookings_authorized;
