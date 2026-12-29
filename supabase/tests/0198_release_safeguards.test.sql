-- Local Supabase only. Everything here is rolled back.

begin;
select no_plan();

create function pg_temp.u(n int) returns uuid language sql immutable as
$$ select ('c1990000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.ph(n int) returns text language sql immutable as
$$ select '+1404199' || lpad(n::text, 4, '0') $$;

create function pg_temp.as_user(n int) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.u(n)::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.u(n)::text, 'role', 'authenticated')::text, true);
end;
$$;
create function pg_temp.clear_auth() returns void language plpgsql as $$
declare setting text;
begin
  foreach setting in array array['request.jwt.claim.sub', 'request.jwt.claim.role', 'request.jwt.claims',
    'pickuply.driver_review', 'pickuply.driver_application', 'pickuply.offer_chosen', 'pickuply.admin_assign',
    'pickuply.offer_priced', 'pickuply.admin_pause', 'pickuply.driver_online', 'pickuply.release_phone',
    'pickuply.system_release', 'pickuply.system_payment'] loop
    perform set_config(setting, '', true);
  end loop;
end;
$$;

-- Runs one statement as a signed-in user. Returns 'ok' or the error text.
create function pg_temp.run(who int, statement text) returns text language plpgsql as $$
declare outcome text := 'ok';
begin
  perform pg_temp.as_user(who);
  begin
    set local role authenticated;
    execute statement;
    reset role;
  exception when others then
    outcome := sqlerrm;
  end;
  perform pg_temp.clear_auth();
  return outcome;
end;
$$;

create function pg_temp.make_user(n int, user_role text default 'customer', phone_n int default null) returns void language plpgsql as $$
begin
  insert into auth.users (
    instance_id, id, aud, role, email, phone, encrypted_password, email_confirmed_at, phone_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at, last_sign_in_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
  ) values (
    '00000000-0000-0000-0000-000000000000', pg_temp.u(n), 'authenticated', 'authenticated',
    'p' || n || '@pickuply.test', pg_temp.ph(coalesce(phone_n, n)), 'test-hash', now(), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), now(),
    pg_temp.u(n)::text, '', n || '-email-199', n || '-recovery-199'
  );
  update public.profiles
  set role = user_role::public.profile_role, first_name = 'Test', last_name = 'Person', full_name = 'Test Person'
  where id = pg_temp.u(n);
end;
$$;

create function pg_temp.make_driver(n int, phone_n int default null) returns void language plpgsql as $$
begin
  perform pg_temp.make_user(n, 'driver', phone_n);
  insert into public.drivers (profile_id, status, zone_id, home_zip, service_level, services, is_online,
    license_url, license_expires, insurance_url, insurance_expires)
  values (pg_temp.u(n), 'active', (select id from public.zones where slug = 'west_metro'),
    '30106', 'full', array['delivery']::public.job_service[], true,
    pg_temp.u(n) || '/license.jpg', current_date + 400, pg_temp.u(n) || '/insurance.jpg', current_date + 300);
  insert into public.vehicles (driver_id, type, approved) values (pg_temp.u(n), 'pickup', true);
  insert into public.driver_feed_filters (profile_id, whole_market) values (pg_temp.u(n), true);
end;
$$;

-- Each customer n has one job, 100 + n.
create function pg_temp.make_job(n int) returns void language plpgsql as $$
begin
  perform pg_temp.make_user(n);
  insert into public.jobs (id, customer_id, service, status, pickup_area, description, pieces, size, item_value_cents,
    stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents, zone_id, service_level, required_vehicle)
  values (pg_temp.u(100 + n), pg_temp.u(n), 'delivery', 'open', 'Austell, 30106', 'couch', 1, 'medium', 0,
    0, false, false, 'asap', 'fixed', 5000, (select id from public.zones where slug = 'west_metro'), 'full', 'pickup');
end;
$$;

create function pg_temp.offer(driver int, customer int) returns text language sql as $$
  select pg_temp.run(driver, format('select public.submit_offer(%L, ''accept'', null, '''')', pg_temp.u(100 + customer))) $$;
create function pg_temp.offer_id(driver int, customer int) returns uuid language sql as $$
  select id from public.job_offers where job_id = pg_temp.u(100 + customer) and driver_id = pg_temp.u(driver) $$;
create function pg_temp.offer_state(driver int, customer int) returns text language sql as $$
  select status::text from public.job_offers where id = pg_temp.offer_id(driver, customer) $$;
create function pg_temp.choose(driver int, customer int) returns text language sql as $$
  select pg_temp.run(customer, format('select public.choose_offer(%L)', pg_temp.offer_id(driver, customer))) $$;
create function pg_temp.assign(driver int, customer int) returns text language sql as $$
  select pg_temp.run(1, format('select public.admin_assign_driver(%L, %L)', pg_temp.u(100 + customer), pg_temp.u(driver))) $$;
create function pg_temp.suspend(n int, who int default 1) returns text language sql as $$
  select pg_temp.run(who, format('select public.suspend_account(%L, ''indefinite'', ''Suspended in test'', null, null)', pg_temp.u(n))) $$;
create function pg_temp.reinstate(n int, who int default 1) returns text language sql as $$
  select pg_temp.run(who, format('select public.reinstate_account(%L)', pg_temp.u(n))) $$;
create function pg_temp.for_cause(n int) returns text language sql as $$
  select pg_temp.run(1, format('select public.remove_driver_for_cause(%L, ''fraud'', ''Misconduct in test'', now() + interval ''30 days'')', pg_temp.u(n))) $$;
create function pg_temp.review(n int, decision text) returns text language sql as $$
  select pg_temp.run(1, format('select public.review_driver(%L, %L, ''Reviewed in test'', true)', pg_temp.u(n), decision)) $$;
create function pg_temp.listed(driver int, customer int) returns boolean language plpgsql as $$
declare found_both boolean;
begin
  perform pg_temp.as_user(1);
  found_both := exists (select 1 from public.drivers_covering_pickup('Austell, 30106') c where c.profile_id = pg_temp.u(driver))
    or exists (select 1 from public.drivers_covering_pickup('Austell, 30106', pg_temp.u(100 + customer)) c where c.profile_id = pg_temp.u(driver));
  perform pg_temp.clear_auth();
  return found_both;
end;
$$;

delete from public.phone_restrictions;
update public.account_deletion_requests set status = 'cancelled' where status = 'pending';
select set_config('pickuply.phone_hmac_secret', 'test-key-199', true);

select pg_temp.make_user(1, 'admin');
select pg_temp.make_job(n) from generate_series(2, 9) n;
select pg_temp.make_driver(n) from generate_series(20, 26) n;

-- ---------------------------------------------------------------- authorization and survival
select is(pg_temp.run(2, format('select public.account_restriction_active(%L)', pg_temp.u(2))),
  'permission denied for function account_restriction_active', 'the combined check is internal');
select is(pg_temp.suspend(20, 2), 'only an admin can suspend an account', 'customers cannot suspend');
select is(pg_temp.suspend(20), 'ok', 'an admin suspends a driver');
select is(pg_temp.reinstate(20, 20), 'only an admin can reinstate an account', 'a suspended driver cannot reinstate themselves');
select is(pg_temp.run(20, format('select public.admin_release_account(%L)', pg_temp.u(20))),
  'only an admin can delete an account', 'a suspended driver cannot release their account');
select is(pg_temp.run(20, format('update public.profiles set phone = null where id = %L', pg_temp.u(20))),
  'these account details cannot be changed here', 'a suspended driver cannot clear their phone');
select is(pg_temp.run(20, format('update public.profiles set reclaim_hold_at = null, deleted_at = now() where id = %L', pg_temp.u(20))),
  'these account details cannot be changed here', 'a suspended driver cannot mark themselves deleted');
select is(pg_temp.review(20, 'pause'), 'ok', 'an admin pauses the suspended driver');
select is(pg_temp.review(20, 'approve_active'), 'ok', 'an admin approves the suspended driver again');
select ok(public.account_is_suspended(pg_temp.u(20)), 'changing driver status keeps the suspension');
select is(pg_temp.run(20, 'select public.stop_driving()'), 'ok', 'the suspended driver stops driving');
select ok(public.account_is_suspended(pg_temp.u(20)), 'stopping driving keeps the suspension');

select is(pg_temp.for_cause(21), 'ok', 'an admin removes a driver for cause');
select is(pg_temp.run(21, format('update public.drivers set status = ''active'' where profile_id = %L', pg_temp.u(21))),
  'only an admin can change driver status', 'a removed driver cannot restore their own status');
select is(pg_temp.run(1, format('select public.reopen_driver_application(%L)', pg_temp.u(21))), 'ok', 'an admin reopens the application');
select is(pg_temp.review(21, 'request_changes'), 'ok', 'an admin asks for changes');
select is(pg_temp.review(21, 'pause'), 'ok', 'an admin pauses it');
select ok(public.account_needs_phone_restriction(pg_temp.u(21)), 'reopening, requesting changes, and pausing keep the removal');
select is(pg_temp.suspend(21), 'ok', 'the same account is suspended');
select is(pg_temp.reinstate(21), 'ok', 'the suspension is lifted');
select ok(public.account_needs_phone_restriction(pg_temp.u(21)), 'lifting a suspension keeps the removal');
select is(pg_temp.run(1, format('select public.lift_disciplinary_removal(%L, '''')', pg_temp.u(21))),
  'explain why in 3 to 500 characters', 'lifting a removal needs a reason');
select is(pg_temp.run(1, format('select public.admin_release_account(%L)', pg_temp.u(21))),
  'lift the restriction on this account before releasing its phone', 'admin release still refuses');
insert into public.account_deletion_requests (profile_id, status, grace_ends_at) values (pg_temp.u(21), 'pending', now() - interval '1 minute');
select is(pg_temp.run(1, format('select public.complete_account_deletion(%L)', pg_temp.u(21))), 'ok', 'an admin completes a due deletion');
select ok(public.phone_is_restricted(pg_temp.ph(21)), 'that deletion carries the restriction over');

-- ---------------------------------------------------------------- offers
select is(pg_temp.offer(22, 2), 'ok', 'a driver sends an offer');
select is(pg_temp.for_cause(22), 'ok', 'that driver is removed for cause');
select is(pg_temp.offer_state(22, 2), 'expired', 'the removal closes the offer');
select is(pg_temp.choose(22, 2), 'that offer is no longer available', 'the closed offer cannot be booked');
-- An offer left open before 0198.
update public.job_offers set status = 'active', unavailable_at = null where id = pg_temp.offer_id(22, 2);
select is(pg_temp.choose(22, 2), 'that offer is no longer available', 'an older open offer from that driver cannot be booked');

select is(pg_temp.offer(23, 3), 'ok', 'another driver sends an offer');
select is(pg_temp.suspend(23), 'ok', 'that driver is suspended');
select is(pg_temp.run(23, format('update public.job_offers set status = ''active'', unavailable_at = null where id = %L', pg_temp.offer_id(23, 3))),
  'that offer is no longer available', 'a suspended driver cannot reopen a closed offer');
select is(pg_temp.reinstate(23), 'ok', 'the driver is reinstated');
select is(pg_temp.run(23, format('update public.job_offers set status = ''active'' where id = %L', pg_temp.offer_id(23, 3))),
  'that offer is no longer available', 'the offer stays closed after reinstatement');
select is(pg_temp.run(23, format('update public.job_offers set unavailable_at = null, status = ''withdrawn'' where id = %L', pg_temp.offer_id(23, 3))),
  'that offer is no longer available', 'the closed mark cannot be cleared');

select is(pg_temp.offer(24, 4), 'ok', 'a third driver sends an offer');
select is(pg_temp.review(24, 'pause'), 'ok', 'that driver is paused');
select is(pg_temp.offer_state(24, 4), 'active', 'an ordinary pause leaves offers as before');
select is(pg_temp.review(24, 'approve_active'), 'ok', 'that driver is approved again');
select is(pg_temp.choose(24, 4), 'ok', 'an unrestricted offer can be booked');

select is(pg_temp.offer(25, 5), 'ok', 'a fourth driver sends an offer');
select is(pg_temp.run(25, format('select public.withdraw_offer(%L)', pg_temp.offer_id(25, 5))), 'ok', 'withdrawing an offer still works');

-- An unpaid booking is released after one of its drivers was removed.
select is(pg_temp.offer(25, 6), 'ok', 'first offer on a shared request');
select is(pg_temp.offer(26, 6), 'ok', 'second offer on a shared request');
select is(pg_temp.choose(25, 6), 'ok', 'the first offer is booked');
select is(pg_temp.for_cause(26), 'ok', 'the other driver is removed for cause');
update public.jobs set payment_due_at = now() - interval '1 minute' where id = pg_temp.u(106);
select ok(public.release_overdue_job(pg_temp.u(106)), 'the unpaid booking is released');
select pg_temp.clear_auth();
select is(pg_temp.offer_state(25, 6), 'active', 'the unrestricted offer returns');
select is(pg_temp.offer_state(26, 6), 'declined', 'the removed driver''s offer stays closed');

-- ---------------------------------------------------------------- admin assignment
select ok(pg_temp.listed(25, 7), 'an unrestricted driver is listed for assignment');
select is(pg_temp.suspend(25), 'ok', 'that driver is suspended');
select ok(not pg_temp.listed(25, 7), 'a suspended driver is not listed');
select is(pg_temp.assign(25, 7), 'that driver cannot take this job', 'a suspended driver cannot be assigned');
select is(pg_temp.reinstate(25), 'ok', 'the driver is reinstated again');

select pg_temp.make_driver(30, 21);
select ok(not pg_temp.listed(30, 7), 'a driver with a restricted phone is not listed');
select is(pg_temp.assign(30, 7), 'that driver cannot take this job', 'a driver with a restricted phone cannot be assigned');

select is(pg_temp.suspend(8), 'ok', 'a customer is suspended');
select is(pg_temp.run(1, format('select public.pause_request(%L, false)', pg_temp.u(108))), 'ok', 'an admin resumes that request');
select is(pg_temp.assign(25, 8), 'This request is no longer available.', 'nobody is assigned to a suspended customer''s request');

select is(pg_temp.assign(25, 7), 'ok', 'an unrestricted driver can be assigned');
select is(pg_temp.suspend(25), 'ok', 'the assigned driver is suspended');
select is(pg_temp.run(1, format('select public.reassign_flagged_job(%L, %L)', pg_temp.u(107), pg_temp.u(30))),
  'choose an available driver', 'a flagged job cannot go to a restricted phone');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.proname in ('replace_assigned_driver', 'begin_higher_price_replacement')
  and p.prosrc like '%public.account_restriction_active(new_driver)%'), 2, 'both replacement paths use the same check');

select * from finish();
rollback;
