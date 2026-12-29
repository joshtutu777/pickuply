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

create function pg_temp.visit(n int, campaign text, meta text default null, consent text default 'granted') returns void language sql as $$
  select public.record_lead_activity(pg_temp.u(n), 'landing_viewed', null, consent, '/', 'facebook.com',
    'facebook', 'paid', campaign, 'video', null, 'click1', meta, '22', '33');
$$;
create function pg_temp.tagged(n int) returns uuid language sql as
$$ select campaign_market_id from public.lead_visits where session_id = pg_temp.u(n) $$;
create function pg_temp.totals(market uuid) returns text language plpgsql as $$
declare result text;
begin
  perform pg_temp.as_user(1);
  select row(campaign_loads, campaign_visits, applications, campaign_applications, approved, campaign_approved)::text
    into result from public.admin_recruitment_summary() where market_id = market;
  perform pg_temp.clear_auth();
  return result;
end;
$$;

delete from public.landing_load_counts;
delete from public.lead_visits;
select pg_temp.make_user(1, 'admin');
select pg_temp.make_user(2);
select pg_temp.make_user(3);
select pg_temp.make_user(4);
select pg_temp.make_user(5);

select is(public.campaign_market('dfw_120249404455460408'), pg_temp.dfw(), 'a dfw campaign tag selects Dallas');
select is(public.campaign_market('DFW-drivers'), pg_temp.dfw(), 'the tag ignores case');
select is(public.campaign_market('ga_drivers'), pg_temp.ga(), 'a ga campaign tag selects Georgia');
select is(public.campaign_market('120249404455460408'), null, 'existing numeric campaigns stay untagged');
select is(public.campaign_market('garage_sale'), null, 'a longer word is not a tag');

set local role anon;
select pg_temp.visit(50, 'dfw_900', '900');
select pg_temp.visit(51, '120249404455460408', '120249404455460408');
select pg_temp.visit(52, 'ga_spring');
select pg_temp.visit(53, 'dfw_900', '900', 'denied');
select lives_ok($$select public.record_landing_load('/', 'facebook', 'dfw_900')$$, 'a tagged campaign fits the landing count');
select public.record_landing_load('/', 'facebook', 'dfw_900');
select public.record_landing_load('/', 'facebook', '120249404455460408');
select throws_ok($$select public.attach_driver_attribution(pg_temp.u(50))$$, '42501', null, 'visitors cannot attach attribution');
reset role;

select is(pg_temp.tagged(50), pg_temp.dfw(), 'a tagged visit is stored with Dallas');
select is((select row(first_utm_campaign, utm_source, meta_campaign_id, meta_adset_id, meta_ad_id, fbclid)::text
  from public.lead_visits where session_id = pg_temp.u(50)), '(dfw_900,facebook,900,22,33,click1)', 'UTM and Meta values are unchanged');
select is(pg_temp.tagged(51), null, 'an untagged visit has no campaign market');
select is((select count(*)::int from public.lead_visits where session_id = pg_temp.u(53)), 0, 'refused consent stores nothing');
select pg_temp.visit(50, 'ga_later');
select is(pg_temp.tagged(50), pg_temp.dfw(), 'the first tagged campaign stays');
select pg_temp.visit(54, 'spring');
select pg_temp.visit(54, 'dfw_901', '901');
select is(pg_temp.tagged(54), pg_temp.dfw(), 'a later tagged campaign fills an untagged visit');

select public.set_market_activation_lock('dallas-fort-worth', false, 'Local test fixture only');
select pg_temp.as_user(1);
select public.set_market_activation(pg_temp.dfw(), true, false, false);
select pg_temp.clear_auth();

select pg_temp.as_user(2);
set local role authenticated;
select public.attach_driver_attribution(pg_temp.u(50));
select public.submit_quick_application(pg_temp.application(2, '75201'));
select public.attach_driver_attribution(pg_temp.u(50));
select public.attach_driver_attribution(pg_temp.u(52));
select is((select count(*)::int from public.driver_attribution), 0, 'applicants cannot read attribution');
select throws_ok($$select * from public.admin_recruitment_summary()$$, 'P0001', 'admin required', 'applicants cannot read totals');
reset role;
select pg_temp.clear_auth();
select is((select row(campaign_market_id = pg_temp.dfw(), utm_campaign, meta_campaign_id, landing_path)::text
  from public.driver_attribution where driver_id = pg_temp.u(2)), '(t,dfw_900,900,/)', 'the first campaign stays on the application');

select pg_temp.as_user(3);
select public.submit_quick_application(pg_temp.application(3, '30106'));
select public.attach_driver_attribution(pg_temp.u(53));
select pg_temp.clear_auth();
select is((select count(*)::int from public.driver_attribution where driver_id = pg_temp.u(3)), 0, 'no consent means no driver attribution');

select pg_temp.as_user(4);
select public.submit_quick_application(pg_temp.application(4, '30106'));
select public.attach_driver_attribution(pg_temp.u(52));
select pg_temp.clear_auth();

select pg_temp.make_driver(6, '30106');
select pg_temp.as_user(6);
select public.attach_driver_attribution(pg_temp.u(50));
select pg_temp.clear_auth();
select is((select count(*)::int from public.driver_attribution where driver_id = pg_temp.u(6)), 0, 'an established driver cannot add attribution later');

select pg_temp.as_user(5);
select public.submit_quick_application(pg_temp.application(5, '75060'));
select public.attach_driver_attribution(pg_temp.u(54));
select public.create_customer_request(pg_temp.u(100), pg_temp.request('Austell, 30106', 'Smyrna, 30080'));
select public.attach_job_attribution(pg_temp.u(100), pg_temp.u(50));
select pg_temp.clear_auth();
select is((select utm_campaign from public.driver_attribution where driver_id = pg_temp.u(5)), 'dfw_901', 'the copied campaign matches its market');
select is((select campaign_market_id from public.job_attribution where job_id = pg_temp.u(100)), pg_temp.dfw(), 'a request keeps the campaign market');
select is((select market_id from public.jobs where id = pg_temp.u(100)), pg_temp.ga(), 'the campaign market does not change the job market');

select is(pg_temp.totals(pg_temp.dfw()), '(2,2,2,2,0,0)', 'Dallas traffic and applications are counted');
select is(pg_temp.totals(pg_temp.ga()), '(0,1,3,1,1,0)', 'Georgia is counted separately');

update public.drivers set insurance_url = profile_id || '/insurance.jpg', insurance_expires = current_date + 300 where profile_id = pg_temp.u(2);
select pg_temp.credentials(2, pg_temp.dfw());
select public.set_market_stage_authorization('dallas-fort-worth', 'driver_approval', true, 'Local test fixture only');
select pg_temp.as_user(1);
select public.review_driver(pg_temp.u(2), 'approve_active', 'ok', true);
select pg_temp.clear_auth();
select is(pg_temp.totals(pg_temp.dfw()), '(2,2,2,2,1,1)', 'an approved Dallas driver is counted');

select pg_temp.as_user(1);
set local role authenticated;
select is((select count(*)::int from public.driver_attribution), 3, 'an admin can read driver attribution');
reset role;

select * from finish();
rollback;
