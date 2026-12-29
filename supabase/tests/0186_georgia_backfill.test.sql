-- Local Supabase only. Everything here is rolled back.

begin;
select no_plan();

create function pg_temp.u(n int) returns uuid language sql immutable as
$$ select ('c1850000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.ga() returns uuid language sql stable security definer as
$$ select id from public.markets where slug = 'georgia' $$;
create function pg_temp.dfw() returns uuid language sql stable security definer as
$$ select id from public.markets where slug = 'dallas-fort-worth' $$;

create function pg_temp.as_user(n int) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.u(n)::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.u(n)::text, 'role', 'authenticated')::text, true);
end;
$$;
create function pg_temp.clear_auth() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('pickuply.driver_review', '', true);
  perform set_config('pickuply.driver_application', '', true);
  perform set_config('pickuply.offer_chosen', '', true);
  perform set_config('pickuply.admin_assign', '', true);
  perform set_config('pickuply.offer_priced', '', true);
  perform set_config('pickuply.system_payment', '', true);
  perform set_config('pickuply.driver_checklist', '', true);
end;
$$;

create function pg_temp.make_user(n int, user_role text default 'customer') returns void language plpgsql as $$
begin
  insert into auth.users (
    instance_id, id, aud, role, email, phone, encrypted_password, email_confirmed_at, phone_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
  ) values (
    '00000000-0000-0000-0000-000000000000', pg_temp.u(n), 'authenticated', 'authenticated',
    'm' || n || '@pickuply.test', '+1555185' || lpad(n::text, 4, '0'), 'test-hash', now(), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
    pg_temp.u(n)::text, '', n || '-email-185', n || '-recovery-185'
  );
  update public.profiles
  set role = user_role::public.profile_role, first_name = 'Test', last_name = 'Person',
      full_name = 'Test Person', phone = '+1555185' || lpad(n::text, 4, '0')
  where id = pg_temp.u(n);
end;
$$;

create function pg_temp.make_driver(n int, zip text, driver_state text default 'active') returns void language plpgsql as $$
begin
  perform pg_temp.make_user(n, case when driver_state in ('active', 'approved_new') then 'driver' else 'customer' end);
  insert into public.drivers (profile_id, status, zone_id, home_zip, service_level, services, is_online,
    license_url, license_expires, insurance_url, insurance_expires)
  values (pg_temp.u(n), driver_state::public.driver_status,
    case when zip like '75%' then null else (select id from public.zones where slug = 'west_metro') end,
    zip, 'full', array['delivery', 'junk']::public.job_service[], driver_state = 'active',
    pg_temp.u(n) || '/license.jpg', current_date + 400, pg_temp.u(n) || '/insurance.jpg', current_date + 300);
  insert into public.vehicles (driver_id, type, approved) values (pg_temp.u(n), 'pickup', true);
  insert into public.driver_feed_filters (profile_id, cities, radius_miles) values (pg_temp.u(n), array['Dallas'], 25);
end;
$$;

create function pg_temp.make_job(n int, customer int, pickup text, dropoff text default null, market uuid default null)
returns void language sql as $$
  insert into public.jobs (id, customer_id, service, status, pickup_area, dropoff_area, market_id, description,
    pieces, size, item_value_cents, stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents)
  values (pg_temp.u(n), pg_temp.u(customer), 'delivery', 'open', pickup, dropoff, market, 'couch',
    1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000);
$$;

create function pg_temp.request(pickup text, dropoff text) returns jsonb language sql as $$
  select jsonb_build_object(
    'service', 'delivery', 'description', 'couch', 'pieces', 1, 'size', 'medium', 'item_value_cents', 0,
    'stairs_pickup', 0, 'stairs_dropoff', 0, 'elevator', false, 'help_loading', false,
    'preferred_date', 'asap', 'time_window', null, 'pricing_method', 'fixed', 'offer_cents', 5000,
    'budget_min_cents', null, 'budget_max_cents', null, 'pickup_area', pickup, 'dropoff_area', dropoff,
    'pickup_address', '10 Secret Street', 'dropoff_address', '20 Hidden Avenue',
    'customer_name', 'Test Person', 'customer_phone', '+14045551212', 'customer_email', 'buyer@example.com');
$$;

create function pg_temp.application(n int, zip text) returns jsonb language sql as $$
  select jsonb_build_object('first_name', 'Test', 'last_name', 'Driver', 'contact_ok', 'true', 'terms_ok', 'true',
    'email', 'applicant' || n || '@example.com', 'home_city', 'Hometown', 'home_zip', zip,
    'service_level', 'full', 'vehicle_type', 'pickup', 'photo_path', pg_temp.u(n) || '/profile.jpg',
    'license_path', pg_temp.u(n) || '/license.jpg', 'license_expires', (current_date + 400)::text);
$$;

create function pg_temp.sees(driver int, job int) returns boolean language plpgsql as $$
declare found_it boolean;
begin
  perform pg_temp.as_user(driver);
  found_it := exists (select 1 from public.driver_browse_jobs() f where f.id = pg_temp.u(job));
  perform pg_temp.clear_auth();
  return found_it;
end;
$$;
create function pg_temp.eligible(driver int, job int) returns boolean language plpgsql as $$
declare ok boolean;
begin
  perform pg_temp.as_user(driver);
  ok := public.driver_is_eligible_for_job(pg_temp.u(job));
  perform pg_temp.clear_auth();
  return ok;
end;
$$;
create function pg_temp.member(driver int, market uuid) returns text language sql as
$$ select status from public.driver_markets where driver_id = pg_temp.u(driver) and market_id = market $$;

-- Admin is user 1.
create function pg_temp.clear_market(market uuid) returns void language plpgsql as $$
begin
  perform pg_temp.as_user(1);
  perform public.record_market_clearance(market, 'approved', 'approved', 'TEST-LEGAL-1', 'TEST-POLICY-1', now() + interval '1 year', 'Local test fixture only');
  perform pg_temp.clear_auth();
end;
$$;
create function pg_temp.credentials(driver int, market uuid) returns void language plpgsql as $$
begin
  perform pg_temp.as_user(1);
  perform public.review_driver_market_credential(pg_temp.u(driver), market, 'license', 'approved', current_date + 400, 'checked', null, 'GA');
  perform public.review_driver_market_credential(pg_temp.u(driver), market, 'insurance', 'approved', current_date + 300, 'checked', null, null, true, true);
  perform public.review_driver_market_credential(pg_temp.u(driver), market, 'vehicle', 'approved', null, 'checked');
  perform pg_temp.clear_auth();
end;
$$;

select pg_temp.make_user(1, 'admin');
select pg_temp.make_user(2);

-- Recreate records as they looked before markets existed.
select pg_temp.make_driver(10, '30132');
select pg_temp.make_driver(11, null);
select pg_temp.make_driver(12, '99999');
select pg_temp.make_driver(13, '30106', 'pending_review');
select pg_temp.make_driver(14, '30106');
select pg_temp.make_driver(15, '30106', 'paused');
select pg_temp.make_driver(16, '30106', 'removed');
select pg_temp.make_driver(17, '30106', 'approved_new');
select pg_temp.make_driver(18, '30106');
select pg_temp.make_driver(19, null);
update public.drivers set home_zip = '75201' where profile_id = pg_temp.u(19);
update public.profiles set blocked = true where id = pg_temp.u(18);
update public.drivers set is_online = true where profile_id in (pg_temp.u(13), pg_temp.u(15), pg_temp.u(17));
update public.driver_feed_filters set cities = array['Savannah'], radius_miles = null where profile_id = pg_temp.u(17);
select pg_temp.as_user(1);
select public.suspend_account(pg_temp.u(14), 'indefinite', 'missed pickups', null, 'internal');
select pg_temp.clear_auth();

select pg_temp.make_job(100, 2, 'Dallas, 30132');
select pg_temp.make_job(101, 2, 'Dallas, 30132');
select pg_temp.make_job(102, 2, 'Dallas, 30132');
select pg_temp.make_job(103, 2, 'Dallas, 30132');
select pg_temp.make_job(104, 2, 'Dallas, 30132');
insert into public.job_private (job_id, pickup_address, customer_name, customer_phone, customer_email)
values (pg_temp.u(104), '10 Main St, Austell, GA 30106, USA', 'Test Person', '+14045551212', 'buyer@example.com');
update public.jobs set status = 'completed', assigned_driver_id = pg_temp.u(10), payment_status = 'captured',
  price_cents = 5250, driver_pay_cents = 4250, platform_fee_cents = 750, service_fee_cents = 250,
  captured_cents = 5250, customer_confirmed_at = now(), stripe_payment_intent_id = 'pi_hist102'
where id = pg_temp.u(102);
insert into public.job_payments (job_id, payment_intent_id, charge_id, checkout_attempt)
values (pg_temp.u(102), 'pi_hist102', 'ch_hist102', 1);
insert into public.ledger_entries (job_id, driver_id, amount_cents, status, stripe_transfer_id, transfer_status)
values (pg_temp.u(102), pg_temp.u(10), 4250, 'transferred', 'tr_hist102', 'created');
select pg_temp.as_user(2);
select public.begin_tip(pg_temp.u(102), 500);
select pg_temp.clear_auth();
update public.jobs set status = 'assigned', assigned_driver_id = pg_temp.u(11), payment_status = 'awaiting_payment',
  payment_due_at = now() + interval '30 minutes',
  price_cents = 5250, driver_pay_cents = 4250, platform_fee_cents = 750, service_fee_cents = 250
where id = pg_temp.u(103);

-- What each driver could do before, captured while every driver has Georgia access.
create temp table access_before as
select n, pg_temp.sees(n, 100) as sees, pg_temp.eligible(n, 100) as eligible from generate_series(10, 19) n;

delete from public.driver_markets;
set constraints all immediate;
alter table public.jobs disable trigger user;
alter table public.drivers disable trigger user;
update public.jobs set market_id = null, market_review_needed = false, updated_at = '2026-01-02 03:04:05+00';
update public.jobs set pickup_area = 'Dallas' where id in (pg_temp.u(101), pg_temp.u(103));
update public.jobs set pickup_area = 'Austell' where id = pg_temp.u(104);
update public.drivers set home_market_id = null, location_review_needed = false, updated_at = '2026-01-02 03:04:05+00';
alter table public.jobs enable trigger user;
alter table public.drivers enable trigger user;

create function pg_temp.fingerprint() returns text language sql as $$
  select md5(concat_ws('|',
    (select jsonb_agg(to_jsonb(j) - 'market_id' - 'market_review_needed' order by id) from public.jobs j),
    (select jsonb_agg(to_jsonb(d) - 'home_market_id' - 'location_review_needed' order by profile_id) from public.drivers d),
    (select jsonb_agg(to_jsonb(x) order by id) from public.profiles x),
    (select jsonb_agg(to_jsonb(x) order by job_id) from public.job_payments x),
    (select jsonb_agg(to_jsonb(x) order by id) from public.ledger_entries x),
    (select jsonb_agg(to_jsonb(x) order by id) from public.job_tips x),
    (select jsonb_agg(to_jsonb(x) order by id) from public.job_events x),
    (select jsonb_agg(to_jsonb(x) order by id) from public.notifications x),
    (select jsonb_agg(to_jsonb(x) order by profile_id) from public.driver_feed_filters x),
    (select jsonb_agg(to_jsonb(x) order by id) from public.account_suspensions x)))
$$;
create temp table before_state as select pg_temp.fingerprint() as f;

select is(public.backfill_legacy_market(),
  '{"jobs_mapped":3,"jobs_flagged":2,"drivers_mapped":7,"drivers_flagged":3,"memberships":10}'::jsonb,
  'the backfill reports what it mapped and flagged');
select is(pg_temp.fingerprint(), (select f from before_state),
  'jobs, drivers, payments, earnings, tips, transfers, events, notices, and updated_at are unchanged');
select is((select count(*)::int from public.audit_log where action = 'backfill_legacy_market' and data->>'memberships' = '10'), 1, 'the backfill is audited');

select is((select market_id from public.jobs where id = pg_temp.u(100)), pg_temp.ga(), 'a Georgia job is mapped');
select is((select market_id from public.jobs where id = pg_temp.u(104)), pg_temp.ga(), 'a ZIP in the private address is used');
select ok((select market_id is null and market_review_needed from public.jobs where id = pg_temp.u(101)), 'a job without a ZIP stays unassigned and flagged');
select is((select home_market_id from public.drivers where profile_id = pg_temp.u(10)), pg_temp.ga(), 'a Georgia driver home is mapped');
select ok((select home_market_id is null and home_zip is null and location_review_needed from public.drivers where profile_id = pg_temp.u(11)), 'a missing home ZIP is flagged and left empty');
select ok((select home_market_id is null and location_review_needed from public.drivers where profile_id = pg_temp.u(12)), 'an unknown home ZIP is flagged');
select ok((select home_market_id is null and location_review_needed from public.drivers where profile_id = pg_temp.u(19)), 'the backfill never assigns a driver to Dallas');
select is((select count(*)::int from public.driver_markets where market_id = pg_temp.ga() and status = 'follows_account'), 10, 'every existing driver keeps Georgia membership');
select is(pg_temp.member(19, pg_temp.dfw()), null, 'no Dallas membership is created');

select is((select count(*)::int from access_before b where b.sees is distinct from pg_temp.sees(b.n, 100) or b.eligible is distinct from pg_temp.eligible(b.n, 100)),
  0, 'no driver gains or loses access through the backfill');
select ok(pg_temp.sees(11, 100) and pg_temp.eligible(11, 100), 'an active driver without a ZIP keeps access');
select ok(pg_temp.sees(12, 100) and pg_temp.eligible(12, 100), 'an active driver with an unknown ZIP keeps access');
select ok(pg_temp.sees(19, 100) and pg_temp.eligible(19, 100), 'an existing driver living in Texas keeps Georgia access');
select ok(not pg_temp.eligible(13, 100), 'a pending driver still cannot take work');
select ok(not pg_temp.sees(14, 100) and not pg_temp.eligible(14, 100), 'a suspended driver stays suspended');
select ok(not pg_temp.eligible(15, 100), 'a paused driver still cannot take work');
select ok(not pg_temp.sees(16, 100) and not pg_temp.eligible(16, 100), 'a removed driver stays out');
select ok(not pg_temp.sees(18, 100) and not pg_temp.eligible(18, 100), 'a blocked account stays blocked');
select ok(pg_temp.sees(10, 101) and pg_temp.eligible(10, 101), 'an unresolved historical job stays visible in Georgia');
select ok(public.coverage_matches(pg_temp.u(11), 'Dallas, 30132'), 'a city filter still matches without a home ZIP');
select ok(not public.coverage_matches(pg_temp.u(17), 'Dallas, 30132') and public.coverage_matches(pg_temp.u(17), 'Savannah, 31401'), 'existing coverage filters still apply');

select is((public.backfill_legacy_market() ->> 'memberships')::int + (public.backfill_legacy_market() ->> 'jobs_mapped')::int, 0, 'running the backfill again changes nothing');

select pg_temp.as_user(13);
select throws_ok($$select public.submit_offer(pg_temp.u(100), 'accept', null, '')$$, 'Finish setup to accept jobs.', 'membership does not let a pending driver offer');
select pg_temp.as_user(11);
select lives_ok($$select public.submit_offer(pg_temp.u(101), 'accept', null, '')$$, 'a driver without a ZIP can offer on an unresolved job');
select pg_temp.clear_auth();

select pg_temp.as_user(2);
select lives_ok($$select public.prepare_checkout(pg_temp.u(103))$$, 'checkout works for an unresolved historical job');
select pg_temp.clear_auth();
set local role service_role;
select lives_ok($$select public.apply_authorization(pg_temp.u(103), 'pi_hist103', 'ch_hist103', now() + interval '7 days', pg_temp.u(11))$$, 'authorization is recorded for it');
reset role;
select pg_temp.as_user(11);
select lives_ok($$select public.advance_job(pg_temp.u(103), 'en_route')$$, 'work starts on an unresolved historical job');
select pg_temp.clear_auth();
update public.jobs set status = 'delivered' where id = pg_temp.u(103);
select lives_ok($$select public.record_capture(pg_temp.u(103), 5250, 'full', 180)$$, 'an unresolved historical job completes');
select ok((select status = 'completed' and market_id is null and market_review_needed from public.jobs where id = pg_temp.u(103)), 'completion leaves the market unresolved');

update public.drivers set home_zip = '30106' where profile_id = pg_temp.u(11);
select ok((select home_market_id = pg_temp.ga() and not location_review_needed from public.drivers where profile_id = pg_temp.u(11)), 'adding a Georgia ZIP clears the review flag');
update public.drivers set home_zip = '75201' where profile_id = pg_temp.u(10);
select ok((select home_market_id = pg_temp.ga() and location_review_needed from public.drivers where profile_id = pg_temp.u(10)), 'moving to Texas is flagged and does not move the approval');
select is(pg_temp.member(10, pg_temp.dfw()), null, 'moving to Texas grants nothing in Dallas');

select * from finish();
rollback;
