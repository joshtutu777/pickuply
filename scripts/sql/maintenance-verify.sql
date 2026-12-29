-- Read-only check to run right after migrations 0190-0199 and before the app deploys.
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

  if exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('jobs', 'job_tips')
    and cmd in ('SELECT', 'ALL') and qual ~ 'assigned_driver|driver_id') then
    raise exception 'drivers can still read jobs or job_tips';
  end if;
  if pg_get_function_result('public.driver_jobs(uuid)'::regprocedure) ~ 'phone|email|note|stripe|order_number|description|customer_id'
    or pg_get_function_result('public.driver_job_tips(uuid)'::regprocedure) ~ 'stripe|checkout|customer' then
    raise exception 'driver job fields include private fields';
  end if;
  if (select count(*) from pg_policies where policyname in ('job_photos_select_parties', 'job_photos_storage_assigned_read')
      and qual ~ 'driver_access_open') <> 2
    or pg_get_functiondef('public.message_participant(uuid)'::regprocedure) !~ 'driver_access_open' then
    raise exception 'photos or job conversations ignore the access period';
  end if;
  if has_function_privilege('anon', 'public.driver_jobs(uuid)', 'execute')
    or has_function_privilege('anon', 'public.driver_job_tips(uuid)', 'execute')
    or has_function_privilege('anon', 'public.driver_job_evidence(uuid)', 'execute')
    or has_function_privilege('anon', 'public.admin_sms_time_zones(text,jsonb)', 'execute') then
    raise exception 'a signed-out visitor can run a new function';
  end if;

  -- Owner-only operations.
  foreach fn in array array['public.account_restriction_active(uuid)', 'public.sms_recipient_time_zones(uuid)',
    'public.record_sms_resubscribe(text)', 'public.apply_sms_opt_out(text,text,timestamptz,text)',
    'public.reconcile_sms_opt_outs(jsonb,boolean)', 'public.backfill_sms_opt_outs()',
    'public.configure_phone_hmac(text)', 'public.phone_hmac_secret_previous()',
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
      'driver_terms_acceptances', 'driver_market_coverage', 'sms_opt_outs')) then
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
    or to_regprocedure('public.sms_driver_matches(uuid,uuid[],text)') is null
    or to_regprocedure('public.sms_next_send_time(text[],timestamptz)') is null
    or not exists (select 1 from pg_trigger where tgrelid = 'public.job_offers'::regclass and tgname = 'a_job_offers_guard_closed') then
    raise exception 'the maintenance migrations are incomplete';
  end if;
  if (select count(*) from pg_trigger where tgname in ('transactional_sms_skip_opted_out', 'sms_consents_keep_opt_out')) <> 2
    or not has_function_privilege('service_role', 'public.sms_send_blocked(text)', 'execute')
    or has_function_privilege('authenticated', 'public.sms_send_blocked(text)', 'execute')
    or has_function_privilege('anon', 'public.admin_sms_opt_outs(uuid[])', 'execute')
    or has_table_privilege('anon', 'public.sms_opt_outs', 'select')
    or has_table_privilege('authenticated', 'public.sms_opt_outs', 'update') then
    raise exception 'SMS opt-out enforcement is incomplete';
  end if;
  if exists (select 1 from public.sms_consents c join auth.users u on u.id = c.profile_id
    where c.opted_out_at is not null and public.sms_e164(u.phone) is not null
      and not exists (select 1 from public.sms_opt_outs o where (o.phone = public.sms_e164(u.phone) or o.profile_id = c.profile_id) and o.restored_at is null)) then
    raise exception 'an existing SMS opt-out was not carried over';
  end if;
  if exists (select 1 from pg_trigger where tgenabled <> 'O' and not tgisinternal
    and tgrelid in ('public.transactional_sms'::regclass, 'public.sms_consents'::regclass, 'public.jobs'::regclass, 'public.drivers'::regclass, 'public.profiles'::regclass, 'public.markets'::regclass)) then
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
  (select count(*) from public.sms_opt_outs where restored_at is null) as sms_opt_outs,
  public.phone_protection_state() as phone_protection;

rollback;
