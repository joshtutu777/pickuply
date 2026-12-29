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

select public.set_market_activation_lock('dallas-fort-worth', false, 'Local test fixture only');
select public.set_market_stage_authorization('dallas-fort-worth', s, true, 'Local test fixture only') from unnest(array['driver_approval', 'customer_requests', 'paid_bookings']) s;
select pg_temp.make_user(1, 'admin');
select pg_temp.make_user(2);

-- Both drivers cover a city named Dallas, so only market isolation separates them.
select pg_temp.make_driver(10, '30132');
select pg_temp.make_driver(11, '75201');
select pg_temp.make_driver(12, '30132');
select pg_temp.make_user(20);

-- Recruitment
select pg_temp.as_user(20);
select throws_ok($$select public.submit_quick_application(pg_temp.application(20, '75201'))$$, 'Enter a Georgia home ZIP code.', 'Dallas recruitment is closed by default');
set local role authenticated;
select throws_ok($$insert into public.drivers (profile_id, status, home_zip) values (pg_temp.u(20), 'pending_review', '75201')$$,
  'Pickuply is not recruiting drivers in that area yet.', 'a direct driver insert cannot skip closed recruitment');
reset role;
select pg_temp.as_user(12);
select throws_ok($$select public.request_driver_market(pg_temp.dfw())$$, 'Pickuply is not recruiting drivers in that area yet.', 'a Georgia driver cannot ask to join a closed market');
select pg_temp.as_user(1);
select public.set_market_activation(pg_temp.dfw(), true, false, false);
select pg_temp.clear_auth();
select pg_temp.as_user(20);
select lives_ok($$select public.submit_quick_application(pg_temp.application(20, '75201') || '{"coverage":{"cities":["Irving"],"zips":["75202"],"radius":25}}')$$, 'a Dallas application with Dallas coverage is accepted');
select public.save_driver_insurance(pg_temp.u(20) || '/insurance.jpg', current_date + 300);
select pg_temp.clear_auth();
select is(pg_temp.member(20, pg_temp.dfw()), 'pending', 'the Dallas applicant waits for market review');
select is(pg_temp.member(20, pg_temp.ga()), null, 'the Dallas applicant gets no Georgia membership');
select ok((select zone_id is null and home_market_id = pg_temp.dfw() from public.drivers where profile_id = pg_temp.u(20)), 'the Dallas applicant has no Atlanta zone');
select throws_ok($$select pg_temp.make_job(150, 2, 'Dallas, 75201')$$, 'Pickuply is not taking requests in that area yet.', 'opening recruitment leaves requests closed');

-- Credentials for a new Dallas driver
select pg_temp.as_user(1);
select throws_ok($$select public.review_driver(pg_temp.u(20), 'approve_active', '', true)$$, 'review and approve every required credential for this market first', 'approve anyway cannot skip Dallas credentials');
select throws_ok($$select public.review_driver_market(pg_temp.u(20), pg_temp.dfw(), 'approved', null)$$, 'approve the driver account first', 'a pending account cannot get market approval on its own');
select throws_ok($$select public.review_driver_market_credential(pg_temp.u(20), pg_temp.dfw(), 'insurance', 'approved', current_date + 300, 'checked', null, null, true, false)$$, 'confirm the insurance covers commercial delivery in this area', 'insurance must cover the area');
select throws_ok($$select public.review_driver_market_credential(pg_temp.u(20), pg_temp.dfw(), 'insurance', 'approved', current_date + 300, 'checked', null, null, false, true)$$, 'confirm the insurance covers commercial delivery in this area', 'insurance must cover commercial delivery');
select throws_ok($$select public.review_driver_market_credential(pg_temp.u(20), pg_temp.dfw(), 'license', 'approved', current_date - 3, 'checked', null, 'TX')$$, 'this credential has expired', 'an expired credential cannot be approved');
select throws_ok($$select public.review_driver_market_credential(pg_temp.u(20), pg_temp.dfw(), 'license', 'approved', current_date + 900, 'checked', null, 'TX')$$, 'the expiration cannot be later than the document on file', 'approval cannot outlast the document');
select throws_ok($$select public.review_driver_market_credential(pg_temp.u(20), pg_temp.dfw(), 'permit', 'approved', null, 'checked')$$, 'there is no document on file for this credential', 'a permit needs a document reference');
select pg_temp.as_user(20);
select throws_ok($$select public.review_driver_market_credential(pg_temp.u(20), pg_temp.dfw(), 'vehicle', 'approved', null, 'mine')$$, 'only an admin can review market credentials', 'a driver cannot approve their own credential');
select throws_ok($$select public.review_driver_market(pg_temp.u(20), pg_temp.dfw(), 'approved', null)$$, 'only an admin can review a driver for a market', 'a driver cannot approve their own market');
set local role authenticated;
select throws_ok($$update public.driver_markets set status = 'approved'$$, '42501', null, 'a driver cannot write memberships');
select throws_ok($$delete from public.driver_market_credentials$$, '42501', null, 'a driver cannot write credentials');
select is((select count(distinct driver_id)::int from public.driver_markets), 1, 'a driver sees only their own memberships');
reset role;
select pg_temp.clear_auth();
select pg_temp.credentials(20, pg_temp.dfw());
select ok((select document_ref like pg_temp.u(20) || '/license.jpg|%' and issuing_state = 'GA' from public.driver_market_credentials where driver_id = pg_temp.u(20) and requirement = 'license'), 'the existing license is reused and may come from another state');
select pg_temp.as_user(1);
select lives_ok($$select public.review_driver(pg_temp.u(20), 'approve_active', '', false)$$, 'the Dallas applicant is approved with credentials');
select pg_temp.clear_auth();
select is(pg_temp.member(20, pg_temp.dfw()), 'approved', 'account approval approves the home market');
select is((select count(*)::int from public.driver_market_history where driver_id = pg_temp.u(20)), 4, 'approval history is kept');
select is((select count(*)::int from public.audit_log where target_id = pg_temp.u(20) and action like 'review_driver_market%'), 4, 'each review is audited');

-- Open Dallas for this rolled-back test only.
select pg_temp.credentials(11, pg_temp.dfw());
select pg_temp.as_user(1);
select public.review_driver_market(pg_temp.u(11), pg_temp.dfw(), 'approved', null);
select public.set_market_activation(pg_temp.dfw(), true, true, false);
select pg_temp.clear_auth();
select throws_ok($$select pg_temp.make_job(150, 2, 'Nowhere, 99999')$$, 'Pickuply does not serve that ZIP code.', 'the unsupported ZIP message is neutral once another market opens');
select pg_temp.make_job(100, 2, 'Dallas, 30132');
select pg_temp.make_job(200, 2, 'Dallas, 75201', 'Irving, 75060');
select is((select market_id from public.jobs where id = pg_temp.u(200)), pg_temp.dfw(), 'a Dallas job gets the Dallas market');

-- Isolation
select ok(pg_temp.sees(10, 100) and not pg_temp.sees(10, 200), 'a Georgia driver sees only Georgia jobs');
select ok(pg_temp.sees(11, 200) and not pg_temp.sees(11, 100), 'a Dallas driver sees only Dallas jobs');
select ok(pg_temp.eligible(10, 100) and not pg_temp.eligible(10, 200), 'Georgia approval does not qualify for Dallas');
select ok(pg_temp.eligible(11, 200) and not pg_temp.eligible(11, 100), 'Dallas approval does not qualify for Georgia');
select is((select array_agg(profile_id order by profile_id) from public.notifications where job_id = pg_temp.u(200) and kind = 'new_job'), array[pg_temp.u(11), pg_temp.u(20)], 'only Dallas drivers are alerted to a Dallas job');
select ok(not exists (select 1 from public.notifications where job_id = pg_temp.u(100) and profile_id = pg_temp.u(11))
  and exists (select 1 from public.notifications where job_id = pg_temp.u(100) and profile_id = pg_temp.u(10)), 'only Georgia drivers are alerted to a Georgia job');
select is((select array_agg(profile_id order by profile_id) from public.transactional_job_drivers(pg_temp.u(200))), array[pg_temp.u(11), pg_temp.u(20)], 'texts go only to Dallas drivers');
select pg_temp.as_user(10);
select is((select array_agg(id) from public.driver_job_feed()), array[pg_temp.u(100)], 'the older feed is isolated too');
select throws_ok($$select public.submit_offer(pg_temp.u(200), 'accept', null, '')$$, 'this driver cannot offer on this job', 'a Georgia driver cannot offer in Dallas');
select ok(not public.driver_may_read_schedule(pg_temp.u(200)), 'a Georgia driver cannot read a Dallas schedule');
select pg_temp.as_user(1);
select is((select array_agg(profile_id order by profile_id) from public.drivers_covering_pickup('Dallas, 75201', pg_temp.u(200))), array[pg_temp.u(11), pg_temp.u(20)], 'the coverage list is isolated');
select is((select array_agg(profile_id order by profile_id) from public.drivers_covering_pickup('Dallas, 75201')), array[pg_temp.u(11), pg_temp.u(20)], 'the older coverage list is isolated');
select throws_ok($$select public.invite_driver(pg_temp.u(200), pg_temp.u(10))$$, 'this driver cannot offer on this job', 'an admin cannot invite across markets');
select is((select reason from public.admin_start_dispatch(pg_temp.u(200), array[pg_temp.u(10)], 'Job available')), 'Not eligible', 'dispatch skips drivers from another market');
select pg_temp.clear_auth();
select throws_ok($$update public.jobs set pending_driver_id = pg_temp.u(10), pending_total_cents = 9000 where id = pg_temp.u(200)$$, 'that driver is not available', 'a pending reassignment cannot cross markets');
select throws_ok($$update public.jobs set status = 'assigned', assigned_driver_id = pg_temp.u(11) where id = pg_temp.u(100)$$, 'that driver is not available', 'no path can assign across markets');
select throws_ok($$select public.apply_driver_coverage(pg_temp.u(10), '{}', array['75201'], null, null)$$, 'Enter a ZIP code in your service area.', 'a Georgia driver cannot add Dallas coverage');

-- Requests open, paid bookings closed
select pg_temp.as_user(11);
select public.submit_offer(pg_temp.u(200), 'accept', null, '');
select pg_temp.clear_auth();
select pg_temp.as_user(2);
select throws_ok($$select public.choose_offer((select id from public.job_offers where job_id = pg_temp.u(200)))$$, 'New bookings are paused in this area.', 'no booking starts while paid bookings are off');
select pg_temp.clear_auth();

-- A second market for one driver
select pg_temp.as_user(12);
select lives_ok($$select public.request_driver_market(pg_temp.dfw())$$, 'a Georgia driver can ask to join Dallas');
select pg_temp.clear_auth();
select ok(not pg_temp.sees(12, 200) and pg_temp.eligible(12, 100), 'a pending second market gives no access and keeps Georgia');
select pg_temp.as_user(1);
select throws_ok($$select public.review_driver_market(pg_temp.u(12), pg_temp.dfw(), 'approved', null)$$, 'review and approve every required credential for this market first', 'Georgia documents need a Dallas review');
select pg_temp.clear_auth();
select pg_temp.credentials(12, pg_temp.dfw());
select pg_temp.as_user(1);
select lives_ok($$select public.review_driver_market(pg_temp.u(12), pg_temp.dfw(), 'approved', null)$$, 'the same driver is approved for Dallas');
select pg_temp.clear_auth();
select ok(pg_temp.eligible(12, 100) and pg_temp.eligible(12, 200), 'one account works in both markets');
update public.driver_market_credentials set expires_on = current_date - 2 where driver_id = pg_temp.u(12) and requirement = 'insurance';
select ok(not pg_temp.eligible(12, 200), 'expired Dallas insurance stops new Dallas work');
select ok(pg_temp.eligible(12, 100), 'Georgia eligibility is untouched');
select pg_temp.credentials(12, pg_temp.dfw());
update public.drivers set insurance_expires = current_date + 350 where profile_id = pg_temp.u(12);
select ok(not pg_temp.eligible(12, 200) and pg_temp.eligible(12, 100), 'a replaced document needs a new Dallas review');
select pg_temp.credentials(12, pg_temp.dfw());
insert into storage.objects (bucket_id, name, metadata) values ('driver-docs', pg_temp.u(12) || '/license.jpg', '{"eTag":"second"}');
select ok(not pg_temp.eligible(12, 200) and pg_temp.eligible(12, 100), 'a new file under the same name needs a new Dallas review');
select pg_temp.credentials(12, pg_temp.dfw());
select pg_temp.as_user(12);
select ok((select credentials_ok from public.driver_market_readiness(pg_temp.u(12)) where market_id = pg_temp.dfw()), 'a driver can see their own readiness');
select is((select count(*)::int from public.driver_market_readiness(pg_temp.u(11))), 0, 'a driver cannot see another driver''s readiness');
select pg_temp.as_user(1);
select throws_ok($$select public.set_market_requirement(pg_temp.dfw(), 'insurance', 'Insurance', false, false)$$, 'enter a name for the permit or credential', 'insurance cannot be made optional');
select public.set_market_requirement(pg_temp.dfw(), 'city_permit', 'City permit', true, true);
select pg_temp.clear_auth();
select ok(not pg_temp.eligible(12, 200), 'a newly required permit blocks work until reviewed');
select pg_temp.as_user(1);
select public.review_driver_market_credential(pg_temp.u(12), pg_temp.dfw(), 'city_permit', 'approved', current_date + 100, 'checked', 'PERMIT-1');
select pg_temp.clear_auth();
select ok(pg_temp.eligible(12, 200), 'the reviewed permit restores work');
delete from public.driver_market_credentials where requirement = 'city_permit';
delete from public.market_document_requirements where requirement = 'city_permit';

select pg_temp.clear_market(pg_temp.dfw());
select pg_temp.as_user(1);
select public.set_market_activation(pg_temp.dfw(), true, true, true);
select pg_temp.clear_auth();

select pg_temp.as_user(12);
select public.submit_offer(pg_temp.u(200), 'accept', null, '');
select pg_temp.clear_auth();
select pg_temp.as_user(1);
select public.review_driver_market(pg_temp.u(12), pg_temp.dfw(), 'paused', 'paused in Dallas');
select pg_temp.clear_auth();
select ok(not pg_temp.sees(12, 200) and not pg_temp.eligible(12, 200), 'a Dallas pause stops Dallas work');
select ok(pg_temp.sees(12, 100) and pg_temp.eligible(12, 100), 'a Dallas pause leaves Georgia open');
select pg_temp.as_user(2);
select throws_ok($$select public.choose_offer((select id from public.job_offers where job_id = pg_temp.u(200) and driver_id = pg_temp.u(12)))$$, 'that offer is no longer available', 'an offer from a paused member cannot be chosen');
select pg_temp.clear_auth();

-- Book three Dallas jobs, then shut Dallas down.
select pg_temp.make_job(201, 2, 'Dallas, 75201');
select pg_temp.make_job(202, 2, 'Dallas, 75201');
select pg_temp.make_job(203, 2, 'Dallas, 75201');
select pg_temp.as_user(11);
select public.submit_offer(pg_temp.u(n), 'accept', null, '') from generate_series(201, 202) n;
select pg_temp.clear_auth();
select pg_temp.as_user(2);
select lives_ok($$select public.choose_offer((select id from public.job_offers where job_id = pg_temp.u(200) and driver_id = pg_temp.u(11)))$$, 'a Dallas booking starts after clearance');
select public.choose_offer((select id from public.job_offers where job_id = pg_temp.u(n))) from generate_series(201, 202) n;
select public.prepare_checkout(pg_temp.u(n)) from generate_series(200, 201) n;
select pg_temp.clear_auth();
select ok((select body like '% CT%' from public.notifications where job_id = pg_temp.u(200) and kind = 'payment_needed'), 'the Dallas payment deadline says CT');
select public.apply_authorization(pg_temp.u(n), 'pi_dfw' || n, 'ch_dfw' || n, now() + interval '7 days', pg_temp.u(11)) from generate_series(200, 201) n;

select pg_temp.as_user(1);
select public.revoke_market_clearance(pg_temp.dfw(), 'policy cancelled');
select public.set_market_activation(pg_temp.dfw(), false, false, false);
select pg_temp.clear_auth();

select pg_temp.as_user(2);
select ok(not public.job_accepts_new_payment(pg_temp.u(202)), 'the checkout check reports Dallas closed');
select throws_ok($$select public.prepare_checkout(pg_temp.u(202))$$, 'New bookings are paused in this area.', 'an unpaid checkout cannot start after shutdown');
select throws_ok($$select public.create_customer_request(pg_temp.u(204), pg_temp.request('Dallas, 75201', 'Dallas, 75202'))$$, 'Pickuply is not taking requests in that area yet.', 'new requests stop after shutdown');
select pg_temp.clear_auth();
select ok(public.market_accepts_paid_bookings(pg_temp.ga()), 'Georgia is unaffected by the Dallas shutdown');

insert into public.proof_rules (service, pickup_min, pickup_max, dropoff_min, dropoff_max) values ('delivery', 1, 5, 1, 5)
on conflict (service) do update set pickup_min = 1, dropoff_min = 1;
select set_config('pickuply.record_proof', 'yes', true);
insert into public.job_photos (job_id, stage, storage_path, uploaded_by) values
  (pg_temp.u(200), 'pickup', pg_temp.u(200) || '/pickup/' || pg_temp.u(900) || '.jpg', pg_temp.u(11)),
  (pg_temp.u(200), 'dropoff', pg_temp.u(200) || '/dropoff/' || pg_temp.u(901) || '.jpg', pg_temp.u(11));
select set_config('pickuply.record_proof', '', true);
select pg_temp.as_user(11);
select lives_ok($$select public.advance_job(pg_temp.u(200), s) from unnest(array['en_route', 'arrived', 'item_check', 'at_dropoff', 'delivered']) s$$, 'an authorized booking is delivered after shutdown');
select pg_temp.as_user(2);
select lives_ok($$select public.confirm_delivery(pg_temp.u(200))$$, 'the customer confirms delivery after shutdown');
select pg_temp.clear_auth();
select lives_ok($$select public.record_capture(pg_temp.u(200), (select price_cents from public.jobs where id = pg_temp.u(200)), 'full', 180)$$, 'capture works after shutdown');
select public.post_driver_earnings(pg_temp.u(200), now());
select is((select amount_cents from public.ledger_entries where job_id = pg_temp.u(200)), 4250, 'driver earnings post after shutdown');
select pg_temp.as_user(2);
select lives_ok($$select public.begin_tip(pg_temp.u(200), 500)$$, 'tipping works after shutdown');
select lives_ok($$select public.create_support_ticket('Test', 'Person', 'm2@example.com', 'booking', 'A question about my delivery.', '', pg_temp.u(200))$$, 'support works after shutdown');
select lives_ok($$select public.file_job_report(pg_temp.u(201), 'late', 'The driver has not started', 'note')$$, 'a dispute can be filed after shutdown');
select pg_temp.as_user(1);
select lives_ok($$select public.begin_refund(pg_temp.u(200), 500, 'partial refund')$$, 'a refund starts after shutdown');
select pg_temp.clear_auth();
select lives_ok($$select public.apply_refund((select id from public.refund_requests where job_id = pg_temp.u(200)), 're_dfw200', true)$$, 'a refund settles after shutdown');
select pg_temp.as_user(1);
select lives_ok($$select public.record_external_payment((select id from public.ledger_entries where job_id = pg_temp.u(200)), 'cash', 'outside-200', 'paid by hand')$$, 'a payout is recorded after shutdown');
select pg_temp.clear_auth();
select is((select status::text from public.jobs where id = pg_temp.u(201)), 'disputed', 'the dispute is in effect');

select * from finish();
rollback;
