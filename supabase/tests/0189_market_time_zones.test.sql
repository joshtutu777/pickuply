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

-- zone, standard offset in hours, DST days
create temp table zones (tz text, std int, label text);
insert into zones values ('America/New_York', 5, 'ET'), ('America/Chicago', 6, 'CT');
create temp table dst (spring date, fall date);
insert into dst values ('2026-03-08', '2026-11-01'), ('2027-03-14', '2027-11-07');
create temp table cases as select * from zones cross join dst;
create function pg_temp.utc(day date, hours int) returns timestamptz language sql immutable as
$$ select (day::timestamp + make_interval(hours => hours)) at time zone 'UTC' $$;

select is(public.pickup_instant_in_zone((spring - 1)::text, '12:00', tz), pg_temp.utc(spring - 1, 12 + std), tz || ' noon before ' || spring) from cases;
select is(public.pickup_instant_in_zone(spring::text, '12:00', tz), pg_temp.utc(spring, 11 + std), tz || ' noon on ' || spring) from cases;
select is(public.pickup_instant_in_zone((fall - 1)::text, '12:00', tz), pg_temp.utc(fall - 1, 11 + std), tz || ' noon before ' || fall) from cases;
select is(public.pickup_instant_in_zone(fall::text, '12:00', tz), pg_temp.utc(fall, 12 + std), tz || ' noon on ' || fall) from cases;
select throws_ok(format('select public.pickup_instant_in_zone(%L, %L, %L)', spring, '02:30', tz), 'That time does not exist in the pickup time zone.', tz || ' refuses 2:30 on ' || spring) from cases;
select is(public.pickup_instant_in_zone(fall::text, '01:30', tz), pg_temp.utc(fall, 1 + std) + interval '30 minutes', tz || ' uses standard time for 1:30 on ' || fall) from cases;
select is(public.pickup_instant_in_zone(spring::text, '03:00', tz) - public.pickup_instant_in_zone(spring::text, '01:00', tz), interval '1 hour', tz || ' 1:00 to 3:00 is one hour on ' || spring) from cases;
select is(public.payment_due_label(pg_temp.utc(spring, 11 + std), tz), to_char(spring, 'Mon DD') || ', 12:00 PM ' || label, tz || ' deadline label on ' || spring) from cases;
select is(public.payment_due_label(pg_temp.utc(fall, 12 + std), tz), to_char(fall, 'Mon DD') || ', 12:00 PM ' || label, tz || ' deadline label on ' || fall) from cases;
select is(public.feed_date_group_in_zone((spring + 1)::text, tz, pg_temp.utc(spring, 22 + std)), 'tomorrow', tz || ' grouping late on ' || spring) from cases;
select is(public.feed_date_group_in_zone((fall + 1)::text, tz, pg_temp.utc(fall, 24 + std)), 'today', tz || ' grouping after ' || fall) from cases;
select ok(public.booking_date_allowed_in_zone(spring::text, tz, pg_temp.utc(spring, 22 + std)) and not public.booking_date_allowed_in_zone(spring::text, tz, pg_temp.utc(spring, 23 + std)), tz || ' booking date cutoff on ' || spring) from cases;
select ok(public.booking_date_allowed_in_zone(fall::text, tz, pg_temp.utc(fall, 23 + std)) and not public.booking_date_allowed_in_zone(fall::text, tz, pg_temp.utc(fall, 24 + std)), tz || ' booking date cutoff on ' || fall) from cases;

-- 04:30 UTC on March 15, 2027 is Monday in Georgia and Sunday in Dallas.
select is(public.feed_date_group_in_zone('2027-03-15', 'America/New_York', '2027-03-15 04:30+00'), 'today', 'Monday has started in Georgia');
select is(public.feed_date_group_in_zone('2027-03-15', 'America/Chicago', '2027-03-15 04:30+00'), 'tomorrow', 'Monday is still tomorrow in Dallas');
select ok(not public.booking_date_allowed_in_zone('2027-03-14', 'America/New_York', '2027-03-15 04:30+00')
  and public.booking_date_allowed_in_zone('2027-03-14', 'America/Chicago', '2027-03-15 04:30+00'), 'Sunday is still bookable only in Dallas');
select is((select count(*)::int from generate_series('2026-01-01'::timestamp, '2027-12-31', '1 day') d
  where public.pickup_instant(d::date::text, '01:30') <> public.pickup_instant_in_zone(d::date::text, '01:30', 'America/New_York')
     or public.feed_date_group(d::date::text) <> public.feed_date_group_in_zone(d::date::text, 'America/New_York')
     or public.booking_date_allowed(d::date::text) <> public.booking_date_allowed_in_zone(d::date::text, 'America/New_York')), 0,
  'Georgia results match the original helpers for 2026 and 2027');

select pg_temp.make_driver(10, '30132');
select pg_temp.make_driver(11, '75201');
select pg_temp.make_user(3);
select pg_temp.credentials(11, pg_temp.dfw());
select pg_temp.clear_market(pg_temp.dfw());
select pg_temp.as_user(1);
select public.review_driver_market(pg_temp.u(11), pg_temp.dfw(), 'approved', null);
select public.set_market_activation(pg_temp.dfw(), true, true, true);
select pg_temp.clear_auth();

create function pg_temp.windows(day date) returns jsonb language sql as $$
  select jsonb_build_object('pickup_availability', 'windows', 'pickup_windows',
    jsonb_build_array(jsonb_build_object('date', day::text, 'start', '11:30', 'end', '13:30')))
$$;
select pg_temp.as_user(2);
select public.create_customer_request(pg_temp.u(100), pg_temp.request('Dallas, 30132', 'Hiram, 30141') || pg_temp.windows(current_date + 2));
select pg_temp.as_user(3);
select public.create_customer_request(pg_temp.u(200), pg_temp.request('Dallas, 75201', 'Dallas, 75202') || pg_temp.windows(current_date + 2));
select pg_temp.clear_auth();
select is((select pickup_timezone from public.jobs where id = pg_temp.u(100)), 'America/New_York', 'a Georgia schedule is saved in Eastern');
select is((select pickup_timezone from public.jobs where id = pg_temp.u(200)), 'America/Chicago', 'a Dallas schedule is saved in Central');
select is((select starts_at from public.job_pickup_windows where job_id = pg_temp.u(200)) - (select starts_at from public.job_pickup_windows where job_id = pg_temp.u(100)), interval '1 hour', 'the same clock time is an hour later in Dallas');
select is((select time_window::text from public.jobs where id = pg_temp.u(200)), 'morning', '11:30 Central is a morning window');
select is(public.job_timezone(pg_temp.u(200)), 'America/Chicago', 'job_timezone follows the market');
select is(public.profile_timezone(pg_temp.u(3)), 'America/Chicago', 'a Dallas customer uses Central');
select is(public.profile_timezone(pg_temp.u(1)), 'America/New_York', 'an unknown profile keeps Eastern');

select pg_temp.as_user(11);
select public.submit_offer(pg_temp.u(200), 'accept', null, '', null, null, (select id from public.job_pickup_windows where job_id = pg_temp.u(200)));
select pg_temp.clear_auth();
select pg_temp.as_user(3);
select public.choose_offer((select id from public.job_offers where job_id = pg_temp.u(200)));
select pg_temp.clear_auth();
select is((select payment_due_at from public.jobs where id = pg_temp.u(200)), now() + make_interval(mins => (select payment_due_minutes from public.platform_settings where id = 1)), 'the payment deadline is a fixed length of time');

-- Quiet hours for promotional texts
update public.platform_settings set sms_enabled = true where id = 1;
insert into public.notification_preferences (profile_id, promotional_sms) values (pg_temp.u(10), true), (pg_temp.u(11), true)
on conflict (profile_id) do update set promotional_sms = true;
select is((select state from public.announcement_sms_state(pg_temp.u(10), 'promotional', '2027-03-14 12:30+00')), 'mocked', '8:30 Eastern is allowed');
select is((select send_after from public.announcement_sms_state(pg_temp.u(11), 'promotional', '2027-03-14 12:30+00')), '2027-03-14 13:00+00'::timestamptz, '7:30 Central waits for 8:00 Central after spring forward');
select is((select send_after from public.announcement_sms_state(pg_temp.u(11), 'promotional', '2027-11-07 03:00+00')), '2027-11-07 14:00+00'::timestamptz, 'a late text waits for 8:00 Central after fall back');
select is((select send_after from public.announcement_sms_state(pg_temp.u(10), 'promotional', '2027-11-07 03:00+00')), '2027-11-07 13:00+00'::timestamptz, 'Georgia still waits for 8:00 Eastern');

select * from finish();
rollback;
