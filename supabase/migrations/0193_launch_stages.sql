-- Launch stages for new markets.
--
-- Unlocking a market (set_market_activation_lock) authorizes recruitment only.
-- Each later stage needs its own authorization from the database owner:
--   select public.set_market_stage_authorization('dallas-fort-worth', 'driver_approval', true, '<who approved and why>');
-- Stages: driver_approval, customer_requests, paid_bookings.
--
-- * No API role, including service_role, can grant or revoke a stage. Admins
--   cannot bypass it. Every change needs a reason and is written to audit_log.
-- * A stage can be authorized only while the market is unlocked. Authorizing a
--   stage opens nothing by itself: an admin still turns the switch on, and paid
--   bookings still need current legal and insurance clearance.
-- * The three stages are independent, like the activation switches.
-- * Revoking customer_requests or paid_bookings turns that switch off.
-- * Revoking driver_approval keeps memberships and applications, stops new
--   approvals, new work, and job alerts in that market, and takes drivers who
--   have no other authorized market Offline. Bookings already assigned continue.
-- * Locking a market again revokes all three authorizations. Unlocking it later
--   authorizes recruitment only, so each stage must be authorized again.
-- * Georgia (legacy_operating) is fully authorized and unaffected.
--
-- Until driver_approval is authorized, applications in that market and requests
-- from other drivers to join it stay pending.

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

-- ---------------------------------------------------------------- columns

-- This migration neither grants nor removes a stage that is already in use.
do $$
begin
  lock table public.markets in share row exclusive mode;
  if exists (
    select 1 from public.markets m
    where not m.legacy_operating
      and (m.requests_open or m.paid_bookings_open
        or exists (select 1 from public.driver_markets dm where dm.market_id = m.id and dm.status = 'approved'))
  ) then
    raise exception 'a new market already has open requests, paid bookings, or approved drivers';
  end if;
end;
$$;

alter table public.markets
  -- Short name shown to visitors. Null uses name.
  add column public_name text,
  add column driver_approval_authorized boolean not null default false,
  add column requests_authorized boolean not null default false,
  add column paid_bookings_authorized boolean not null default false;

update public.markets
set driver_approval_authorized = true, requests_authorized = true, paid_bookings_authorized = true
where legacy_operating;
update public.markets set public_name = 'Dallas' where slug = 'dallas-fort-worth';

alter table public.markets
  add constraint markets_public_name check (public_name is null or length(btrim(public_name)) between 2 and 60),
  add constraint markets_legacy_stages check (
    not legacy_operating or (driver_approval_authorized and requests_authorized and paid_bookings_authorized)
  ),
  add constraint markets_stages_locked check (
    not activation_locked or not (driver_approval_authorized or requests_authorized or paid_bookings_authorized)
  ),
  add constraint markets_requests_stage check (not requests_open or requests_authorized),
  add constraint markets_paid_bookings_stage check (not paid_bookings_open or paid_bookings_authorized);

comment on column public.markets.public_name is 'Name shown to visitors. Null uses name.';
comment on column public.markets.driver_approval_authorized is
  'Owner authorization to approve drivers in this market. Changed only by set_market_stage_authorization. Cleared when the market is locked.';
comment on column public.markets.requests_authorized is
  'Owner authorization to open customer requests. Changed only by set_market_stage_authorization. Cleared when the market is locked.';
comment on column public.markets.paid_bookings_authorized is
  'Owner authorization to open paid bookings. Clearance is still required. Changed only by set_market_stage_authorization. Cleared when the market is locked.';

-- ---------------------------------------------------------------- helpers

create function public.market_allows_driver_approval(target_market uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select m.legacy_operating or m.driver_approval_authorized from public.markets m where m.id = target_market
  ), false);
$$;

-- True when this driver's home market has no driver-approval authorization and
-- the driver has no approved membership in a market that does.
create function public.driver_held_by_launch_stage(driver uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.driver_markets dm
    where dm.driver_id = driver and dm.is_home and dm.status <> 'follows_account'
      and not public.market_allows_driver_approval(dm.market_id)
  ) and not exists (
    select 1 from public.driver_markets dm
    where dm.driver_id = driver and not dm.is_home and dm.status in ('approved', 'follows_account')
      and public.market_allows_driver_approval(dm.market_id)
  );
$$;

-- The public name of the market a driver is waiting on, or null once the driver
-- has somewhere to work. Used for wording only. A new market counts as waiting
-- while customer requests are closed or driver approval is not authorized, which
-- also covers a market that was locked again. Georgia is never waiting.
-- Keep in step with prelaunchMarketFor in lib/driver/prelaunch.ts.
create function public.driver_prelaunch_market(driver uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(nullif(btrim(m.public_name), ''), m.name)
  from public.driver_markets dm
  join public.markets m on m.id = dm.market_id
  where dm.driver_id = driver and dm.is_home
    and not m.legacy_operating
    and not (m.requests_open and m.driver_approval_authorized)
    and not exists (
      select 1 from public.driver_markets other
      join public.markets om on om.id = other.market_id
      where other.driver_id = driver and not other.is_home
        and other.status in ('approved', 'follows_account')
        and (om.legacy_operating or (om.requests_open and om.driver_approval_authorized))
    )
  limit 1;
$$;

-- ---------------------------------------------------------------- market guard

-- Runs after markets_guard, so the clearance message still comes first.
create function public.guard_market_launch_stage()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  granting boolean;
begin
  if new.legacy_operating then
    return new;
  end if;

  granting := case when tg_op = 'INSERT'
    then new.driver_approval_authorized or new.requests_authorized or new.paid_bookings_authorized
    else (new.driver_approval_authorized and not old.driver_approval_authorized)
      or (new.requests_authorized and not old.requests_authorized)
      or (new.paid_bookings_authorized and not old.paid_bookings_authorized)
  end;
  if granting and coalesce(current_setting('pickuply.launch_stage', true), '') <> new.id::text then
    raise exception 'use set_market_stage_authorization to authorize a launch stage';
  end if;

  -- Locking revokes every stage.
  if new.activation_locked and tg_op = 'UPDATE' and not old.activation_locked then
    new.driver_approval_authorized := false;
    new.requests_authorized := false;
    new.paid_bookings_authorized := false;
  end if;

  if not new.activation_locked then
    if new.requests_open and not new.requests_authorized then
      raise exception 'customer requests in this market need the owner''s authorization first';
    end if;
    if new.paid_bookings_open and not new.paid_bookings_authorized then
      raise exception 'paid bookings in this market need the owner''s authorization first';
    end if;
  end if;
  return new;
end;
$$;

create trigger markets_launch_stage before insert or update on public.markets
  for each row execute function public.guard_market_launch_stage();

-- Losing driver approval takes held drivers Offline and stops their queued job texts.
create function public.hold_drivers_after_stage_revoked()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform set_config('pickuply.driver_online', 'yes', true);
  update public.drivers d set is_online = false
  where d.is_online
    and exists (select 1 from public.driver_markets dm where dm.driver_id = d.profile_id and dm.market_id = new.id)
    and public.driver_held_by_launch_stage(d.profile_id);
  perform set_config('pickuply.driver_online', '', true);
  update public.transactional_sms t
  set status = 'skipped', skip_reason = 'market_prelaunch', retryable = false, updated_at = now()
  where t.kind in ('new_job', 'admin_followup')
    and t.status = 'queued' and t.provider_sid is null and t.send_started_at is null
    and exists (select 1 from public.jobs j where j.id = t.job_id and j.market_id = new.id);
  return null;
end;
$$;

create trigger markets_launch_stage_revoked after update on public.markets
  for each row when (old.driver_approval_authorized and not new.driver_approval_authorized)
  execute function public.hold_drivers_after_stage_revoked();

-- ---------------------------------------------------------------- owner authorization

-- Run by the database owner after the business owner approves one launch stage.
create function public.set_market_stage_authorization(market_slug text, stage text, authorized boolean, reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  before_row public.markets%rowtype;
  was boolean;
begin
  if authorized is null or length(btrim(coalesce(reason, ''))) < 10 then
    raise exception 'record who approved this change and why';
  end if;
  if coalesce(stage, '') not in ('driver_approval', 'customer_requests', 'paid_bookings') then
    raise exception 'choose driver_approval, customer_requests, or paid_bookings';
  end if;
  select * into before_row from public.markets where slug = market_slug for update;
  if not found then
    raise exception 'market not found';
  end if;
  if before_row.legacy_operating then
    raise exception 'Georgia is always fully authorized';
  end if;
  if authorized and before_row.activation_locked then
    raise exception 'unlock the market before authorizing a launch stage';
  end if;

  was := case stage
    when 'driver_approval' then before_row.driver_approval_authorized
    when 'customer_requests' then before_row.requests_authorized
    else before_row.paid_bookings_authorized
  end;

  perform set_config('pickuply.launch_stage', before_row.id::text, true);
  update public.markets set
    driver_approval_authorized = case when stage = 'driver_approval' then authorized else driver_approval_authorized end,
    requests_authorized = case when stage = 'customer_requests' then authorized else requests_authorized end,
    paid_bookings_authorized = case when stage = 'paid_bookings' then authorized else paid_bookings_authorized end,
    requests_open = requests_open and (authorized or stage <> 'customer_requests'),
    paid_bookings_open = paid_bookings_open and (authorized or stage <> 'paid_bookings')
  where id = before_row.id;
  perform set_config('pickuply.launch_stage', '', true);

  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (null, 'set_market_stage_authorization', 'market', before_row.id, jsonb_build_object(
    'stage', stage, 'before', was, 'authorized', authorized,
    'reason', btrim(reason), 'database_user', session_user
  ));
end;
$$;

-- Record which stages a relock revoked.
select pg_temp.patch('public.set_market_activation_lock(text, boolean, text)',
  $f$  target uuid;$f$,
  $r$  target uuid;
  revoked jsonb := '[]'::jsonb;$r$);
select pg_temp.patch('public.set_market_activation_lock(text, boolean, text)',
  $f$  update public.markets set$f$,
  $r$  if locked then
    select to_jsonb(array_remove(array[
      case when m.driver_approval_authorized then 'driver_approval' end,
      case when m.requests_authorized then 'customer_requests' end,
      case when m.paid_bookings_authorized then 'paid_bookings' end
    ], null)) into revoked from public.markets m where m.id = target;
  end if;
  update public.markets set$r$);
select pg_temp.patch('public.set_market_activation_lock(text, boolean, text)',
  $f$'database_user', session_user));$f$,
  $r$'database_user', session_user, 'revoked_stages', revoked));$r$);

-- ---------------------------------------------------------------- driver approval

-- review_driver calls this for a driver whose home is a new market, before it
-- looks at approve_anyway, so both approval paths stop here.
select pg_temp.patch('public.review_driver_market(uuid, uuid, text, text)',
  $f$  if decision = 'approved' then
    if not in_account_review and ($f$,
  $r$  if decision = 'approved' then
    if not public.market_allows_driver_approval(target_market) then
      raise exception 'driver approval in this market needs the owner''s authorization first';
    end if;
    if not in_account_review and ($r$);

create function public.guard_membership_launch_stage()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved'
    and (tg_op = 'INSERT' or old.status <> 'approved'
      or new.market_id <> old.market_id or new.driver_id <> old.driver_id)
    and not public.market_allows_driver_approval(new.market_id) then
    raise exception 'driver approval in this market needs the owner''s authorization first';
  end if;
  return new;
end;
$$;

create trigger driver_markets_launch_stage before insert or update on public.driver_markets
  for each row execute function public.guard_membership_launch_stage();

-- Named to run after drivers_market_home, which sets home_market_id.
create function public.guard_driver_launch_stage()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status in ('active', 'approved_new')
    and (tg_op = 'INSERT' or old.status not in ('active', 'approved_new')) then
    if tg_op = 'INSERT' then
      if new.home_market_id is not null and not public.market_allows_driver_approval(new.home_market_id) then
        raise exception 'driver approval in this market needs the owner''s authorization first';
      end if;
    elsif not public.market_allows_driver_approval(public.driver_home_market(new.profile_id)) then
      raise exception 'driver approval in this market needs the owner''s authorization first';
    end if;
  end if;
  if new.is_online and (tg_op = 'INSERT' or not coalesce(old.is_online, false)) then
    if (tg_op = 'INSERT' and new.home_market_id is not null
        and not public.market_allows_driver_approval(new.home_market_id))
      or (tg_op = 'UPDATE' and public.driver_held_by_launch_stage(new.profile_id)) then
      raise exception 'Pickuply has not launched in your area yet. You cannot go Online or take jobs there.';
    end if;
  end if;
  return new;
end;
$$;

create trigger drivers_market_launch_stage before insert or update on public.drivers
  for each row execute function public.guard_driver_launch_stage();

select pg_temp.patch('public.set_driver_online(boolean)',
  $f$  if go_online then
$f$,
  $r$  if go_online then
    if public.driver_held_by_launch_stage(uid) then
      raise exception 'Pickuply has not launched in your area yet. You cannot go Online or take jobs there.';
    end if;
$r$);

select pg_temp.patch('public.assert_driver_can_take_job(uuid, text)',
  $f$  if public.account_is_suspended(uid) then$f$,
  $r$  if public.driver_held_by_launch_stage(uid) then
    raise exception 'Pickuply has not launched in your area yet. You cannot go Online or take jobs there.';
  end if;
  if public.account_is_suspended(uid) then$r$);

-- Every offer, assignment, dispatch, and job alert path already asks these two.
select pg_temp.patch('public.driver_can_work_market(uuid, uuid)',
  $f$or (dm.status = 'approved' and public.driver_market_credentials_ok(driver, dm.market_id))$f$,
  $r$or (dm.status = 'approved' and public.market_allows_driver_approval(dm.market_id)
          and public.driver_market_credentials_ok(driver, dm.market_id))$r$);
select pg_temp.patch('public.driver_can_browse_market(uuid, uuid)',
  $f$and (dm.status in ('follows_account', 'approved') or (dm.status = 'pending' and dm.is_home))$f$,
  $r$and (dm.status = 'follows_account'
        or ((dm.status = 'approved' or (dm.status = 'pending' and dm.is_home))
          and public.market_allows_driver_approval(dm.market_id)))$r$);

-- ---------------------------------------------------------------- notifications

select pg_temp.patch('public.review_driver(uuid, text, text, boolean)',
  $f$      'You''re ready to drive',
      'You''re ready to drive! Switch Online whenever you''re ready to start accepting jobs.',$f$,
  $r$      case when public.driver_prelaunch_market(target_driver) is null then 'You''re ready to drive'
        else 'You''re approved for ' || public.driver_prelaunch_market(target_driver) end,
      case when public.driver_prelaunch_market(target_driver) is null
        then 'You''re ready to drive! Switch Online whenever you''re ready to start accepting jobs.'
        else 'You''re approved to join the Pickuply driver network in ' || public.driver_prelaunch_market(target_driver)
          || '. We have not launched there yet. Work and earnings are not guaranteed.' end,$r$);

select pg_temp.patch('public.remind_payout_setup(uuid)',
  $f$    'Add your payout details so Pickuply can pay you after a completed job. Earnings stay held until this is done.',$f$,
  $r$    case when public.driver_prelaunch_market(target) is null
      then 'Add your payout details so Pickuply can pay you after a completed job. Earnings stay held until this is done.'
      else 'You can add your payout details before Pickuply launches in ' || public.driver_prelaunch_market(target)
        || '. Work and earnings are not guaranteed.' end,$r$);

-- No job-availability alerts for drivers waiting on a launch.
select pg_temp.patch('public.notify_drivers_of_open_job(public.jobs)',
  $f$      and public.driver_can_work_market(d.profile_id, job_row.market_id)$f$,
  $r$      and public.driver_can_work_market(d.profile_id, job_row.market_id)
      and public.driver_prelaunch_market(d.profile_id) is null$r$);
select pg_temp.patch('public.transactional_job_drivers(uuid)',
  $f$    and public.driver_can_work_market(d.profile_id, j.market_id)$f$,
  $r$    and public.driver_can_work_market(d.profile_id, j.market_id)
    and public.driver_prelaunch_market(d.profile_id) is null$r$);

-- Group announcements to drivers have no market filter, so drivers waiting on a
-- launch are left out. An admin can still choose them by name.
select pg_temp.patch('public.announcement_recipients(jsonb, text)',
  $f$    and people.role is distinct from 'admin'$f$,
  $r$    and people.role is distinct from 'admin'
    and (
      input.kind not in ('drivers', 'online_drivers', 'city_drivers', 'needs_documents')
      or people.driver_status is null
      or public.driver_prelaunch_market(people.id) is null
    )$r$);

revoke all on function
  public.market_allows_driver_approval(uuid), public.driver_held_by_launch_stage(uuid),
  public.driver_prelaunch_market(uuid), public.guard_market_launch_stage(),
  public.hold_drivers_after_stage_revoked(),
  public.set_market_stage_authorization(text, text, boolean, text),
  public.guard_membership_launch_stage(), public.guard_driver_launch_stage()
from public, anon, authenticated, service_role;
-- The notification sender checks this again just before delivery.
grant execute on function public.driver_prelaunch_market(uuid) to service_role;

drop function pg_temp.patch(regprocedure, text, text);
