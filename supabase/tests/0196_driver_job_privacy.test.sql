-- Local Supabase only. Everything here is rolled back.

begin;
select no_plan();

create function pg_temp.u(n int) returns uuid language sql immutable as
$$ select ('c1960000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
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
    'p' || n || '@pickuply.test', '+1555196' || lpad(n::text, 4, '0'), 'test-hash', now(), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
    pg_temp.u(n)::text, '', n || '-email-196', n || '-recovery-196'
  );
  update public.profiles
  set role = user_role::public.profile_role, first_name = 'Test', last_name = 'Person',
      full_name = 'Test Person', phone = '+1555196' || lpad(n::text, 4, '0')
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
  select pg_temp.n(who, format('select customer_phone, customer_email from public.job_p196ate where job_id = %L', pg_temp.u(job))) $$;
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
  perform public.apply_authorization(pg_temp.u(job), 'pi_p196' || job, 'ch_p196' || job, now() + interval '7 days', pg_temp.u(10));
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

-- Runs a statement as a signed-in user under row security.
create function pg_temp.run(who int, q text) returns void language plpgsql as $$
begin
  perform pg_temp.as_user(who);
  set local role authenticated;
  execute q;
  reset role;
  perform pg_temp.clear_auth();
end;
$$;
create function pg_temp.rows_in(who int, tbl text, job int) returns int language sql as $$
  select pg_temp.n(who, format('select 1 from public.%I where %I = %L', tbl, case when tbl = 'jobs' then 'id' else 'job_id' end, pg_temp.u(job))) $$;
create function pg_temp.history(who int, job int) returns int language sql as $$
  select pg_temp.n(who, format('select 1 from public.driver_jobs(%L)', pg_temp.u(job))) $$;
create function pg_temp.photos(who int, job int, stage text) returns int language sql as $$
  select pg_temp.n(who, format('select 1 from public.job_photos where job_id = %L and stage = %L', pg_temp.u(job), stage))
    + pg_temp.n(who, format('select 1 from storage.objects where bucket_id = ''job-photos'' and name like %L', pg_temp.u(job) || '/' || stage || '/%')) $$;
create function pg_temp.chat(who int, job int) returns int language sql as $$
  select pg_temp.n(who, format('select 1 from public.thread_messages(%L)', (select id from public.message_threads where job_id = pg_temp.u(job)))) $$;
create function pg_temp.chat_rows(who int, job int) returns int language sql as $$
  select pg_temp.n(who, format('select 1 from public.messages where thread_id = %L', t.id))
    + pg_temp.n(who, format('select 1 from public.message_attachments where thread_id = %L', t.id))
    + pg_temp.n(who, format('select 1 from storage.objects where bucket_id = ''message-files'' and name like %L', t.id || '/%'))
  from public.message_threads t where t.job_id = pg_temp.u(job) $$;

create function pg_temp.seed_media(job int) returns void language plpgsql as $$
declare thread uuid := (select id from public.message_threads where job_id = pg_temp.u(job));
begin
  insert into public.job_photos (job_id, stage, storage_path, uploaded_by) values
    (pg_temp.u(job), 'request', pg_temp.u(job) || '/request/' || pg_temp.u(902) || '.jpg', pg_temp.u(2)),
    (pg_temp.u(job), 'report', pg_temp.u(job) || '/report/' || pg_temp.u(903) || '.jpg', pg_temp.u(2));
  insert into storage.objects (bucket_id, name, owner_id) values
    ('job-photos', pg_temp.u(job) || '/request/' || pg_temp.u(902) || '.jpg', pg_temp.u(2)::text),
    ('job-photos', pg_temp.u(job) || '/report/' || pg_temp.u(903) || '.jpg', pg_temp.u(2)::text),
    ('job-photos', pg_temp.u(job) || '/pickup/' || pg_temp.u(900) || '.jpg', pg_temp.u(10)::text),
    ('message-files', thread || '/a.jpg', pg_temp.u(2)::text);
  insert into public.message_attachments (thread_id, storage_path, created_by) values (thread, thread || '/a.jpg', pg_temp.u(2));
  insert into public.job_pickup_windows (job_id, starts_at, ends_at, position) values (pg_temp.u(job), now() + interval '1 day', now() + interval '2 days', 1);
  perform pg_temp.as_user(2);
  perform public.post_message(thread, 'Meet me at 10 Secret Street');
  perform pg_temp.clear_auth();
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
select pg_temp.book(n) from generate_series(100, 103) n;
select pg_temp.seed_media(n) from generate_series(100, 103) n;

-- Shape
select is(pg_get_function_result('public.driver_jobs(uuid)'::regprocedure),
  'TABLE(id uuid, service job_service, status job_status, pricing_method pricing_method, pickup_area text, dropoff_area text, driver_pay_cents integer, platform_fee_cents integer, dump_fee_cents integer, payment_status text, payment_due_at timestamp with time zone, require_disposal_receipt boolean, has_dump_receipt boolean, no_show_pending boolean, created_at timestamp with time zone, updated_at timestamp with time zone, scheduled_pickup_start timestamp with time zone, scheduled_pickup_end timestamp with time zone, dropoff_arrived_at timestamp with time zone, delivered_at timestamp with time zone, completed_at timestamp with time zone, test_retired_at timestamp with time zone, timezone text, access_open boolean)',
  'the driver job record has only the approved fields');
select is(pg_get_function_result('public.driver_job_tips(uuid)'::regprocedure),
  'TABLE(job_id uuid, amount_cents integer, status text, paid_at timestamp with time zone, refunded_cents integer)',
  'the driver tip record has no payment identifiers');
select is(pg_get_function_result('public.driver_job_evidence(uuid)'::regprocedure),
  'TABLE(id uuid, stage photo_stage, media_kind text, recorded_at timestamp with time zone)',
  'the evidence record has no file path or note');
select is((select count(*)::int from pg_policies where schemaname = 'public' and tablename in ('jobs', 'job_tips', 'job_private', 'job_payments')
  and cmd in ('SELECT', 'ALL') and qual ~ 'driver'), 0, 'no read policy on private job tables admits a driver');

set local role anon;
select throws_ok('select * from public.driver_jobs()', '42501', null, 'visitor: no job list');
select throws_ok('select * from public.driver_job_tips()', '42501', null, 'visitor: no tips');
select throws_ok($$select * from public.driver_job_evidence(pg_temp.u(100))$$, '42501', null, 'visitor: no evidence');
select throws_ok($$select public.driver_access_open(pg_temp.u(100))$$, '42501', null, 'visitor: no access check');
reset role;

-- Active booking
select is(pg_temp.rows_in(10, 'jobs', 100), 0, 'active driver: no direct jobs row');
select is(pg_temp.history(10, 100), 1, 'active driver: approved job record');
select is(pg_temp.n(10, 'select 1 from public.driver_jobs() where access_open and timezone is not null and driver_pay_cents = 4250 and platform_fee_cents = 750'), 4, 'active driver: list, time zone, and earnings');
select is(pg_temp.history(11, 100) + pg_temp.history(3, 100) + pg_temp.history(2, 100) + pg_temp.history(1, 100), 0, 'only the assigned driver gets the driver record');
select is(pg_temp.rows_in(2, 'jobs', 100) + pg_temp.rows_in(1, 'jobs', 100), 2, 'customer and admin keep the jobs row');
select is(pg_temp.rows_in(10, 'job_pickup_windows', 100), 1, 'driver keeps pickup times');
select is(pg_temp.photos(10, 100, 'request'), 2, 'active driver: request photo');
select is(pg_temp.photos(10, 100, 'report'), 0, 'active driver: customer report photo hidden');
select is(pg_temp.photos(2, 100, 'report') + pg_temp.photos(1, 100, 'report'), 4, 'customer and admin keep report photos');
select is(pg_temp.photos(11, 100, 'request') + pg_temp.photos(3, 100, 'pickup'), 0, 'outsiders: no photos');
select is(pg_temp.chat(10, 100), 1, 'active driver: conversation');
select is(pg_temp.chat_rows(10, 100), 3, 'active driver: messages and files');
select throws_ok($$select pg_temp.run(10, format('insert into public.job_photos (job_id, stage, storage_path, uploaded_by) values (%L, ''report'', %L, %L)',
  pg_temp.u(100), pg_temp.u(100) || '/request/x.jpg', pg_temp.u(10)))$$, '42501', null, 'a driver report photo must use the report folder');
select pg_temp.clear_auth();

-- Completion
select lives_ok('select pg_temp.finish_job(101)', 'delivery and earnings work');
select is(pg_temp.photos(10, 101, 'pickup'), 2, 'just completed: proof photo');
select is(pg_temp.chat(10, 101), 1, 'just completed: conversation');
select pg_temp.as_user(2);
select public.begin_tip(pg_temp.u(101), 500);
select pg_temp.clear_auth();
select is(pg_temp.n(10, 'select 1 from public.driver_job_tips()'), 0, 'unpaid tips are not shown');
select set_config('request.jwt.claim.role', 'service_role', true), set_config('request.jwt.claims', '{"role":"service_role"}', true);
select public.confirm_tip_payment((select id from public.job_tips where job_id = pg_temp.u(101)), 'pi_tip196', 'ch_tip196', 45, false, now());
select pg_temp.clear_auth();

select pg_temp.age(101, interval '23 hours 59 minutes');
select is(pg_temp.photos(10, 101, 'pickup'), 2, 'photos remain just before 24 hours');
select pg_temp.age(101, interval '2 minutes');
select is(pg_temp.photos(10, 101, 'pickup') + pg_temp.photos(10, 101, 'request') + pg_temp.rows_in(10, 'job_photos', 101), 0, 'after 24 hours: no photos');
select is(pg_temp.chat(10, 101) + pg_temp.chat_rows(10, 101) + pg_temp.rows_in(10, 'message_threads', 101), 0, 'after 24 hours: no conversation or files');
select is(pg_temp.n(10, format('select 1 from public.my_inbox() where job_id = %L', pg_temp.u(101))), 0, 'after 24 hours: conversation leaves the inbox');
select is(pg_temp.rows_in(10, 'jobs', 101) + pg_temp.rows_in(10, 'job_tips', 101), 0, 'after 24 hours: no direct rows');
select is(pg_temp.n(10, format('select 1 from public.driver_jobs(%L) where status = ''completed'' and not access_open and delivered_at is not null', pg_temp.u(101))), 1, 'after 24 hours: history, status, and dates remain');
select is(pg_temp.n(10, format('select 1 from public.driver_job_tips(%L) where amount_cents = 500', pg_temp.u(101))), 1, 'after 24 hours: tip remains');
select is(pg_temp.rows_in(10, 'ledger_entries', 101), 2, 'after 24 hours: earnings remain');
select ok(pg_temp.n(10, format('select 1 from public.driver_earnings_board() where job_id = %L', pg_temp.u(101))) > 0, 'after 24 hours: earnings board remains');
select lives_ok($$select pg_temp.n(10, 'select 1 from public.driver_payout_statements()')$$, 'payout statements remain readable');
select is(pg_temp.n(10, format('select 1 from public.driver_job_evidence(%L)', pg_temp.u(101))), 2, 'after 24 hours: evidence record remains');
select is(pg_temp.n(11, format('select 1 from public.driver_job_evidence(%L)', pg_temp.u(101))) + pg_temp.n(11, 'select 1 from public.driver_job_tips()'), 0, 'unassigned driver: no evidence or tips');
select is(pg_temp.photos(2, 101, 'pickup') + pg_temp.photos(1, 101, 'pickup'), 4, 'after 24 hours: customer and admin keep photos');
select is(pg_temp.chat(2, 101) + pg_temp.chat(1, 101), 2, 'after 24 hours: customer and admin keep the conversation');
select is(pg_temp.rows_in(2, 'job_tips', 101) + pg_temp.rows_in(1, 'job_tips', 101), 2, 'customer and admin keep the tip row');

-- Late dispute
select lives_ok($$select pg_temp.run(10, format('select public.file_job_report(%L, ''other'', ''Question'', ''note'')', pg_temp.u(101)))$$, 'driver can report after expiry');
select lives_ok($$select pg_temp.run(10, format('insert into storage.objects (bucket_id, name, owner_id) values (''job-photos'', %L, %L) returning id', pg_temp.u(101) || '/report/mine.jpg', pg_temp.u(10)))$$, 'driver can upload a report photo after expiry');
select lives_ok($$select pg_temp.run(10, format('insert into public.job_photos (job_id, stage, storage_path, uploaded_by) values (%L, ''report'', %L, %L)', pg_temp.u(101), pg_temp.u(101) || '/report/mine.jpg', pg_temp.u(10)))$$, 'driver can attach a report photo after expiry');
select is(pg_temp.photos(10, 101, 'report'), 2, 'driver sees only their own report photo');
select is(pg_temp.photos(10, 101, 'pickup') + pg_temp.chat(10, 101), 0, 'a late dispute reopens nothing');
select is(pg_temp.rows_in(10, 'job_disputes', 101), 1, 'driver sees that a dispute is open');
select lives_ok($$select pg_temp.run(10, format('select public.create_help_request(''Dispute'', ''Please check my photos'', %L)', pg_temp.u(101)))$$, 'driver can ask support');
select lives_ok($$select pg_temp.run(10, 'select public.post_message(public.open_support_thread(), ''Hello support'')')$$, 'driver can message support');

select pg_temp.as_user(2);
select public.file_job_report(pg_temp.u(102), 'late', 'Driver is late', 'note');
select pg_temp.clear_auth();
select is(pg_temp.photos(10, 102, 'request'), 2, 'dispute: photos for the first 24 hours');
select pg_temp.age(102, interval '25 hours');
select is(pg_temp.photos(10, 102, 'request') + pg_temp.chat(10, 102), 0, 'unresolved dispute after 24 hours: nothing');
select is(pg_temp.history(10, 102), 1, 'unresolved dispute: job record remains');

-- Cancellation
select pg_temp.as_user(2);
select public.begin_customer_cancel(pg_temp.u(103));
select pg_temp.clear_auth();
select is(pg_temp.history(10, 103) + pg_temp.photos(10, 103, 'request') + pg_temp.chat(10, 103) + pg_temp.chat_rows(10, 103), 0, 'cancelled: no access');
select is(pg_temp.chat(2, 103), 1, 'cancelled: the conversation is kept');

select * from finish();
rollback;
