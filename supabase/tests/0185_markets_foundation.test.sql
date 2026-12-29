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

-- Seed
select is((select row(recruitment_open, requests_open, paid_bookings_open, timezone)::text from public.markets where id = pg_temp.ga()),
  '(t,t,t,America/New_York)', 'Georgia is seeded open on Eastern time');
select is((select row(recruitment_open, requests_open, paid_bookings_open, timezone)::text from public.markets where id = pg_temp.dfw()),
  '(f,f,f,America/Chicago)', 'Dallas is seeded closed on Central time');
select is((select count(*)::int from public.market_zips z join public.ga_zip_centroids c using (zip, city, lat, lng) where z.market_id = pg_temp.ga()),
  952, 'all 952 Georgia ZIPs are copied unchanged');
select is(public.market_id_for_zip('30132'), pg_temp.ga(), 'Dallas, Georgia stays in Georgia');
select is(public.market_id_for_zip('75201'), pg_temp.dfw(), '75201 belongs to Dallas');
select is((select count(*)::int from public.market_zips where zip in ('76102', '76010', '75024', '75034')), 0,
  'Fort Worth, Arlington, Plano, and Frisco are outside the first boundary');
select ok((select bool_and(relrowsecurity) from pg_class where oid in (
  'public.markets'::regclass, 'public.market_zips'::regclass, 'public.market_settings'::regclass,
  'public.driver_markets'::regclass, 'public.market_compliance_clearances'::regclass,
  'public.market_document_requirements'::regclass, 'public.driver_market_credentials'::regclass,
  'public.driver_market_history'::regclass)), 'every market table has row level security');
select is((select count(*)::int from public.market_compliance_clearances), 0, 'no clearance was invented for Georgia');
select is((select count(*)::int from public.audit_log where action = 'legacy_market_transition'), 1, 'the Georgia transition is audited');
select ok(public.market_accepts_paid_bookings(pg_temp.ga()), 'Georgia accepts paid bookings');
select ok(not public.market_accepts_paid_bookings(pg_temp.dfw()), 'Dallas does not accept paid bookings');

-- Georgia behavior with the seed
select pg_temp.make_user(3);
select pg_temp.as_user(3);
set local role authenticated;
select lives_ok($$select public.submit_quick_application(pg_temp.application(3, '30106'))$$, 'Georgia recruitment works');
reset role;
select pg_temp.clear_auth();
select is((select status::text from public.drivers where profile_id = pg_temp.u(3)), 'pending_review', 'a Georgia applicant still waits for review');
select is(pg_temp.member(3, pg_temp.ga()), 'follows_account', 'a Georgia applicant joins Georgia');
select ok((select zone_id is not null from public.drivers where profile_id = pg_temp.u(3)), 'a Georgia applicant still gets a zone');

select pg_temp.as_user(2);
set local role authenticated;
select lives_ok($$select public.create_customer_request(pg_temp.u(100), pg_temp.request('Austell, 30106', 'Smyrna, 30080'))$$, 'a Georgia customer request works');
select throws_ok($$select public.create_customer_request(pg_temp.u(101), pg_temp.request('Austell', 'Smyrna, 30080'))$$,
  'P0001', 'Enter a pickup ZIP code so we can find your service area.', 'a request without a pickup ZIP is refused');
select throws_ok($$select public.create_customer_request(pg_temp.u(101), pg_temp.request('Nowhere, 99999', 'Smyrna, 30080'))$$,
  'P0001', 'Pickuply currently serves Georgia ZIP codes only.', 'an unsupported ZIP is refused with the wording the current app knows');
select throws_ok($$select public.create_customer_request(pg_temp.u(101), pg_temp.request('Dallas, 75201', 'Dallas, 75202'))$$,
  'P0001', 'Pickuply is not taking requests in that area yet.', 'a Dallas request is refused while closed');
select throws_ok($$select public.create_customer_request(pg_temp.u(101), pg_temp.request('Austell, 30106', 'Dallas, 75202'))$$,
  'P0001', 'Pickup and drop-off must be in the same service area.', 'a cross-market drop-off is refused');
select throws_ok($$select public.create_customer_request(pg_temp.u(101), pg_temp.request('Austell, 30106', 'Smyrna'))$$,
  'P0001', 'Enter a drop-off ZIP code so we can check your service area.', 'a drop-off without a ZIP is refused');
select throws_ok($$select public.create_customer_request(pg_temp.u(101), pg_temp.request('Austell, 30106', 'Smyrna, 30080') || jsonb_build_object('market_id', pg_temp.dfw()))$$,
  'P0001', 'unexpected field', 'the request function refuses a supplied market');
select throws_ok($$select public.create_customer_request(pg_temp.u(101), pg_temp.request('Austell, 30106', 'Smyrna, 30080') || '{"pickup_address":"10 Main St, Dallas, TX 75201"}')$$,
  'P0001', 'the market does not match the pickup ZIP', 'a street address in another market is refused');
select throws_ok($$select pg_temp.make_job(101, 2, 'Austell, 30106', null, pg_temp.dfw())$$,
  'P0001', 'the market does not match the pickup ZIP', 'a direct insert cannot pick another market');
select throws_ok($$select pg_temp.make_job(101, 2, 'Austell')$$,
  'P0001', 'Enter a pickup ZIP code so we can find your service area.', 'a direct insert without a ZIP is refused');
reset role;
select pg_temp.as_user(1);
set local role authenticated;
select throws_ok($$select pg_temp.make_job(101, 2, 'Austell')$$,
  'P0001', 'Enter a pickup ZIP code so we can find your service area.', 'an admin insert without a ZIP is refused');
select throws_ok($$update public.jobs set market_id = null where id = pg_temp.u(100)$$,
  'P0001', 'the market on a saved job cannot change', 'a saved market cannot be cleared');
select throws_ok($$update public.jobs set pickup_area = 'Dallas, 75201' where id = pg_temp.u(100)$$,
  'P0001', 'the market on a saved job cannot change', 'a saved job cannot move to another market');
reset role;
select pg_temp.clear_auth();
set local role service_role;
select throws_ok($$select pg_temp.make_job(101, 2, 'Austell')$$,
  'P0001', 'Enter a pickup ZIP code so we can find your service area.', 'a service role insert without a ZIP is refused');
reset role;
select is((select market_id from public.jobs where id = pg_temp.u(100)), pg_temp.ga(), 'the request is stamped with Georgia');

select pg_temp.make_driver(4, '30106');
select pg_temp.as_user(4);
select public.submit_offer(pg_temp.u(100), 'accept', null, '');
select pg_temp.clear_auth();
select pg_temp.as_user(2);
select public.choose_offer((select id from public.job_offers where job_id = pg_temp.u(100)));
select ok(public.job_accepts_new_payment(pg_temp.u(100)), 'the checkout check allows Georgia');
select ok((public.prepare_checkout(pg_temp.u(100)) ->> 'amount_cents')::int > 5000, 'Georgia checkout starts');
select pg_temp.clear_auth();
select ok((select body like '% ET%' from public.notifications where job_id = pg_temp.u(100) and kind = 'payment_needed'),
  'the Georgia payment deadline still says ET');

-- Unauthorized access
select pg_temp.as_user(2);
select throws_ok($$select public.set_market_activation(pg_temp.dfw(), true, false, false)$$, 'P0001', 'only an admin can change market activation', 'a customer cannot open a market');
select throws_ok($$select public.record_market_clearance(pg_temp.dfw(), 'approved', 'approved', 'abc', 'abc', null, 'trying to sneak in')$$, 'P0001', 'only an admin can record market clearance', 'a customer cannot record clearance');
select throws_ok($$select public.review_driver_market(pg_temp.u(4), pg_temp.dfw(), 'approved', null)$$, 'P0001', 'only an admin can review a driver for a market', 'a customer cannot approve a driver');
select throws_ok($$select public.admin_market_summary()$$, 'P0001', 'admin required', 'a customer cannot read market totals');
set local role authenticated;
select throws_ok($$update public.markets set requests_open = true$$, '42501', null, 'customers cannot write markets');
select is((select count(*)::int from public.driver_markets), 0, 'customers cannot see driver memberships');
select throws_ok($$select public.backfill_legacy_market()$$, '42501', null, 'customers cannot run the backfill');
reset role;
select pg_temp.as_user(1);
set local role authenticated;
select throws_ok($$update public.markets set paid_bookings_open = true$$, '42501', null, 'admins cannot write markets directly');
select throws_ok($$insert into public.market_compliance_clearances (market_id) values (pg_temp.dfw())$$, '42501', null, 'admins cannot write clearance directly');
reset role;
select pg_temp.clear_auth();
set local role service_role;
select throws_ok($$update public.markets set paid_bookings_open = true$$, '42501', null, 'the service role cannot write markets');
reset role;
select pg_temp.make_user(5, 'admin');
update public.profiles set is_test = true where id = pg_temp.u(5);
select pg_temp.as_user(5);
select throws_ok($$select public.set_market_activation(pg_temp.dfw(), true, false, false)$$, 'P0001', 'test accounts cannot change Pickuply settings', 'a test admin cannot open a market');
select throws_ok($$select public.record_market_clearance(pg_temp.dfw(), 'approved', 'approved', 'abc', 'abc', null, 'trying to sneak in')$$, 'P0001', 'test accounts cannot change Pickuply settings', 'a test admin cannot record clearance');
select pg_temp.clear_auth();

-- Release lock
select ok((select activation_locked from public.markets where id = pg_temp.dfw()), 'Dallas is seeded locked');
select ok(not (select activation_locked from public.markets where id = pg_temp.ga()), 'Georgia is not locked');
select pg_temp.as_user(1);
set local role authenticated;
select throws_ok($$select public.set_market_activation(pg_temp.dfw(), true, false, false)$$, 'P0001', 'this market is locked until the owner approves opening it', 'an admin cannot open recruitment while locked');
select throws_ok($$select public.set_market_activation(pg_temp.dfw(), false, true, false)$$, 'P0001', 'this market is locked until the owner approves opening it', 'an admin cannot open requests while locked');
select throws_ok($$select public.set_market_activation(pg_temp.dfw(), false, false, true)$$, 'P0001', 'this market is locked until the owner approves opening it', 'an admin cannot open paid bookings while locked');
select throws_ok($$select public.set_market_activation_lock('dallas-fort-worth', false, 'trying to unlock')$$, '42501', null, 'an admin cannot unlock a market');
reset role;
select pg_temp.clear_auth();
set local role service_role;
select throws_ok($$select public.set_market_activation_lock('dallas-fort-worth', false, 'trying to unlock')$$, '42501', null, 'the service role cannot unlock a market');
reset role;
select throws_ok($$update public.markets set recruitment_open = true where id = pg_temp.dfw()$$, '23514', null, 'the table refuses activation while locked');
select throws_ok($$select public.set_market_activation_lock('dallas-fort-worth', false, '')$$, 'P0001', 'record who approved this change and why', 'unlocking needs a reason');
select public.set_market_activation_lock('dallas-fort-worth', false, 'Local test fixture only');
select is((select row(recruitment_open, requests_open, paid_bookings_open)::text from public.markets where id = pg_temp.dfw()), '(f,f,f)', 'unlocking opens nothing');
select is((select count(*)::int from public.audit_log where action = 'set_market_activation_lock'), 1, 'unlocking is audited');

-- Launch stages are authorized so the clearance gate is what these checks test.
select public.set_market_stage_authorization('dallas-fort-worth', s, true, 'Local test fixture only') from unnest(array['customer_requests', 'paid_bookings']) s;

-- Compliance gate
select throws_ok($$update public.markets set paid_bookings_open = true where id = pg_temp.dfw()$$, 'P0001', 'paid bookings need recorded legal and insurance clearance', 'the table itself refuses paid bookings without clearance');
select throws_ok($$update public.markets set legacy_operating = true, legacy_compliance_exempt = true where id = pg_temp.dfw()$$, 'P0001', 'market identity cannot change', 'Dallas cannot take the legacy exemption');
select throws_ok($$insert into public.markets (slug, name, state_code, timezone, timezone_label, paid_bookings_open, places_south, places_west, places_north, places_east) values ('houston', 'Houston', 'TX', 'America/Chicago', 'CT', true, 29, -96, 30, -95)$$,
  'P0001', 'paid bookings need recorded legal and insurance clearance', 'a future market cannot be created with paid bookings on');
select pg_temp.as_user(1);
select throws_ok($$select public.set_market_activation(pg_temp.dfw(), false, false, true)$$, 'P0001', 'paid bookings need recorded legal and insurance clearance', 'an admin cannot open paid bookings without clearance');
select throws_ok($$select public.record_market_clearance(pg_temp.dfw(), 'approved', 'approved', '', 'POL-1', null, 'reviewed by counsel')$$, 'P0001', 'add the legal review document reference', 'approval needs a legal document');
select throws_ok($$select public.record_market_clearance(pg_temp.dfw(), 'approved', 'approved', 'LEG-1', '', null, 'reviewed by counsel')$$, 'P0001', 'add the insurance document reference', 'approval needs an insurance document');
select public.record_market_clearance(pg_temp.dfw(), 'approved', 'pending', 'LEG-1', null, null, 'legal done, insurance open');
select throws_ok($$select public.set_market_activation(pg_temp.dfw(), false, false, true)$$, 'P0001', 'paid bookings need recorded legal and insurance clearance', 'legal approval alone is not enough');
select lives_ok($$select public.set_market_activation(pg_temp.dfw(), true, false, false)$$, 'recruitment opens on its own');
select is((select row(recruitment_open, requests_open, paid_bookings_open)::text from public.markets where id = pg_temp.dfw()), '(t,f,f)', 'the other flags stay off');
select pg_temp.clear_auth();
select pg_temp.clear_market(pg_temp.dfw());
select ok((select reviewed_by = pg_temp.u(1) and approved_at is not null from public.market_compliance_clearances order by seq desc limit 1), 'clearance records the reviewer and date');
select pg_temp.as_user(1);
select lives_ok($$select public.set_market_activation(pg_temp.dfw(), true, true, true)$$, 'paid bookings open after clearance');
select pg_temp.clear_auth();
update public.market_compliance_clearances set expires_at = now() - interval '1 minute' where market_id = pg_temp.dfw();
select ok(not public.market_accepts_paid_bookings(pg_temp.dfw()), 'expired clearance stops new paid bookings');
select pg_temp.clear_market(pg_temp.dfw());
select ok(public.market_accepts_paid_bookings(pg_temp.dfw()), 'renewed clearance restores them');
select pg_temp.as_user(1);
select public.revoke_market_clearance(pg_temp.dfw(), 'policy cancelled');
select ok(not (select paid_bookings_open from public.markets where id = pg_temp.dfw()), 'revoking clearance closes paid bookings');
select is((select count(*)::int from public.audit_log where action = 'revoke_market_clearance'), 1, 'revocation is audited');

-- Legacy transition
select throws_ok($$select public.end_legacy_market_transition(pg_temp.ga(), 'moving over')$$, 'P0001', 'record legal and insurance clearance before ending the legacy transition', 'Georgia cannot lose its transition early');
select pg_temp.clear_auth();
select pg_temp.clear_market(pg_temp.ga());
select pg_temp.as_user(1);
select lives_ok($$select public.end_legacy_market_transition(pg_temp.ga(), 'moving over')$$, 'Georgia can move onto the clearance gate');
select ok(public.market_accepts_paid_bookings(pg_temp.ga()), 'Georgia keeps taking bookings through the move');
select pg_temp.clear_auth();
select throws_ok($$update public.markets set legacy_compliance_exempt = true where id = pg_temp.ga()$$, 'P0001', 'the legacy transition cannot be turned back on', 'the exemption cannot return');

select pg_temp.as_user(1);
select lives_ok($$select public.add_market_zip(pg_temp.dfw(), '76102', 'Fort Worth', 32.75, -97.33)$$, 'a later ZIP can be added by configuration');
select throws_ok($$select public.add_market_zip(pg_temp.dfw(), '30132', 'Dallas', 33.9, -84.8)$$, 'P0001', 'that ZIP code already belongs to a market', 'a Georgia ZIP cannot be taken');
select is((select zip_count from public.admin_market_summary() where market_id = pg_temp.ga()), 952, 'the admin summary counts Georgia ZIPs');

select pg_temp.clear_auth();
select public.set_market_activation_lock('dallas-fort-worth', true, 'Local test fixture only');
select is((select row(recruitment_open, requests_open, paid_bookings_open)::text from public.markets where id = pg_temp.dfw()), '(f,f,f)', 'locking again closes the market');

select * from finish();
rollback;
