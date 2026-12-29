-- Local Supabase only. Everything here is rolled back.

begin;
select no_plan();

create function pg_temp.u(n int) returns uuid language sql immutable as
$$ select ('c1900000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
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
    'p' || n || '@pickuply.test', '+1555190' || lpad(n::text, 4, '0'), 'test-hash', now(), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
    pg_temp.u(n)::text, '', n || '-email-190', n || '-recovery-190'
  );
  update public.profiles
  set role = user_role::public.profile_role, first_name = 'Test', last_name = 'Person',
      full_name = 'Test Person', phone = '+1555190' || lpad(n::text, 4, '0')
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

-- Runs one count query as a signed-in user under row security.
create function pg_temp.n(who int, q text) returns int language plpgsql as $$
declare result int;
begin
  perform pg_temp.as_user(who);
  set local role authenticated;
  execute 'select count(*)::int from (' || q || ') s' into result;
  reset role;
  perform pg_temp.clear_auth();
  return result;
end;
$$;
create function pg_temp.contact(who int, job int) returns int language sql as $$
  select pg_temp.n(who, format('select customer_phone, customer_email from public.job_private where job_id = %L', pg_temp.u(job))) $$;
create function pg_temp.details(who int, job int) returns int language sql as $$
  select pg_temp.n(who, format('select * from public.driver_job_details(%L)', pg_temp.u(job))) $$;

create function pg_temp.book(job int) returns void language plpgsql as $$
begin
  perform pg_temp.as_user(2);
  perform public.create_customer_request(pg_temp.u(job),
    pg_temp.request('Duluth, 30096', 'Atlanta, 30303') || '{"access_notes":"Gate 4411. Call (404) 555-1212 or buyer@example.com"}');
  perform pg_temp.clear_auth();
  perform pg_temp.as_user(10);
  perform public.submit_offer(pg_temp.u(job), 'accept', null, '');
  perform pg_temp.clear_auth();
  perform pg_temp.as_user(2);
  perform public.choose_offer((select id from public.job_offers where job_id = pg_temp.u(job)));
  perform public.prepare_checkout(pg_temp.u(job));
  perform pg_temp.clear_auth();
  perform public.apply_authorization(pg_temp.u(job), 'pi_priv' || job, 'ch_priv' || job, now() + interval '7 days', pg_temp.u(10));
end;
$$;

create function pg_temp.finish_job(job int) returns void language plpgsql as $$
begin
  perform set_config('pickuply.record_proof', 'yes', true);
  insert into public.job_photos (job_id, stage, storage_path, uploaded_by) values
    (pg_temp.u(job), 'pickup', pg_temp.u(job) || '/pickup/' || pg_temp.u(900) || '.jpg', pg_temp.u(10)),
    (pg_temp.u(job), 'dropoff', pg_temp.u(job) || '/dropoff/' || pg_temp.u(901) || '.jpg', pg_temp.u(10));
  perform set_config('pickuply.record_proof', '', true);
  perform pg_temp.as_user(10);
  perform public.advance_job(pg_temp.u(job), s) from unnest(array['en_route', 'arrived', 'item_check', 'at_dropoff', 'delivered']) s;
  perform pg_temp.clear_auth();
  perform pg_temp.as_user(2);
  perform public.confirm_delivery(pg_temp.u(job));
  perform pg_temp.clear_auth();
  perform public.record_capture(pg_temp.u(job), (select price_cents from public.jobs where id = pg_temp.u(job)), 'full', 180);
  perform public.post_driver_earnings(pg_temp.u(job), now());
end;
$$;

create function pg_temp.age(job int, by_time interval) returns void language plpgsql as $$
begin
  update public.jobs set completed_at = completed_at - by_time where id = pg_temp.u(job) and completed_at is not null;
  update public.job_events set created_at = created_at - by_time where job_id = pg_temp.u(job);
  update public.job_disputes set opened_at = opened_at - by_time where job_id = pg_temp.u(job);
end;
$$;

insert into public.proof_rules (service, pickup_min, pickup_max, dropoff_min, dropoff_max) values ('delivery', 1, 5, 1, 5)
on conflict (service) do update set pickup_min = 1, dropoff_min = 1;

-- 1 admin, 2 customer, 3 unrelated customer, 10 assigned driver, 11 unassigned driver
select pg_temp.make_user(1, 'admin');
select pg_temp.make_user(2);
select pg_temp.make_user(3);
select pg_temp.make_driver(10, '30096');
select pg_temp.make_driver(11, '30096');
select pg_temp.book(n) from generate_series(100, 104) n;

-- Shape of the access paths
select ok(pg_get_function_result('public.driver_job_details(uuid)'::regprocedure) !~ 'phone|email', 'the driver function has no phone or email column');
select is((select count(*)::int from pg_proc where pronamespace = 'public'::regnamespace and prosecdef
  and has_function_privilege('authenticated', oid, 'execute') and prosrc ~ 'customer_phone|customer_email'
  and pg_get_function_result(oid) <> 'void'), 0, 'no callable function returns customer contact from job_private');
select ok(not has_function_privilege('anon', 'public.backfill_profile_names()', 'execute')
  and not has_function_privilege('authenticated', 'public.backfill_profile_names()', 'execute'), 'the name backfill helper is closed');
select ok(not has_function_privilege('authenticated', 'public.driver_details_expire_at(uuid)', 'execute'), 'the expiry helper is internal');

-- Signed-out visitor
set local role anon;
select throws_ok('select * from public.job_private', '42501', null, 'visitor: no private row');
select throws_ok($$select * from public.driver_job_details(pg_temp.u(100))$$, '42501', null, 'visitor: no driver details');
select throws_ok($$select * from public.driver_job_timeline(pg_temp.u(100))$$, '42501', null, 'visitor: no timeline');
reset role;

-- Active booking
select is(pg_temp.contact(11, 100) + pg_temp.details(11, 100), 0, 'unassigned driver: nothing');
select is(pg_temp.contact(3, 100) + pg_temp.details(3, 100), 0, 'unrelated customer: nothing');
select is(pg_temp.contact(2, 100), 1, 'customer: reads own contact');
select is(pg_temp.contact(1, 100), 1, 'admin: reads contact');
select is(pg_temp.details(2, 100) + pg_temp.details(1, 100), 0, 'the driver function serves only the assigned driver');
select is(pg_temp.contact(10, 100), 0, 'active driver: no direct private row');
select is(pg_temp.n(10, format('select phone, email from public.profiles where id = %L', pg_temp.u(2))), 0, 'active driver: no customer profile');
select is(pg_temp.details(10, 100), 1, 'active driver: gets operational details');
select pg_temp.as_user(10);
select is((select pickup_address || ' / ' || dropoff_address from public.driver_job_details(pg_temp.u(100))), '10 Secret Street / 20 Hidden Avenue', 'active driver: both addresses');
select is((select access_notes from public.driver_job_details(pg_temp.u(100))), 'Gate 4411. Call [contact info hidden] or [contact info hidden]', 'active driver: instructions kept, typed contact hidden');
select is((select visible_until from public.driver_job_details(pg_temp.u(100))), null, 'active driver: no expiry');
select pg_temp.clear_auth();
select is(public.hide_contact_details('12345 Peachtree Industrial Blvd, Atlanta, GA 30303-1234'), '12345 Peachtree Industrial Blvd, Atlanta, GA 30303-1234', 'long street numbers and ZIP+4 survive');
select is(public.hide_contact_details('+1 404.555.1212 4045551212'), '[contact info hidden] [contact info hidden]', 'other phone formats are hidden');

-- Messaging
select pg_temp.as_user(10);
select lives_ok($$select public.post_message(public.job_thread(pg_temp.u(100)), 'On my way soon')$$, 'driver can message the customer');
select public.post_message(public.job_thread(pg_temp.u(100)), 'text 404-555-1212');
select ok(not exists (select 1 from public.thread_messages(public.job_thread(pg_temp.u(100))) where body like '%555-1212%'), 'contact in messages is still hidden');
set local role authenticated;
select throws_ok('select body_original from public.messages', '42501', null, 'unfiltered message text stays hidden');
reset role;
select pg_temp.clear_auth();

-- Events
select is(pg_temp.n(10, format('select 1 from public.job_events where job_id = %L and data ? ''payment_intent_id''', pg_temp.u(100))), 0, 'driver: no payment ids in events');
select ok(pg_temp.n(10, format('select 1 from public.job_events where job_id = %L and type = ''status''', pg_temp.u(100))) > 0, 'driver: status history remains');
select ok(pg_temp.n(10, format('select 1 from public.driver_job_timeline(%L) where type = ''offer_chosen''', pg_temp.u(100))) = 1, 'driver: timeline keeps milestones');
select is(pg_temp.n(11, format('select 1 from public.driver_job_timeline(%L)', pg_temp.u(100))), 0, 'unassigned driver: no timeline');
select ok(pg_temp.n(2, format('select 1 from public.job_events where job_id = %L and type = ''payment_authorized''', pg_temp.u(100))) = 1, 'customer: full events remain');
select ok(pg_temp.n(1, format('select 1 from public.job_events where job_id = %L and type = ''payment_authorized''', pg_temp.u(100))) = 1, 'admin: full events remain');

-- Completion
select lives_ok('select pg_temp.finish_job(101)', 'delivery, confirmation, capture, and earnings work');
select is(pg_temp.contact(10, 101), 0, 'just completed: no contact');
select is(pg_temp.details(10, 101), 1, 'just completed: details remain');
select pg_temp.age(101, interval '23 hours 59 minutes');
select is(pg_temp.details(10, 101), 1, 'details remain just before 24 hours');
select pg_temp.age(101, interval '2 minutes');
select is(pg_temp.contact(10, 101) + pg_temp.details(10, 101), 0, 'after 24 hours: nothing');
select is(pg_temp.n(10, format('select 1 from public.jobs where id = %L', pg_temp.u(101))), 1, 'after 24 hours: job history remains');
select is(pg_temp.n(10, format('select 1 from public.ledger_entries where job_id = %L', pg_temp.u(101))), 1, 'after 24 hours: earnings remain');
select is(pg_temp.contact(2, 101), 1, 'after 24 hours: customer keeps access');
select is(pg_temp.contact(1, 101), 1, 'after 24 hours: admin keeps access');
select pg_temp.as_user(2);
select lives_ok($$select public.begin_tip(pg_temp.u(101), 500)$$, 'tipping works after expiry');
select public.submit_job_review(pg_temp.u(101), 5, 'Great, email buyer@example.com');
select pg_temp.as_user(10);
select public.submit_job_review(pg_temp.u(101), 5, 'Easy pickup');
select pg_temp.as_user(1);
select lives_ok($$select public.begin_refund(pg_temp.u(101), 500, 'partial refund')$$, 'refund works after expiry');
select pg_temp.clear_auth();
select is((select body from public.job_reviews where job_id = pg_temp.u(101) and reviewer_id = pg_temp.u(2)), 'Great, email [contact info hidden]', 'contact in reviews is hidden');

-- Disputes
select pg_temp.as_user(10);
select lives_ok($$select public.file_job_report(pg_temp.u(101), 'other', 'Question after delivery', 'note')$$, 'driver can dispute after expiry');
select pg_temp.clear_auth();
select is(pg_temp.details(10, 101), 0, 'a late dispute does not reopen access');

select pg_temp.as_user(2);
select public.file_job_report(pg_temp.u(102), 'late', 'Driver is late', 'note');
select pg_temp.clear_auth();
select is(pg_temp.contact(10, 102), 0, 'disputed: no contact');
select is(pg_temp.details(10, 102), 1, 'disputed mid-trip: details for the first 24 hours');
select is(pg_temp.n(10, format('select 1 from public.job_reports where job_id = %L', pg_temp.u(102))), 0, 'disputed: customer complaint text stays with support');
select is(pg_temp.n(10, format('select 1 from public.job_reports where job_id = %L', pg_temp.u(101))), 1, 'disputed: driver reads own report');
select is(pg_temp.n(2, format('select 1 from public.job_reports where job_id = %L', pg_temp.u(102))), 1, 'disputed: customer reads report');
select pg_temp.age(102, interval '25 hours');
select is(pg_temp.details(10, 102), 0, 'unresolved dispute after 24 hours: nothing');
select is(pg_temp.contact(1, 102), 1, 'unresolved dispute: admin keeps access');
select pg_temp.as_user(10);
select lives_ok($$select public.create_help_request('Dispute', 'I need details for this dispute', pg_temp.u(102))$$, 'driver can ask support about the dispute');
select pg_temp.as_user(1);
select lives_ok($$select public.reply_help_request((select id from public.help_requests where job_id = pg_temp.u(102)), 'The pickup was in Duluth.')$$, 'support can answer the driver');
select lives_ok($$select public.resolve_dispute(pg_temp.u(102), 'no_action', 'reviewed', null, null, true, true)$$, 'admin can resolve the dispute');
select pg_temp.clear_auth();
select is(pg_temp.details(10, 102), 0, 'resolving does not reopen access');

select pg_temp.finish_job(103);
select pg_temp.age(103, interval '20 hours');
select pg_temp.as_user(2);
select public.file_job_report(pg_temp.u(103), 'other', 'Missing part', 'note');
select pg_temp.clear_auth();
select pg_temp.age(103, interval '5 hours');
select is(pg_temp.details(10, 103), 0, 'a dispute does not extend the window after completion');

-- Cancellation
select pg_temp.as_user(2);
select lives_ok($$select public.begin_customer_cancel(pg_temp.u(104))$$, 'cancellation works');
select pg_temp.clear_auth();
select is(pg_temp.details(10, 104), 0, 'cancelled: no details');

-- Direct profile edits
select pg_temp.as_user(3);
set local role authenticated;
select throws_ok($$update public.profiles set phone = '+14045550000' where id = pg_temp.u(3)$$, '42501', null, 'a user cannot rewrite their phone');
select throws_ok($$update public.profiles set created_at = '2000-01-01' where id = pg_temp.u(3)$$, '42501', null, 'a user cannot backdate their account');
select lives_ok($$update public.profiles set full_name = 'New Name' where id = pg_temp.u(3)$$, 'a user can still edit their name');
reset role;
select pg_temp.clear_auth();

select * from finish();
rollback;