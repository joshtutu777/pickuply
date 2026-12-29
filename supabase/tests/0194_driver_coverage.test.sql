-- Local Supabase only. Everything here is rolled back.
-- 30096 Duluth GA, 30303 Atlanta GA, 30132 Dallas GA, 75201 Dallas TX, 75060 Irving TX, 75040 Garland TX.
-- Not served: 78701 Austin, 75074 Plano, 76010 Arlington, 37402 Chattanooga TN (just outside Georgia).

begin;
select no_plan();

-- ---------------------------------------------------------------- market setup
-- The only place this test opens Dallas. Adjust here if launch rules change.
-- Needs an admin in pg_temp.u(1). 'recruiting' opens applications.
-- 'open' also authorizes driver approval and opens customer requests.
create function pg_temp.open_dallas(stage text) returns void language plpgsql as $$
declare
  market uuid := (select id from public.markets where slug = 'dallas-fort-worth');
begin
  perform public.set_market_activation_lock('dallas-fort-worth', false, 'Local test fixture only');
  if stage = 'open' then
    perform public.set_market_stage_authorization('dallas-fort-worth', 'driver_approval', true, 'Local test fixture only');
    perform public.set_market_stage_authorization('dallas-fort-worth', 'customer_requests', true, 'Local test fixture only');
  end if;
  perform pg_temp.as_user(1);
  perform public.set_market_activation(market, true, stage = 'open', false);
  perform pg_temp.clear_auth();
end;
$$;

create function pg_temp.u(n int) returns uuid language sql immutable as
$$ select ('c1940000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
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
    'cov' || n || '@pickuply.test', '+1555194' || lpad(n::text, 4, '0'), 'test-hash', now(), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
    pg_temp.u(n)::text, '', n || '-email-194', n || '-recovery-194'
  );
  update public.profiles
  set role = user_role::public.profile_role, first_name = 'Test', last_name = 'Person',
      full_name = 'Test Person', phone = '+1555194' || lpad(n::text, 4, '0')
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

create function pg_temp.approve(driver int, market uuid) returns void language plpgsql as $$
begin
  perform pg_temp.as_user(1);
  perform public.review_driver_market_credential(pg_temp.u(driver), market, 'license', 'approved', current_date + 400, 'checked', null, 'TX');
  perform public.review_driver_market_credential(pg_temp.u(driver), market, 'insurance', 'approved', current_date + 300, 'checked', null, null, true, true);
  perform public.review_driver_market_credential(pg_temp.u(driver), market, 'vehicle', 'approved', null, 'checked');
  perform public.review_driver_market(pg_temp.u(driver), market, 'approved', null);
  perform pg_temp.clear_auth();
end;
$$;
create function pg_temp.review(driver int, market uuid, decision text) returns void language plpgsql as $$
begin
  perform pg_temp.as_user(1);
  perform public.review_driver_market(pg_temp.u(driver), market, decision, 'local test');
  perform pg_temp.clear_auth();
end;
$$;
create function pg_temp.with_coverage(n int, zip text, coverage jsonb) returns jsonb language sql as
$$ select pg_temp.application(n, zip) || jsonb_build_object('coverage', coverage) $$;
create function pg_temp.save(driver int, market uuid, whole boolean, cities text[] default '{}', zips text[] default '{}',
  radius int default null, origin text default null) returns void language plpgsql as $$
begin
  perform pg_temp.as_user(driver);
  perform public.save_market_coverage(market, whole, cities, zips, radius, origin);
  perform pg_temp.clear_auth();
end;
$$;
create function pg_temp.covers(driver int, area text) returns boolean language sql as
$$ select public.coverage_matches(pg_temp.u(driver), area) $$;
create function pg_temp.matched(driver int, job int) returns boolean language plpgsql as $$
declare found_it boolean;
begin
  perform pg_temp.as_user(driver);
  found_it := exists (select 1 from public.driver_matched_feed() f where f.id = pg_temp.u(job));
  perform pg_temp.clear_auth();
  return found_it;
end;
$$;
create function pg_temp.browsable(driver int, job int) returns boolean language plpgsql as $$
declare found_it boolean;
begin
  perform pg_temp.as_user(driver);
  found_it := exists (select 1 from public.driver_georgia_page() f where f.id = pg_temp.u(job));
  perform pg_temp.clear_auth();
  return found_it;
end;
$$;
create function pg_temp.in_feed(driver int, job int) returns boolean language plpgsql as $$
declare found_it boolean;
begin
  perform pg_temp.as_user(driver);
  found_it := exists (select 1 from public.driver_job_feed() f where f.id = pg_temp.u(job));
  perform pg_temp.clear_auth();
  return found_it;
end;
$$;
create function pg_temp.alerted(driver int, job int) returns boolean language sql as $$
  select exists (select 1 from public.notifications where job_id = pg_temp.u(job) and profile_id = pg_temp.u(driver) and kind = 'new_job')
$$;
create function pg_temp.texted(driver int, job int) returns boolean language sql as $$
  select exists (select 1 from public.transactional_job_drivers(pg_temp.u(job)) t where t.profile_id = pg_temp.u(driver))
$$;
create function pg_temp.no_work(driver int, job int) returns boolean language sql as $$
  select not pg_temp.eligible(driver, job) and not pg_temp.alerted(driver, job) and not pg_temp.texted(driver, job)
$$;
create function pg_temp.no_access(driver int, job int) returns boolean language sql as $$
  select not pg_temp.sees(driver, job) and not pg_temp.in_feed(driver, job) and pg_temp.no_work(driver, job)
$$;
create function pg_temp.city_error(market uuid) returns text language sql stable security definer as
$$ select 'Choose a city in ' || public.coverage_area_name(market) || '.' $$;
create function pg_temp.zip_error(market uuid) returns text language sql stable security definer as
$$ select 'Choose a ZIP code in ' || public.coverage_area_name(market) || '.' $$;
create function pg_temp.home_of(driver int) returns uuid language sql as
$$ select home_market_id from public.drivers where profile_id = pg_temp.u(driver) $$;

select pg_temp.make_user(1, 'admin');
select pg_temp.make_user(2);
select pg_temp.make_user(n) from generate_series(20, 29) n;

select is((select count(*)::int from public.market_zips where zip in ('78701', '75074', '76010', '37402')), 0,
  'the unsupported fixture ZIPs are not served');

-- ---------------------------------------------------------------- before Dallas opens
select pg_temp.as_user(20);
set local role authenticated;
select is(public.signup_coverage_area('75201'), null, 'a closed area offers no coverage choices');
select is((public.signup_coverage_area('30132') ->> 'market_id')::uuid, pg_temp.ga(), 'Dallas GA offers Georgia choices');
select throws_ok($$select public.submit_quick_application(pg_temp.application(20, '75201'))$$, 'P0001', null, 'a closed area refuses applications');
reset role;
select pg_temp.clear_auth();

select pg_temp.open_dallas('recruiting');

-- ---------------------------------------------------------------- every Georgia ZIP
select pg_temp.as_user(29);
select is((select count(*)::int from public.ga_zip_centroids c
  where (public.signup_coverage_area(c.zip) ->> 'market_id')::uuid = pg_temp.ga()), 952, 'all 952 Georgia ZIPs recruit for Georgia');
select pg_temp.clear_auth();
select pg_temp.make_driver(14, '30096');
select pg_temp.save(14, pg_temp.ga(), true);
select is((select count(*)::int from public.ga_zip_centroids c where pg_temp.covers(14, c.city || ', ' || c.zip)), 952,
  'whole-Georgia coverage matches all 952 ZIPs');
select pg_temp.make_job(10000 + row_number() over (order by c.zip)::int, 2, c.city || ', ' || c.zip, 'Atlanta, 30303') from public.ga_zip_centroids c;
select is((select count(*)::int from public.jobs where customer_id = pg_temp.u(2) and market_id = pg_temp.ga()), 952,
  'a job in each of the 952 Georgia ZIPs is assigned to Georgia');
delete from public.notifications where job_id in (select id from public.jobs where customer_id = pg_temp.u(2));
delete from public.dispatch_broadcasts where job_id in (select id from public.jobs where customer_id = pg_temp.u(2));
delete from public.jobs where customer_id = pg_temp.u(2);
delete from public.vehicles where driver_id = pg_temp.u(14);
delete from public.driver_feed_filters where profile_id = pg_temp.u(14);
delete from public.drivers where profile_id = pg_temp.u(14);

-- ---------------------------------------------------------------- one registration path
select pg_temp.as_user(20);
set local role authenticated;
select is((public.signup_coverage_area('75201') ->> 'market_id')::uuid, pg_temp.dfw(), 'Dallas TX offers Dallas choices');
select is(public.signup_coverage_area('75201') ->> 'state_code', 'TX', 'the state comes from the ZIP');
select ok(not exists (
  select 1 from jsonb_array_elements(public.signup_coverage_area('75201') -> 'places') p
  where public.market_id_for_zip(p ->> 0) <> pg_temp.dfw()), 'signup choices stay inside that area');
select is(public.signup_coverage_area('78701'), null, 'an unsupported ZIP offers no choices');
select throws_ok(format('select public.submit_quick_application(pg_temp.application(20, %L))', z), 'P0001', null, 'home ZIP ' || z || ' is refused')
from unnest(array['78701', '75074', '76010', '37402', '3030', 'abcde', '303033']) z;
select lives_ok($$select public.submit_quick_application(pg_temp.with_coverage(20, '75201',
  jsonb_build_object('market_id', pg_temp.dfw(), 'whole_market', false, 'cities', '["irving"]'::jsonb, 'zips', '["75040"]'::jsonb, 'radius', null, 'radius_zip', null)))$$,
  'a Dallas applicant applies with preferred coverage');
reset role;
select pg_temp.clear_auth();
select is(pg_temp.home_of(20), pg_temp.dfw(), '75201 is assigned to Dallas');
select is(pg_temp.member(20, pg_temp.dfw()), 'pending', 'the Dallas applicant waits for review');
select is((select cities from public.driver_feed_filters where profile_id = pg_temp.u(20)), array['Irving'], 'preferred coverage is saved');

-- A Dallas campaign and forged market fields cannot move a Georgia applicant.
select public.record_lead_activity(pg_temp.u(90), 'landing_viewed', null, 'granted', '/', 'facebook.com',
  'facebook', 'paid', 'dfw_900', 'video', null, 'click1', '900', '22', '33');
select pg_temp.as_user(21);
select public.submit_quick_application(pg_temp.with_coverage(21, '30132', '{"whole_market": true}')
  || jsonb_build_object('home_city', 'Dallas', 'market_id', pg_temp.dfw(), 'home_market_id', pg_temp.dfw(),
     'campaign_market_id', pg_temp.dfw(), 'utm_campaign', 'dfw_900', 'state', 'TX'));
select public.attach_driver_attribution(pg_temp.u(90));
select pg_temp.clear_auth();
select is((select campaign_market_id from public.driver_attribution where driver_id = pg_temp.u(21)), pg_temp.dfw(), 'the Dallas campaign is recorded');
select is(pg_temp.home_of(21), pg_temp.ga(), '30132 is assigned to Georgia despite campaign and forged fields');
select is(pg_temp.member(21, pg_temp.ga()) || coalesce(pg_temp.member(21, pg_temp.dfw()), ''), 'follows_account', 'the Georgia applicant has only Georgia');
select is(public.coverage_summary(pg_temp.u(21)), 'All of Georgia', 'whole-area coverage is saved at signup');

select pg_temp.as_user(22);
select throws_ok($$select public.submit_quick_application(pg_temp.with_coverage(22, '30303', jsonb_build_object('market_id', pg_temp.dfw(), 'whole_market', true)))$$,
  'The areas you chose don''t match your home ZIP code.', 'signup coverage cannot name another market');
select throws_ok($$select public.submit_quick_application(pg_temp.with_coverage(22, '30303', '{"whole_market": "yes"}'))$$,
  'Check the areas you cover and try again.', 'a malformed whole-area value fails');
select throws_ok($$select public.submit_quick_application(pg_temp.with_coverage(22, '30303', '{"whole_market": false, "radius": 5000}'))$$,
  'Check the areas you cover and try again.', 'an oversized radius fails');
select throws_ok($$select public.submit_quick_application(pg_temp.with_coverage(22, '30303', '{"whole_market": false, "zips": "30303"}'))$$,
  'Check the areas you cover and try again.', 'a malformed ZIP list fails');
select throws_ok($$select public.submit_quick_application(pg_temp.with_coverage(22, '30303', '{"whole_market": true, "zips": ["75201"]}'))$$,
  pg_temp.zip_error(pg_temp.ga()), 'a ZIP from another market fails even with whole-area coverage');
select throws_ok($$select public.submit_quick_application(pg_temp.with_coverage(22, '75060', '{"cities": ["Atlanta"]}'))$$,
  'choose a city in your service area', 'the older signup payload cannot add Georgia to a Dallas application');
select lives_ok($$select public.submit_quick_application(pg_temp.with_coverage(22, '30096', '{"cities": ["Duluth"], "zips": [], "radius": 25, "radius_zip": null}'))$$,
  'the previous app can still submit a Georgia application');
select pg_temp.clear_auth();
select is(public.coverage_summary(pg_temp.u(22)), 'Duluth +25 mi', 'the previous payload is stored as before');

-- ---------------------------------------------------------------- existing Georgia coverage
select pg_temp.open_dallas('open');
select pg_temp.make_driver(10, '30303');
select pg_temp.make_driver(11, '75201');
select pg_temp.make_driver(12, '30132');
select pg_temp.make_driver(13, '75060');
select pg_temp.approve(11, pg_temp.dfw());
select pg_temp.approve(13, pg_temp.dfw());

select ok(pg_temp.covers(10, 'Dallas, 30132') and pg_temp.covers(10, 'Duluth, 30096') and not pg_temp.covers(10, 'Savannah, 31401'),
  'existing Georgia cities and radius match as before');
select ok(pg_temp.covers(10, 'Dallas'), 'an older pickup without a ZIP matches as before');
select is(public.coverage_summary(pg_temp.u(10)), 'Dallas +25 mi', 'the existing summary is unchanged');
select ok(not pg_temp.covers(10, 'Dallas, 75201') and not pg_temp.covers(11, 'Dallas, 30132'), 'a shared city name does not cross markets');

-- ---------------------------------------------------------------- the four kinds of coverage
select pg_temp.save(10, pg_temp.ga(), true);
select ok(pg_temp.covers(10, 'Savannah, 31401') and pg_temp.covers(10, 'Duluth, 30096'), 'whole-area coverage matches across Georgia');
select ok(not pg_temp.covers(10, 'Dallas, 75201') and not pg_temp.covers(10, 'Chattanooga, 37402') and not pg_temp.covers(10, 'Austin, 78701'),
  'whole-area coverage stops at the boundary');
select pg_temp.save(10, pg_temp.ga(), false, '{}', '{}', 10);
select ok(pg_temp.covers(10, 'Atlanta, 30303') and not pg_temp.covers(10, 'Duluth, 30096'), 'a radius from home matches nearby pickups only');
select pg_temp.save(10, pg_temp.ga(), false, array['duluth']);
select ok(pg_temp.covers(10, 'Duluth, 30096') and not pg_temp.covers(10, 'Atlanta, 30303'), 'a chosen city matches');
select pg_temp.save(10, pg_temp.ga(), false, '{}', array['30132']);
select ok(pg_temp.covers(10, 'Dallas, 30132') and not pg_temp.covers(10, 'Atlanta, 30303'), 'a chosen ZIP matches');

-- ---------------------------------------------------------------- refusals
select throws_ok($$select pg_temp.save(10, pg_temp.dfw(), true)$$, 'You can''t choose areas there.', 'no coverage in a market the driver is not in');
select throws_ok($$select pg_temp.save(10, null, true)$$, 'You can''t choose areas there.', 'a missing market fails');
select throws_ok($$select pg_temp.save(10, pg_temp.u(999), true)$$, 'You can''t choose areas there.', 'an unknown market fails');
select throws_ok($$select pg_temp.save(10, pg_temp.ga(), null, '{}', array['30303'])$$, 'Choose whether to cover the whole area.', 'a null whole-area flag fails');
select throws_ok($$select pg_temp.save(10, pg_temp.ga(), false)$$, 'Choose at least one area you cover.', 'empty coverage fails');
select throws_ok($$select pg_temp.save(10, pg_temp.ga(), false, '{}', '{}', 1000)$$, 'Choose a radius of 10, 25, 50, or 100 miles.', 'radius choices are fixed');
select throws_ok(format('select pg_temp.save(10, pg_temp.ga(), false, %L)', array['Irving']), pg_temp.city_error(pg_temp.ga()), 'a city in another market fails');
select throws_ok($$select pg_temp.save(10, pg_temp.ga(), false, array['%'])$$, pg_temp.city_error(pg_temp.ga()), 'a wildcard city fails');
select throws_ok($$select pg_temp.save(10, pg_temp.ga(), false, array[null]::text[])$$, pg_temp.city_error(pg_temp.ga()), 'a null city fails');
select throws_ok(format('select pg_temp.save(10, pg_temp.ga(), false, %L, %L)', '{}', array[z]), pg_temp.zip_error(pg_temp.ga()), 'Georgia coverage refuses ' || z)
from unnest(array['75201', '37402', '78701', '3030']) z;
select throws_ok(format('select pg_temp.save(11, pg_temp.dfw(), false, %L, %L)', '{}', array[z]), pg_temp.zip_error(pg_temp.dfw()), 'Dallas coverage refuses ' || z)
from unnest(array['30132', '78701', '75074', '76010']) z;
select throws_ok($$select pg_temp.save(11, pg_temp.dfw(), false, '{}', '{}', 25, '30303')$$, pg_temp.zip_error(pg_temp.dfw()), 'a radius cannot start in another market');

select pg_temp.as_user(11);
select throws_ok($$select public.save_driver_coverage('{}', array['30303'], null, null)$$, 'Enter a ZIP code in your service area.', 'the older save refuses Georgia for a Dallas driver');
select throws_ok($$select public.save_driver_coverage(array['%'], '{}', null, null)$$, 'choose a city in your service area', 'the older save refuses wildcards');
select throws_ok($$select public.save_driver_feed_filters('{}', array['78701'], null, '{}', false)$$, 'Enter a ZIP code in your service area.', 'the oldest save refuses unsupported ZIPs');
select throws_ok($$select public.save_driver_feed_filters(array['Atlanta'], '{}', null, '{}', false)$$, 'choose a city in your service area', 'the oldest save refuses outside cities');
set local role authenticated;
select throws_ok($$insert into public.driver_market_coverage (driver_id, market_id, whole_market) values (pg_temp.u(11), pg_temp.dfw(), true)$$, '42501', null, 'drivers cannot write coverage directly');
select throws_ok($$select public.apply_market_coverage(pg_temp.u(10), pg_temp.ga(), true, '{}', '{}', null, null)$$, '42501', null, 'drivers cannot call the internal writer');
select throws_ok($$select public.market_coverage_match(pg_temp.u(10), 'Atlanta, 30303', true)$$, '42501', null, 'drivers cannot call the matcher');
select throws_ok($$insert into public.driver_feed_filters (profile_id, whole_market) values (pg_temp.u(22), true)$$, '42501', null, 'drivers cannot insert filters directly');
update public.driver_feed_filters set whole_market = true;
reset role;
select pg_temp.clear_auth();
select ok(not (select whole_market from public.driver_feed_filters where profile_id = pg_temp.u(11)), 'drivers cannot update filters directly');
set local role anon;
select throws_ok($$select public.signup_coverage_area('30303')$$, '42501', null, 'visitors cannot load coverage choices');
reset role;

-- ---------------------------------------------------------------- a large radius near another market
-- For this check only, Chattanooga is attached to the other market.
insert into public.market_zips (zip, market_id, city, lat, lng) values ('37402', pg_temp.dfw(), 'Chattanooga', 35.0456, -85.3097);
select pg_temp.save(10, pg_temp.ga(), false, '{}', '{}', 100, '30741');
select ok(pg_temp.covers(10, 'Dalton, 30720') and not pg_temp.covers(10, 'Chattanooga, 37402'), 'a 100-mile radius does not cross into another market');
delete from public.market_zips where zip = '37402';

-- ---------------------------------------------------------------- feeds and alerts
select pg_temp.save(10, pg_temp.ga(), false, '{}', array['30096']);
select pg_temp.save(11, pg_temp.dfw(), true);
select pg_temp.save(12, pg_temp.ga(), true);
select pg_temp.save(13, pg_temp.dfw(), false, '{}', '{}', 10);
select pg_temp.save(20, pg_temp.dfw(), true);
select pg_temp.make_job(100, 2, 'Duluth, 30096');
select pg_temp.make_job(101, 2, 'Atlanta, 30303');
select pg_temp.make_job(200, 2, 'Dallas, 75201');
select pg_temp.make_job(201, 2, 'Garland, 75040');

select ok(pg_temp.matched(10, 100) and not pg_temp.browsable(10, 100), 'a covered job is under Matched for You');
select ok(pg_temp.browsable(10, 101) and not pg_temp.matched(10, 101), 'an uncovered job stays under All Georgia Requests');
select ok(pg_temp.eligible(10, 101), 'eligibility still does not depend on coverage');
select ok(pg_temp.alerted(10, 100) and not pg_temp.alerted(10, 101) and pg_temp.texted(10, 100) and not pg_temp.texted(10, 101), 'alerts follow coverage');
select ok(pg_temp.matched(12, 101) and pg_temp.alerted(12, 101), 'whole-area coverage matches and alerts');
select ok(pg_temp.no_access(12, 200), 'whole-Georgia coverage gives no Dallas access');
select ok(pg_temp.matched(11, 201) and pg_temp.alerted(11, 201) and pg_temp.no_access(11, 100), 'whole-Dallas coverage stays in Dallas');
select ok(pg_temp.matched(13, 200) and pg_temp.browsable(13, 201) and not pg_temp.alerted(13, 201), 'Dallas keeps the same two sections');
select pg_temp.as_user(12);
select throws_ok($$select public.submit_offer(pg_temp.u(200), 'accept', null, '')$$, 'this driver cannot offer on this job', 'coverage does not allow an offer elsewhere');
select pg_temp.as_user(1);
select ok(exists (select 1 from public.drivers_covering_pickup('Garland, 75040', pg_temp.u(201)) c
  where c.profile_id = pg_temp.u(11) and c.summary = 'All of ' || public.coverage_area_name(pg_temp.dfw())), 'admin sees whole-area coverage');
select pg_temp.clear_auth();

-- ---------------------------------------------------------------- applicants
select ok(pg_temp.sees(21, 100) and pg_temp.no_work(21, 100), 'a Georgia applicant can still browse and cannot work');
select ok(pg_temp.no_work(20, 200) and pg_temp.no_access(20, 100), 'a Dallas applicant cannot work and sees no Georgia jobs');
select pg_temp.as_user(20);
select throws_ok($$select public.submit_offer(pg_temp.u(200), 'accept', null, '')$$, 'P0001', null, 'a Dallas applicant cannot offer');
select pg_temp.clear_auth();

-- ---------------------------------------------------------------- changing home ZIP
select pg_temp.as_user(10);
select throws_ok($$select public.save_driver_place('{"line1":"1 Main St","city":"Dallas","zip":"75201"}')$$, 'Pickuply does not serve that ZIP code.', 'a Georgia driver cannot move home into Dallas');
set local role authenticated;
update public.drivers set home_zip = '75201', home_market_id = pg_temp.dfw() where profile_id = pg_temp.u(10);
reset role;
select pg_temp.clear_auth();
select pg_temp.save(10, pg_temp.ga(), false, '{}', '{}', 100);
select is(pg_temp.home_of(10), pg_temp.ga(), 'a direct home ZIP edit keeps the home market');
select pg_temp.make_job(202, 2, 'Dallas, 75201');
select ok(pg_temp.no_access(10, 202) and not pg_temp.covers(10, 'Dallas, 75201'), 'changing the home ZIP grants nothing');
select pg_temp.as_user(11);
select public.save_driver_place('{"line1":"1 Main St","city":"Atlanta","zip":"30303"}');
select pg_temp.clear_auth();
select pg_temp.make_job(102, 2, 'Atlanta, 30303');
select ok(pg_temp.home_of(11) = pg_temp.dfw() and pg_temp.no_access(11, 102), 'moving home to Georgia grants a Dallas driver nothing');

-- ---------------------------------------------------------------- two markets
select pg_temp.as_user(12);
select public.request_driver_market(pg_temp.dfw());
select pg_temp.clear_auth();
select ok(not pg_temp.covers(12, 'Dallas, 75201'), 'whole-Georgia coverage does not spill into a second market');
select throws_ok($$select pg_temp.save(12, pg_temp.dfw(), false, '{}', '{}', 25)$$,
  'Choose a ZIP code in ' || public.coverage_area_name(pg_temp.dfw()) || ' to measure the radius from.', 'a second market needs its own starting ZIP');
select throws_ok($$select pg_temp.save(12, pg_temp.dfw(), false, '{}', array['30132'])$$, pg_temp.zip_error(pg_temp.dfw()), 'each market accepts only its own ZIPs');
select pg_temp.save(12, pg_temp.dfw(), false, array['Dallas'], '{}', 10, '75060');
select pg_temp.make_job(203, 2, 'Dallas, 75201');
select ok(pg_temp.no_access(12, 203), 'a pending second membership gets no access');
select is(public.coverage_summary(pg_temp.u(12)), 'All of Georgia; ' || public.coverage_area_name(pg_temp.dfw()) || ': Dallas +10 mi', 'the summary lists both areas');

select pg_temp.as_user(12);
set local role authenticated;
select is((select array_agg((a ->> 'market_id')::uuid order by n) from jsonb_array_elements(public.my_coverage_areas()) with ordinality x(a, n)),
  array[pg_temp.ga(), pg_temp.dfw()], 'both areas are listed, home first');
select is((select count(*)::int from public.coverage_summaries()), 1, 'a driver reads only their own summary');
select pg_temp.as_user(10);
select is((select count(*)::int from public.driver_market_coverage), 0, 'another driver cannot read that coverage');
select is(jsonb_array_length(public.my_coverage_areas()), 1, 'a Georgia driver manages one area');
reset role;
select pg_temp.clear_auth();

select pg_temp.approve(12, pg_temp.dfw());
select pg_temp.save(12, pg_temp.ga(), false, '{}', array['30096']);
select pg_temp.make_job(204, 2, 'Dallas, 75201');
select pg_temp.make_job(103, 2, 'Dallas, 30132');
select ok(pg_temp.matched(12, 204) and pg_temp.alerted(12, 204) and pg_temp.eligible(12, 204), 'approved second-market coverage works');
select ok(pg_temp.browsable(12, 103) and not pg_temp.alerted(12, 103), 'Dallas TX coverage does not match Dallas GA');

select pg_temp.review(12, pg_temp.dfw(), 'paused');
select pg_temp.make_job(205, 2, 'Dallas, 75201');
select ok(pg_temp.no_access(12, 205) and pg_temp.sees(12, 100), 'a paused membership gets no access there');
select pg_temp.review(12, pg_temp.dfw(), 'removed');
select pg_temp.make_job(206, 2, 'Dallas, 75201');
select ok(pg_temp.no_access(12, 206) and not pg_temp.covers(12, 'Dallas, 75201'), 'a removed membership gets no access there');
select throws_ok($$select pg_temp.save(12, pg_temp.dfw(), true)$$, 'You can''t choose areas there.', 'a removed membership cannot save coverage');
select is(public.coverage_summary(pg_temp.u(12)), '30096', 'a removed area leaves the summary');

-- ---------------------------------------------------------------- suspended account
select pg_temp.as_user(1);
do $$ begin perform public.suspend_account(pg_temp.u(11), 'indefinite', 'local test', null, null); end $$;
select pg_temp.clear_auth();
select pg_temp.make_job(207, 2, 'Dallas, 75201');
select ok(pg_temp.no_access(11, 207), 'a suspended account gets no access or alerts');
select throws_ok($$select pg_temp.save(11, pg_temp.dfw(), true)$$, 'You can''t change your areas right now.', 'a suspended account cannot save coverage');

-- ---------------------------------------------------------------- previous app
select pg_temp.as_user(21);
select public.save_driver_coverage(array['Austell'], '{}', 25, null);
select pg_temp.clear_auth();
select is(public.coverage_summary(pg_temp.u(21)), 'Austell +25 mi', 'a save from the previous app replaces whole-area coverage');

select * from finish();
rollback;
