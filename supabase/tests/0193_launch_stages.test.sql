-- Local Supabase only. Everything here is rolled back.

begin;
select no_plan();

create function pg_temp.u(n int) returns uuid language sql immutable as
$$ select ('c1930000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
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
    'm' || n || '@pickuply.test', '+1555193' || lpad(n::text, 4, '0'), 'test-hash', now(), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
    pg_temp.u(n)::text, '', n || '-email-193', n || '-recovery-193'
  );
  update public.profiles
  set role = user_role::public.profile_role, first_name = 'Test', last_name = 'Person',
      full_name = 'Test Person', phone = '+1555193' || lpad(n::text, 4, '0')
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

create function pg_temp.stage(stage text, allowed boolean default true) returns void language sql as
$$ select public.set_market_stage_authorization('dallas-fort-worth', stage, allowed, 'Local test fixture only') $$;
create function pg_temp.stages(market uuid) returns text language sql as
$$ select row(driver_approval_authorized, requests_authorized, paid_bookings_authorized)::text from public.markets where id = market $$;
create function pg_temp.flags(market uuid) returns text language sql as
$$ select row(recruitment_open, requests_open, paid_bookings_open)::text from public.markets where id = market $$;
create function pg_temp.account(driver int) returns text language sql as
$$ select status::text from public.drivers where profile_id = pg_temp.u(driver) $$;
create function pg_temp.notice(driver int, wanted text) returns text language sql as
$$ select title || ' | ' || body from public.notifications where profile_id = pg_temp.u(driver) and kind = wanted $$;
create function pg_temp.audience(kind text, driver int) returns boolean language sql as
$$ select exists (select 1 from public.announcement_recipients(jsonb_build_object('kind', kind, 'city', 'Dallas', 'ids', jsonb_build_array(pg_temp.u(driver))), 'account_support') r where r.profile_id = pg_temp.u(driver)) $$;

select pg_temp.make_user(1, 'admin');
select pg_temp.make_user(2);
select pg_temp.make_user(3);
select pg_temp.make_user(4);
select pg_temp.make_driver(10, '30132');

-- Seed
select is(pg_temp.stages(pg_temp.ga()), '(t,t,t)', 'Georgia is fully authorized');
select is(pg_temp.stages(pg_temp.dfw()), '(f,f,f)', 'Dallas has no later stage authorized');
select is((select public_name from public.markets where id = pg_temp.dfw()), 'Dallas', 'Dallas has a public name');
select is((select public_name from public.markets where id = pg_temp.ga()), null, 'Georgia keeps its name');
set local role anon;
select is((select row(campaign_tag, public_name, driver_approval_authorized)::text from public.markets where slug = 'dallas-fort-worth'),
  '(dfw,Dallas,f)', 'visitors can read the columns the status loader selects');
select throws_ok($$select public.set_market_stage_authorization('dallas-fort-worth', 'driver_approval', true, 'trying to sneak in')$$, '42501', null, 'visitors cannot authorize a stage');
reset role;

-- Only the database owner
select throws_ok($$select pg_temp.stage('driver_approval')$$, 'unlock the market before authorizing a launch stage', 'a locked market cannot get a stage');
select public.set_market_activation_lock('dallas-fort-worth', false, 'Local test fixture only');
select is(pg_temp.stages(pg_temp.dfw()), '(f,f,f)', 'unlocking authorizes no later stage');
select pg_temp.as_user(1);
set local role authenticated;
select throws_ok($$select public.set_market_stage_authorization('dallas-fort-worth', 'driver_approval', true, 'trying to sneak in')$$, '42501', null, 'an admin cannot authorize a stage');
select throws_ok($$update public.markets set driver_approval_authorized = true$$, '42501', null, 'an admin cannot write a stage');
select throws_ok($$select public.driver_prelaunch_market(pg_temp.u(10))$$, '42501', null, 'signed-in users cannot call the sender lookup');
reset role;
select pg_temp.clear_auth();
set local role service_role;
select throws_ok($$select public.set_market_stage_authorization('dallas-fort-worth', 'driver_approval', true, 'trying to sneak in')$$, '42501', null, 'the service role cannot authorize a stage');
select lives_ok($$select public.driver_prelaunch_market(pg_temp.u(10))$$, 'the notification sender can look up a waiting driver');
reset role;
select throws_ok($$select public.set_market_stage_authorization('dallas-fort-worth', 'driver_approval', true, 'short')$$, 'record who approved this change and why', 'a reason is required');
select throws_ok($$select pg_temp.stage('recruitment')$$, 'choose driver_approval, customer_requests, or paid_bookings', 'unknown stages are refused');
select throws_ok($$select public.set_market_stage_authorization('nowhere', 'driver_approval', true, 'Local test fixture only')$$, 'market not found', 'unknown markets are refused');
select throws_ok($$select public.set_market_stage_authorization('georgia', 'driver_approval', false, 'Local test fixture only')$$, 'Georgia is always fully authorized', 'Georgia stages cannot be revoked');
select throws_ok($$update public.markets set requests_authorized = false, requests_open = false where id = pg_temp.ga()$$, '23514', null, 'the table keeps Georgia authorized');
select throws_ok($$update public.markets set driver_approval_authorized = true where id = pg_temp.dfw()$$, 'use set_market_stage_authorization to authorize a launch stage', 'a direct update cannot skip the audited function');

-- Recruitment only
select pg_temp.clear_market(pg_temp.dfw());
select pg_temp.as_user(1);
select lives_ok($$select public.set_market_activation(pg_temp.dfw(), true, false, false)$$, 'unlocking is enough for recruitment');
select throws_ok($$select public.set_market_activation(pg_temp.dfw(), true, true, false)$$, 'customer requests in this market need the owner''s authorization first', 'an admin cannot open requests');
select throws_ok($$select public.set_market_activation(pg_temp.dfw(), true, false, true)$$, 'paid bookings in this market need the owner''s authorization first', 'an admin cannot open paid bookings even with clearance');
select pg_temp.clear_auth();
select throws_ok($$update public.markets set requests_open = true where id = pg_temp.dfw()$$, 'customer requests in this market need the owner''s authorization first', 'a direct update cannot open requests');
select throws_ok($$update public.markets set paid_bookings_open = true where id = pg_temp.dfw()$$, 'paid bookings in this market need the owner''s authorization first', 'a direct update cannot open paid bookings');
select throws_ok($$insert into public.markets (slug, name, state_code, timezone, timezone_label, activation_locked, requests_open, places_south, places_west, places_north, places_east) values ('houston', 'Houston', 'TX', 'America/Chicago', 'CT', false, true, 29, -96, 30, -95)$$,
  'customer requests in this market need the owner''s authorization first', 'a new market cannot start with requests open');

-- Applications wait
select pg_temp.as_user(3);
select lives_ok($$select public.submit_quick_application(pg_temp.application(3, '75201'))$$, 'a Dallas application is accepted');
select public.save_driver_insurance(pg_temp.u(3) || '/insurance.jpg', current_date + 300);
select throws_ok($$select public.set_driver_online(true)$$, 'Pickuply has not launched in your area yet. You cannot go Online or take jobs there.', 'a waiting applicant cannot go Online');
select pg_temp.clear_auth();
select pg_temp.credentials(3, pg_temp.dfw());
select pg_temp.as_user(1);
select throws_ok($$select public.review_driver(pg_temp.u(3), 'approve_active', '', false)$$, 'driver approval in this market needs the owner''s authorization first', 'account approval waits');
select throws_ok($$select public.review_driver(pg_temp.u(3), 'approve_new', '', true)$$, 'driver approval in this market needs the owner''s authorization first', 'approve anyway waits');
select throws_ok($$select public.review_driver(pg_temp.u(3), 'approve_active', '')$$, 'driver approval in this market needs the owner''s authorization first', 'the older review function waits');
select pg_temp.clear_auth();
select throws_ok($$update public.drivers set status = 'active' where profile_id = pg_temp.u(3)$$, 'driver approval in this market needs the owner''s authorization first', 'a direct account approval is refused');
select throws_ok($$select pg_temp.make_driver(30, '75201')$$, 'driver approval in this market needs the owner''s authorization first', 'a Dallas driver cannot be created approved');
select throws_ok($$update public.drivers set is_online = true where profile_id = pg_temp.u(3)$$, 'Pickuply has not launched in your area yet. You cannot go Online or take jobs there.', 'a direct update cannot put a waiting driver Online');
select is(pg_temp.account(3) || '/' || pg_temp.member(3, pg_temp.dfw()), 'pending_review/pending', 'the Dallas application stays pending');
select is(public.driver_prelaunch_market(pg_temp.u(3)), 'Dallas', 'the applicant is waiting on Dallas');
select ok(not pg_temp.audience('needs_documents', 3), 'group driver announcements skip waiting applicants');
select ok(pg_temp.audience('selected', 3), 'an admin can still message a chosen applicant');

select pg_temp.as_user(10);
select public.request_driver_market(pg_temp.dfw());
select pg_temp.clear_auth();
select pg_temp.credentials(10, pg_temp.dfw());
select pg_temp.as_user(1);
select throws_ok($$select public.review_driver_market(pg_temp.u(10), pg_temp.dfw(), 'approved', null)$$, 'driver approval in this market needs the owner''s authorization first', 'a Georgia driver''s request to join waits');
select pg_temp.clear_auth();
select throws_ok($$update public.driver_markets set status = 'approved' where driver_id = pg_temp.u(10) and market_id = pg_temp.dfw()$$, 'driver approval in this market needs the owner''s authorization first', 'a direct membership approval is refused');
select is(pg_temp.member(10, pg_temp.dfw()), 'pending', 'the request to join stays pending');

-- Georgia is unaffected
select pg_temp.make_job(100, 2, 'Dallas, 30132');
select is(public.driver_prelaunch_market(pg_temp.u(10)), null, 'a Georgia driver is not waiting');
select ok(pg_temp.eligible(10, 100) and pg_temp.sees(10, 100), 'the Georgia driver keeps Georgia');
select ok(pg_temp.notice(10, 'new_job') is not null, 'Georgia job alerts continue');
select ok(pg_temp.audience('drivers', 10) and pg_temp.audience('city_drivers', 10), 'Georgia drivers stay in announcements');
select throws_ok($$update public.jobs set status = 'assigned', assigned_driver_id = pg_temp.u(3) where id = pg_temp.u(100)$$, 'that driver is not available', 'a waiting applicant cannot be assigned');
select pg_temp.as_user(3);
select throws_ok($$select public.submit_offer(pg_temp.u(100), 'accept', null, '')$$, 'Pickuply has not launched in your area yet. You cannot go Online or take jobs there.', 'a waiting applicant cannot offer');
select pg_temp.as_user(4);
select public.submit_quick_application(pg_temp.application(4, '30106'));
select pg_temp.clear_auth();
select pg_temp.as_user(1);
select lives_ok($$select public.review_driver(pg_temp.u(4), 'approve_active', '', true)$$, 'Georgia approval works as before');
select pg_temp.clear_auth();
select is(pg_temp.notice(4, 'driver_approved'), 'You''re ready to drive | You''re ready to drive! Switch Online whenever you''re ready to start accepting jobs.', 'the Georgia approval notice is unchanged');
select is(pg_temp.notice(4, 'payout_setup'), 'Add your payout details | Add your payout details so Pickuply can pay you after a completed job. Earnings stay held until this is done.', 'the Georgia payout notice is unchanged');
select pg_temp.as_user(4);
select lives_ok($$select public.set_driver_online(true)$$, 'a Georgia driver can go Online');
select pg_temp.clear_auth();

-- Driver approval before launch
select pg_temp.stage('driver_approval');
select is(pg_temp.stages(pg_temp.dfw()), '(t,f,f)', 'one stage is authorized on its own');
select is((select row(data->>'stage', data->>'before', data->>'authorized', data->>'reason')::text from public.audit_log where action = 'set_market_stage_authorization' and target_id = pg_temp.dfw()),
  '(driver_approval,false,true,"Local test fixture only")', 'the authorization is audited');
select pg_temp.as_user(1);
select lives_ok($$select public.review_driver(pg_temp.u(3), 'approve_active', '', false)$$, 'approval works once authorized');
select lives_ok($$select public.review_driver_market(pg_temp.u(10), pg_temp.dfw(), 'approved', null)$$, 'a second market can be approved once authorized');
select pg_temp.clear_auth();
select is(pg_temp.notice(3, 'driver_approved'), 'You''re approved for Dallas | You''re approved to join the Pickuply driver network in Dallas. We have not launched there yet. Work and earnings are not guaranteed.', 'the pre-launch approval notice does not mention going Online');
select is(pg_temp.notice(3, 'payout_setup'), 'Add your payout details | You can add your payout details before Pickuply launches in Dallas. Work and earnings are not guaranteed.', 'the pre-launch payout notice is reworded');
select ok(not pg_temp.audience('drivers', 3), 'group driver announcements skip pre-launch drivers');

-- Customer requests and paid bookings
select pg_temp.stage('customer_requests');
select is(pg_temp.flags(pg_temp.dfw()), '(t,f,f)', 'authorizing a stage opens nothing');
select pg_temp.as_user(1);
select lives_ok($$select public.set_market_activation(pg_temp.dfw(), true, true, false)$$, 'requests open once authorized');
select throws_ok($$select public.set_market_activation(pg_temp.dfw(), true, true, true)$$, 'paid bookings in this market need the owner''s authorization first', 'paid bookings need their own authorization');
select public.revoke_market_clearance(pg_temp.dfw(), 'local test');
select pg_temp.clear_auth();
select pg_temp.stage('paid_bookings');
select pg_temp.as_user(1);
select throws_ok($$select public.set_market_activation(pg_temp.dfw(), true, true, true)$$, 'paid bookings need recorded legal and insurance clearance', 'authorization does not replace clearance');
select pg_temp.clear_auth();
select pg_temp.clear_market(pg_temp.dfw());
select pg_temp.as_user(1);
select lives_ok($$select public.set_market_activation(pg_temp.dfw(), true, true, true)$$, 'paid bookings open with authorization and clearance');
select pg_temp.clear_auth();

select is(public.driver_prelaunch_market(pg_temp.u(3)), null, 'after launch the driver is no longer waiting');
select pg_temp.as_user(3);
select lives_ok($$select public.set_driver_online(true)$$, 'a launched Dallas driver can go Online');
select pg_temp.clear_auth();
select pg_temp.make_job(200, 2, 'Dallas, 75201');
select ok(pg_temp.eligible(3, 200), 'a launched Dallas driver can take work');
select ok(exists (select 1 from public.notifications where job_id = pg_temp.u(200) and profile_id = pg_temp.u(3) and kind = 'new_job'), 'launched drivers get job alerts');
select pg_temp.make_driver(11, '75201', 'pending_review');
select pg_temp.credentials(11, pg_temp.dfw());
select pg_temp.as_user(1);
select public.review_driver(pg_temp.u(11), 'approve_active', '', false);
select pg_temp.clear_auth();
select ok(pg_temp.notice(11, 'driver_approved') like 'You''re ready to drive |%', 'after launch the usual approval notice is used');

-- Paused requests hold back job alerts
select pg_temp.stage('customer_requests', false);
select is(pg_temp.flags(pg_temp.dfw()), '(t,f,t)', 'revoking customer requests closes them');
select ok(not exists (select 1 from public.transactional_job_drivers(pg_temp.u(200)) t where t.profile_id = pg_temp.u(3)), 'no job texts while requests are closed');
select ok(public.driver_prelaunch_market(pg_temp.u(10)) is null and pg_temp.eligible(10, 200), 'a driver who also works in Georgia is not treated as waiting');
select pg_temp.stage('paid_bookings', false);
select is(pg_temp.flags(pg_temp.dfw()), '(t,f,f)', 'revoking paid bookings closes them');

-- Revoking driver approval
select pg_temp.stage('driver_approval', false);
select ok(not (select is_online from public.drivers where profile_id = pg_temp.u(3)), 'revoking approval takes held drivers Offline');
select ok((select is_online from public.drivers where profile_id = pg_temp.u(10)), 'a Georgia driver stays Online');
select is(pg_temp.member(3, pg_temp.dfw()), 'approved', 'the membership record is kept');
select ok(not pg_temp.eligible(3, 200) and not pg_temp.eligible(10, 200) and not pg_temp.sees(3, 200), 'no new work in a market without approval');
select ok(pg_temp.eligible(10, 100), 'Georgia work continues');
select pg_temp.as_user(3);
select throws_ok($$select public.set_driver_online(true)$$, 'Pickuply has not launched in your area yet. You cannot go Online or take jobs there.', 'a held driver cannot go back Online');
select pg_temp.clear_auth();
select pg_temp.stage('paid_bookings');
update public.markets set paid_bookings_open = true where id = pg_temp.dfw();
select throws_ok($$update public.jobs set status = 'assigned', assigned_driver_id = pg_temp.u(3) where id = pg_temp.u(200)$$, 'that driver is not available', 'a held driver cannot be assigned');

-- Relocking
select pg_temp.stage(s) from unnest(array['driver_approval', 'customer_requests', 'paid_bookings']) s;
update public.markets set requests_open = true, paid_bookings_open = true where id = pg_temp.dfw();
select public.set_market_activation_lock('dallas-fort-worth', true, 'Local relock test only');
select is(pg_temp.stages(pg_temp.dfw()) || pg_temp.flags(pg_temp.dfw()), '(f,f,f)(f,f,f)', 'relocking revokes every stage');
select is((select data->'revoked_stages' from public.audit_log where action = 'set_market_activation_lock' and data->>'reason' = 'Local relock test only'),
  '["driver_approval", "customer_requests", "paid_bookings"]'::jsonb, 'the relock audit lists revoked stages');
select is(public.driver_prelaunch_market(pg_temp.u(3)), 'Dallas', 'drivers of a relocked market are still treated as waiting');
select public.set_market_activation_lock('dallas-fort-worth', false, 'Local test fixture only');
select is(pg_temp.stages(pg_temp.dfw()), '(f,f,f)', 'unlocking again does not restore stages');
select pg_temp.stage('driver_approval');
update public.markets set activation_locked = true where id = pg_temp.dfw();
select is(pg_temp.stages(pg_temp.dfw()), '(f,f,f)', 'a direct relock also revokes stages');

select * from finish();
rollback;
