-- Read-only check that Dallas is open for recruitment only.
-- Raises an error on any mismatch. Safe to run at any time during recruitment.

do $$
declare
  ga public.markets%rowtype;
  tx public.markets%rowtype;
  api_role text;
begin
  if to_regprocedure('public.set_market_stage_authorization(text, text, boolean, text)') is null then
    raise exception 'migration 0193 (launch stages) is not applied';
  end if;
  select * into ga from public.markets where slug = 'georgia' and legacy_operating;
  select * into tx from public.markets where slug = 'dallas-fort-worth' and not legacy_operating;
  if ga.id is null or tx.id is null then raise exception 'markets are missing'; end if;

  if ga.activation_locked or not (ga.recruitment_open and ga.requests_open and ga.paid_bookings_open) then
    raise exception 'Georgia activation flags are not all on';
  end if;
  if not public.market_accepts_paid_bookings(ga.id) or not public.market_allows_driver_approval(ga.id) then
    raise exception 'Georgia cannot take bookings or approve drivers';
  end if;
  if (select count(*) from public.market_zips where market_id = ga.id) <> 952 then
    raise exception 'Georgia does not have 952 ZIP codes';
  end if;

  if tx.activation_locked then raise exception 'Dallas is still locked'; end if;
  if not tx.recruitment_open then raise exception 'Dallas recruitment is closed'; end if;
  if tx.requests_open or tx.paid_bookings_open then
    raise exception 'Dallas requests or paid bookings are open';
  end if;
  if tx.driver_approval_authorized or tx.requests_authorized or tx.paid_bookings_authorized then
    raise exception 'a later Dallas launch stage is authorized';
  end if;
  if public.market_accepts_paid_bookings(tx.id) or public.market_allows_driver_approval(tx.id) then
    raise exception 'Dallas can take bookings or approve drivers';
  end if;
  if (select count(*) from public.market_zips where market_id = tx.id) <> 90 then
    raise exception 'Dallas does not have 90 ZIP codes';
  end if;
  if tx.campaign_tag is distinct from 'dfw' or tx.public_name is distinct from 'Dallas' then
    raise exception 'the Dallas campaign tag or public name changed';
  end if;
  if exists (select 1 from public.markets where not legacy_operating and id <> tx.id and not activation_locked) then
    raise exception 'another new market is unlocked';
  end if;

  if exists (select 1 from public.jobs where market_id = tx.id) then
    raise exception 'a Dallas job exists';
  end if;
  if exists (select 1 from public.driver_markets where market_id = tx.id and status in ('approved', 'follows_account')) then
    raise exception 'an approved Dallas membership exists';
  end if;
  if exists (
    select 1 from public.driver_markets dm join public.drivers d on d.profile_id = dm.driver_id
    where dm.market_id = tx.id and dm.is_home and (d.status in ('active', 'approved_new') or d.is_online)
  ) then
    raise exception 'a Dallas applicant is approved or Online';
  end if;
  if exists (
    select 1 from public.driver_markets dm
    where dm.market_id = tx.id
      and (public.driver_can_work_market(dm.driver_id, tx.id) or public.driver_can_browse_market(dm.driver_id, tx.id))
  ) then
    raise exception 'a driver can reach Dallas jobs';
  end if;

  if (select count(*) from pg_trigger where not tgisinternal and tgenabled = 'O' and tgname in (
      'markets_guard', 'markets_launch_stage', 'markets_launch_stage_revoked',
      'driver_markets_launch_stage', 'drivers_market_launch_stage',
      'drivers_market_home', 'drivers_market_membership', 'jobs_b_market')) <> 8 then
    raise exception 'a market safeguard trigger is missing or disabled';
  end if;
  foreach api_role in array array['anon', 'authenticated', 'service_role'] loop
    if has_function_privilege(api_role, 'public.set_market_stage_authorization(text, text, boolean, text)', 'execute')
      or has_function_privilege(api_role, 'public.set_market_activation_lock(text, boolean, text)', 'execute')
      or has_table_privilege(api_role, 'public.markets', 'update')
      or has_table_privilege(api_role, 'public.driver_markets', 'update') then
      raise exception '% can change launch stages or memberships', api_role;
    end if;
  end loop;
  if not exists (select 1 from public.audit_log where action = 'open_market_recruitment' and target_id = tx.id) then
    raise exception 'opening Dallas recruitment was not audited';
  end if;
end;
$$;

select m.slug, m.recruitment_open, m.requests_open, m.paid_bookings_open, m.activation_locked,
  m.driver_approval_authorized, m.requests_authorized, m.paid_bookings_authorized,
  (select count(*) from public.driver_markets dm where dm.market_id = m.id and dm.status = 'pending') as pending_applications
from public.markets m order by m.legacy_operating desc;
