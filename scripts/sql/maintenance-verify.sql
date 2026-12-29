-- Read-only check to run right after migrations 0190-0195 and before the app deploys.
-- Stops with an error if any expectation fails.

begin transaction read only;

do $$
declare
  ga public.markets%rowtype;
  fn text;
  role_name text;
begin
  -- Markets: Georgia open, every other market closed and locked.
  select * into ga from public.markets where slug = 'georgia';
  if ga.id is null then raise exception 'Georgia is missing'; end if;
  if not (ga.recruitment_open and ga.requests_open and ga.paid_bookings_open) or ga.activation_locked
    or not public.market_accepts_paid_bookings(ga.id) then
    raise exception 'Georgia is not fully open';
  end if;
  if not (ga.driver_approval_authorized and ga.requests_authorized and ga.paid_bookings_authorized) then
    raise exception 'Georgia launch stages are not authorized';
  end if;
  if exists (select 1 from public.markets where not legacy_operating
    and (not activation_locked or recruitment_open or requests_open or paid_bookings_open
      or driver_approval_authorized or requests_authorized or paid_bookings_authorized)) then
    raise exception 'a new market is unlocked, open, or authorized';
  end if;
  if (select count(*) from public.market_zips where market_id = ga.id) <> 952 then
    raise exception 'Georgia ZIP codes changed';
  end if;
  if exists (select 1 from public.drivers d
    where public.driver_held_by_launch_stage(d.profile_id) or public.driver_prelaunch_market(d.profile_id) is not null) then
    raise exception 'an existing driver is held by a launch stage';
  end if;

  -- Privacy.
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'job_private'
    and cmd in ('SELECT', 'ALL') and qual ~ 'assigned_driver') then
    raise exception 'drivers can still read job_private';
  end if;
  if pg_get_function_result('public.driver_job_details(uuid)'::regprocedure) ~ 'phone|email' then
    raise exception 'driver details include contact fields';
  end if;
  if has_table_privilege('anon', 'public.job_private', 'select')
    or has_function_privilege('anon', 'public.driver_job_details(uuid)', 'execute')
    or has_function_privilege('anon', 'public.backfill_profile_names()', 'execute') then
    raise exception 'a signed-out visitor has unexpected access';
  end if;

  -- Owner-only operations.
  foreach fn in array array['public.configure_phone_hmac(text)', 'public.phone_hmac_secret_previous()',
    'public.set_market_stage_authorization(text,text,boolean,text)', 'public.set_market_activation_lock(text,boolean,text)',
    'public.publish_driver_terms(text,text,text,boolean)'] loop
    foreach role_name in array array['anon', 'authenticated', 'service_role'] loop
      if has_function_privilege(role_name, fn, 'execute') then
        raise exception '% can run %', role_name, fn;
      end if;
    end loop;
  end loop;

  -- Every new table has row security.
  if exists (select 1 from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity
    and relname in ('driver_disciplinary_removals', 'phone_hmac_keys', 'driver_terms_versions',
      'driver_terms_acceptances', 'driver_market_coverage')) then
    raise exception 'a new table has row security off';
  end if;

  -- Terms: v2 stays current and history matches.
  if (select version from public.driver_terms_versions where status = 'published') is distinct from 'driver-terms-v2'
    or (select status from public.driver_terms_versions where version = 'driver-terms-v3') is distinct from 'draft' then
    raise exception 'the Driver Terms version changed unexpectedly';
  end if;
  if exists (select 1 from public.drivers d where d.terms_version is not null and not exists (
    select 1 from public.driver_terms_acceptances a where a.driver_id = d.profile_id and a.version = d.terms_version
      and (a.source <> 'backfill' or a.accepted_at is not distinct from d.terms_accepted_at))) then
    raise exception 'Driver Terms history is incomplete';
  end if;

  -- Coverage and SMS.
  if to_regclass('public.driver_market_coverage') is null
    or to_regprocedure('public.sms_driver_matches(uuid,uuid[],text)') is null then
    raise exception 'the maintenance migrations are incomplete';
  end if;
  if exists (select 1 from pg_trigger where tgenabled <> 'O' and not tgisinternal
    and tgrelid in ('public.jobs'::regclass, 'public.drivers'::regclass, 'public.profiles'::regclass, 'public.markets'::regclass)) then
    raise exception 'a trigger is disabled';
  end if;
end;
$$;

select m.slug, m.recruitment_open, m.requests_open, m.paid_bookings_open, m.activation_locked,
  m.driver_approval_authorized, m.requests_authorized, m.paid_bookings_authorized
from public.markets m order by m.legacy_operating desc;

select (select version from public.driver_terms_versions where status = 'published') as current_terms,
  (select count(*) from public.driver_terms_acceptances) as acceptances,
  (select count(*) from public.driver_disciplinary_removals) as disciplinary_removals,
  public.phone_protection_state() as phone_protection;

rollback;
