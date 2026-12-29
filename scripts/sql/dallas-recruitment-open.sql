-- Opens Dallas driver recruitment only. Run as the database owner, and only
-- after the business owner approves it.
--
-- 1. Replace the placeholder below with this confirmation, followed by who
--    approved and why (10+ characters). Write it on one line, without apostrophes:
--
--    I confirm the revised terms and recruitment-stage legal requirements were reviewed. <who approved and why>
--
--    The script refuses to run without that exact confirmation.
-- 2. Run the whole file. It is one statement, so any error changes nothing.
-- 3. Run scripts/sql/dallas-recruitment-verify.sql.
--
-- Driver approval, customer requests, and paid bookings stay unauthorized.
-- Applications wait until driver approval is authorized separately.

do $$
declare
  reason text := '<REPLACE WITH WHO APPROVED AND WHY>';
  confirmation constant text := 'I confirm the revised terms and recruitment-stage legal requirements were reviewed.';
  ga public.markets%rowtype;
  tx public.markets%rowtype;
begin
  if reason ilike '%REPLACE WITH%' or length(btrim(coalesce(reason, ''))) < 10 then
    raise exception 'replace the placeholder with who approved opening Dallas recruitment and why';
  end if;
  reason := btrim(reason);
  if left(reason, length(confirmation)) <> confirmation then
    raise exception 'start the approval with this confirmation: %', confirmation;
  end if;
  reason := btrim(substr(reason, length(confirmation) + 1));
  if length(reason) < 10 or reason ilike '%<who approved%' then
    raise exception 'after the confirmation, add who approved opening Dallas recruitment and why';
  end if;
  if to_regprocedure('public.set_market_stage_authorization(text, text, boolean, text)') is null then
    raise exception 'migration 0193 (launch stages) is not applied';
  end if;
  if (select count(*) from pg_trigger where not tgisinternal and tgenabled = 'O' and tgname in (
      'markets_guard', 'markets_launch_stage', 'markets_launch_stage_revoked',
      'driver_markets_launch_stage', 'drivers_market_launch_stage',
      'drivers_market_home', 'drivers_market_membership', 'jobs_b_market')) <> 8 then
    raise exception 'a market safeguard trigger is missing or disabled';
  end if;

  select * into ga from public.markets where slug = 'georgia' and legacy_operating;
  select * into tx from public.markets where slug = 'dallas-fort-worth' and not legacy_operating for update;
  if ga.id is null or tx.id is null then
    raise exception 'markets are missing';
  end if;
  if ga.activation_locked or not (ga.recruitment_open and ga.requests_open and ga.paid_bookings_open) then
    raise exception 'Georgia is not fully open';
  end if;
  if not tx.activation_locked or tx.recruitment_open or tx.requests_open or tx.paid_bookings_open then
    raise exception 'Dallas is not in the locked, closed state';
  end if;
  if tx.driver_approval_authorized or tx.requests_authorized or tx.paid_bookings_authorized then
    raise exception 'a later Dallas launch stage is already authorized';
  end if;
  if (select count(*) from public.market_zips where market_id = tx.id) <> 90 then
    raise exception 'Dallas does not have the approved 90 ZIP codes';
  end if;
  if exists (select 1 from public.driver_markets where market_id = tx.id and status = 'approved')
    or exists (select 1 from public.jobs where market_id = tx.id) then
    raise exception 'Dallas already has approved drivers or jobs';
  end if;
  if (select count(*) from public.market_document_requirements
      where market_id = tx.id and required and requirement in ('license', 'insurance', 'vehicle')) <> 3 then
    raise exception 'Dallas credential requirements are incomplete';
  end if;

  perform public.set_market_activation_lock('dallas-fort-worth', false, reason);
  update public.markets set recruitment_open = true where id = tx.id;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (null, 'open_market_recruitment', 'market', tx.id, jsonb_build_object(
    'slug', tx.slug, 'reason', btrim(reason), 'database_user', session_user,
    'legal_review_confirmed', true, 'legal_review_confirmation', confirmation,
    'recruitment_open', true, 'requests_open', false, 'paid_bookings_open', false));
end;
$$;
