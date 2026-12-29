-- Fixtures for `node scripts/isolated-db.mjs rehearse`. Isolated local database only.
begin;
create schema rehearsal;
create or replace function rehearsal.u(n int) returns uuid language sql immutable as
$$ select ('c1850000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;

create or replace function rehearsal.as_user(n int) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', rehearsal.u(n)::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', rehearsal.u(n)::text, 'role', 'authenticated')::text, true);
end;
$$;
create or replace function rehearsal.clear_auth() returns void language plpgsql as $$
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

create or replace function rehearsal.make_user(n int, user_role text default 'customer') returns void language plpgsql as $$
begin
  insert into auth.users (
    instance_id, id, aud, role, email, phone, encrypted_password, email_confirmed_at, phone_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
  ) values (
    '00000000-0000-0000-0000-000000000000', rehearsal.u(n), 'authenticated', 'authenticated',
    'm' || n || '@pickuply.test', '+1555185' || lpad(n::text, 4, '0'), 'test-hash', now(), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
    rehearsal.u(n)::text, '', n || '-email-185', n || '-recovery-185'
  );
  update public.profiles
  set role = user_role::public.profile_role, first_name = 'Test', last_name = 'Person',
      full_name = 'Test Person', phone = '+1555185' || lpad(n::text, 4, '0')
  where id = rehearsal.u(n);
end;
$$;

create or replace function rehearsal.make_driver(n int, zip text, driver_state text default 'active') returns void language plpgsql as $$
begin
  perform rehearsal.make_user(n, case when driver_state in ('active', 'approved_new') then 'driver' else 'customer' end);
  insert into public.drivers (profile_id, status, zone_id, home_zip, service_level, services, is_online,
    license_url, license_expires, insurance_url, insurance_expires)
  values (rehearsal.u(n), driver_state::public.driver_status,
    case when zip like '75%' then null else (select id from public.zones where slug = 'west_metro') end,
    zip, 'full', array['delivery', 'junk']::public.job_service[], driver_state = 'active',
    rehearsal.u(n) || '/license.jpg', current_date + 400, rehearsal.u(n) || '/insurance.jpg', current_date + 300);
  insert into public.vehicles (driver_id, type, approved) values (rehearsal.u(n), 'pickup', true);
  insert into public.driver_feed_filters (profile_id, cities, radius_miles) values (rehearsal.u(n), array['Dallas'], 25);
end;
$$;

create or replace function rehearsal.make_job(n int, customer int, pickup text, dropoff text default null)
returns void language sql as $$
  insert into public.jobs (id, customer_id, service, status, pickup_area, dropoff_area, description,
    pieces, size, item_value_cents, stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents)
  values (rehearsal.u(n), rehearsal.u(customer), 'delivery', 'open', pickup, dropoff, 'couch',
    1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000);
$$;

create or replace function rehearsal.sees(driver int, job int) returns boolean language plpgsql as $$
declare found_it boolean;
begin
  perform rehearsal.as_user(driver);
  found_it := exists (select 1 from public.driver_browse_jobs() f where f.id = rehearsal.u(job));
  perform rehearsal.clear_auth();
  return found_it;
end;
$$;
create or replace function rehearsal.eligible(driver int, job int) returns boolean language plpgsql as $$
declare ok boolean;
begin
  perform rehearsal.as_user(driver);
  ok := public.driver_is_eligible_for_job(rehearsal.u(job));
  perform rehearsal.clear_auth();
  return ok;
end;
$$;
-- Every pre-existing row in every pre-existing table, ignoring the new columns.
create table rehearsal.tables as select tablename::text as name from pg_tables where schemaname = 'public' and tablename <> 'audit_log';
create function rehearsal.fingerprint() returns text language sql as $$
  select md5(string_agg(name || ':' || coalesce((xpath('/row/h/text()', query_to_xml(format(
    $q$select md5(string_agg(r, ',' order by r)) h from (select (to_jsonb(t) - array['market_id','market_review_needed','home_market_id','location_review_needed','campaign_market_id'])::text r from public.%I t) x$q$,
    name), false, true, '')))[1]::text, ''), ',' order by name))
  from rehearsal.tables
$$;
create function rehearsal.market_state() returns text language plpgsql as $$
begin
  return (select md5(concat_ws('|',
    (select jsonb_agg(to_jsonb(x) order by id) from public.markets x),
    (select jsonb_agg(to_jsonb(x) order by zip) from public.market_zips x),
    (select jsonb_agg(to_jsonb(x) order by driver_id, market_id) from public.driver_markets x),
    (select jsonb_agg(row(id, market_id, market_review_needed)::text order by id) from public.jobs),
    (select jsonb_agg(row(profile_id, home_market_id, location_review_needed)::text order by profile_id) from public.drivers))));
end
$$;
select rehearsal.make_user(1, 'admin');
select rehearsal.make_user(2);

-- Records as they can look before markets exist.
select rehearsal.make_driver(10, '30132');
select rehearsal.make_driver(11, null);
select rehearsal.make_driver(12, '99999');
select rehearsal.make_driver(13, '30106', 'pending_review');
select rehearsal.make_driver(14, '30106');
select rehearsal.make_driver(15, '30106', 'paused');
select rehearsal.make_driver(16, '30106', 'removed');
select rehearsal.make_driver(17, '30106', 'approved_new');
select rehearsal.make_driver(18, '30106');
select rehearsal.make_driver(19, null);
update public.drivers set home_zip = '75201' where profile_id = rehearsal.u(19);
update public.profiles set blocked = true where id = rehearsal.u(18);
update public.drivers set is_online = true where profile_id in (rehearsal.u(13), rehearsal.u(15), rehearsal.u(17));
update public.driver_feed_filters set cities = array['Savannah'], radius_miles = null where profile_id = rehearsal.u(17);
select rehearsal.as_user(1);
select public.suspend_account(rehearsal.u(14), 'indefinite', 'missed pickups', null, 'internal');
select rehearsal.clear_auth();

select rehearsal.make_job(100, 2, 'Dallas, 30132');
select rehearsal.make_job(101, 2, 'Dallas, 30132');
select rehearsal.make_job(102, 2, 'Dallas, 30132');
select rehearsal.make_job(103, 2, 'Dallas, 30132');
select rehearsal.make_job(104, 2, 'Dallas, 30132');
insert into public.job_private (job_id, pickup_address, customer_name, customer_phone, customer_email)
values (rehearsal.u(104), '10 Main St, Austell, GA 30106, USA', 'Test Person', '+14045551212', 'buyer@example.com');
update public.jobs set status = 'completed', assigned_driver_id = rehearsal.u(10), payment_status = 'captured',
  price_cents = 5250, driver_pay_cents = 4250, platform_fee_cents = 750, service_fee_cents = 250,
  captured_cents = 5250, customer_confirmed_at = now(), stripe_payment_intent_id = 'pi_hist102'
where id = rehearsal.u(102);
insert into public.job_payments (job_id, payment_intent_id, charge_id, checkout_attempt)
values (rehearsal.u(102), 'pi_hist102', 'ch_hist102', 1);
insert into public.ledger_entries (job_id, driver_id, amount_cents, status, stripe_transfer_id, transfer_status)
values (rehearsal.u(102), rehearsal.u(10), 4250, 'transferred', 'tr_hist102', 'created');
select rehearsal.as_user(2);
select public.begin_tip(rehearsal.u(102), 500);
select rehearsal.clear_auth();
update public.jobs set status = 'assigned', assigned_driver_id = rehearsal.u(11), payment_status = 'awaiting_payment',
  payment_due_at = now() + interval '30 minutes',
  price_cents = 5250, driver_pay_cents = 4250, platform_fee_cents = 750, service_fee_cents = 250
where id = rehearsal.u(103);

-- What each driver could do before the migrations.
create table rehearsal.access_before as
select n, rehearsal.sees(n, 100) as sees, rehearsal.eligible(n, 100) as eligible from generate_series(10, 19) n;
update public.jobs set pickup_area='Dallas' where id in (rehearsal.u(101), rehearsal.u(103));
update public.jobs set pickup_area='Austell' where id = rehearsal.u(104);
create table rehearsal.before_state as select rehearsal.fingerprint() f;
commit;
