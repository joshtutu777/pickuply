-- Local Supabase only. Everything here is rolled back. Nothing is sent.

begin;
select no_plan();

create function pg_temp.u(n int) returns uuid language sql immutable as
$$ select ('c1990000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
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
    'p' || n || '@pickuply.test', '+1555299' || lpad(n::text, 4, '0'), 'test-hash', now(), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
    pg_temp.u(n)::text, '', n || '-email-199', n || '-recovery-199'
  );
  update public.profiles
  set role = user_role::public.profile_role, first_name = 'Test', last_name = 'Person',
      full_name = 'Test Person', phone = '+1555299' || lpad(n::text, 4, '0')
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
insert into public.proof_rules (service, pickup_min, pickup_max, dropoff_min, dropoff_max) values ('delivery', 1, 5, 1, 5)
on conflict (service) do update set pickup_min = 1, dropoff_min = 1;

create function pg_temp.phone(n int) returns text language sql immutable as
$$ select '+1555299' || lpad(n::text, 4, '0') $$;
create function pg_temp.as_service() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end;
$$;
create function pg_temp.consent(n int, promo boolean default true) returns void language sql as $$
  insert into public.notification_preferences (profile_id, sms_enabled, promotional_sms, email_enabled, push_enabled)
  values (pg_temp.u(n), true, promo, true, true)
  on conflict (profile_id) do update set sms_enabled = true, promotional_sms = promo, email_enabled = true, push_enabled = true;
  insert into public.sms_consents (profile_id, disclosure_version, source, consented_at)
  values (pg_temp.u(n), '2026-11-26', 'login', now() - interval '30 days');
$$;
create function pg_temp.inbound(n int, body text, sid text, keyword text) returns boolean language plpgsql as $$
declare duplicate boolean;
begin
  perform pg_temp.as_service();
  set local role service_role;
  duplicate := public.record_inbound_sms(pg_temp.phone(n), body, sid, keyword);
  reset role;
  perform pg_temp.clear_auth();
  return duplicate;
end;
$$;
create function pg_temp.blocked(n int) returns boolean language plpgsql as $$
declare result boolean;
begin
  perform pg_temp.as_service();
  set local role service_role;
  result := public.sms_send_blocked(pg_temp.phone(n));
  reset role;
  perform pg_temp.clear_auth();
  return result;
end;
$$;
create function pg_temp.queue(k text, n int, job int default null) returns void language sql as $$
  insert into public.transactional_sms (dedupe_key, profile_id, job_id, kind, body, to_phone, status)
  values (k, case when n > 800 then null else pg_temp.u(n) end, case when job is null then null else pg_temp.u(job) end,
    'delivered', 'Pickuply: update', pg_temp.phone(n), 'queued');
$$;
create function pg_temp.state(k text) returns text language sql as
$$ select status || coalesce(':' || skip_reason, '') from public.transactional_sms where dedupe_key = k $$;
create function pg_temp.thread(n int) returns uuid language sql as
$$ select id from public.sms_threads where phone = pg_temp.phone(n) $$;
create function pg_temp.reached(n int, purpose text) returns int language sql as
$$ select count(*)::int from public.sms_audience_rows(false, purpose, jsonb_build_object('kind', 'person', 'ids', jsonb_build_array(pg_temp.u(n)))) $$;
create function pg_temp.in_market(n int, market uuid) returns int language sql as
$$ select count(*)::int from public.sms_audience_rows(false, 'promotional',
     jsonb_build_object('kind', 'drivers', 'market_ids', jsonb_build_array(market), 'driver_status', 'approved')) where profile_id = pg_temp.u(n) $$;

update public.platform_settings set sms_enabled = true, message_sms_enabled_at = now() - interval '1 day' where id = 1;
update public.profiles set is_test = false where false;
select public.set_market_activation_lock('dallas-fort-worth', false, 'Local test fixture only');
select public.set_market_stage_authorization('dallas-fort-worth', s, true, 'Local test fixture only')
from unnest(array['driver_approval', 'customer_requests']) s;
update public.markets set requests_open = true where id = pg_temp.dfw();

select pg_temp.make_user(1, 'admin');
select pg_temp.make_user(n) from generate_series(2, 9) n;
select pg_temp.make_driver(10, '30096');
select pg_temp.make_driver(11, '30096');
update public.profiles set is_test = false where id::text like 'c1990000%';
select pg_temp.consent(n) from unnest(array[2, 3, 4, 5, 6, 7, 10, 11]) n;
select pg_temp.consent(8, false);
insert into public.driver_markets (driver_id, market_id, status, approved_at) values (pg_temp.u(11), pg_temp.dfw(), 'approved', now())
on conflict (driver_id, market_id) do update set status = 'approved', approved_at = now();

-- ---------------------------------------------------------------- access

select ok((select relrowsecurity from pg_class where oid = 'public.sms_opt_outs'::regclass), 'the opt-out table has row security');
select ok(not has_table_privilege('anon', 'public.sms_opt_outs', 'select'), 'visitors cannot read opt-outs');
select ok(not has_table_privilege('authenticated', 'public.sms_opt_outs', 'update') and not has_table_privilege('service_role', 'public.sms_opt_outs', 'delete'), 'no API role can edit opt-outs');
select ok(not has_function_privilege('authenticated', 'public.sms_send_blocked(text)', 'execute'), 'users cannot probe numbers');
select ok(not has_function_privilege('service_role', 'public.record_sms_resubscribe(text)', 'execute'), 'opt-in cannot be called directly');
select ok(not has_function_privilege('service_role', 'public.reconcile_sms_opt_outs(jsonb, boolean)', 'execute'), 'reconciliation is owner-only');
select ok(not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sms_opt_outs' and column_name ~ 'market'), 'opt-outs are not tied to a market');

-- ---------------------------------------------------------------- queued texts and active delivery

select pg_temp.as_user(2);
select public.create_customer_request(pg_temp.u(100), pg_temp.request('Duluth, 30096', 'Atlanta, 30303'));
select pg_temp.clear_auth();
select pg_temp.as_user(10);
select public.submit_offer(pg_temp.u(100), 'accept', null, '');
select pg_temp.clear_auth();
select pg_temp.as_user(2);
select public.choose_offer((select id from public.job_offers where job_id = pg_temp.u(100)));
select pg_temp.clear_auth();
select ok(exists (select 1 from public.payment_sms_reminders where job_id = pg_temp.u(100) and status = 'pending'), 'payment reminders are waiting');

select pg_temp.queue('t199-wait', 2, 100);
insert into public.transactional_sms (dedupe_key, profile_id, kind, body, to_phone, status, retryable, attempt_count)
values ('t199-retry', pg_temp.u(2), 'delivered', 'Pickuply: update', pg_temp.phone(2), 'queued', true, 1);
insert into public.transactional_sms (dedupe_key, profile_id, kind, body, to_phone, status, provider_sid)
values ('t199-done', pg_temp.u(2), 'delivered', 'Pickuply: earlier', pg_temp.phone(2), 'delivered', 'SM0199done');
select pg_temp.queue('t199-other', 3);
select pg_temp.inbound(2, 'Where is my driver?', 'SM0199a', 'message');
select is(pg_temp.blocked(2), false, 'texts are allowed before an opt-out');

select pg_temp.inbound(2, 'STOP', 'SM0199b', 'stop');
select is(pg_temp.blocked(2), true, 'STOP blocks the number');
select is((select source || ':' || provider_sid from public.sms_opt_outs where phone = pg_temp.phone(2)), 'inbound:SM0199b', 'the opt-out records its source');
select is(pg_temp.state('t199-wait'), 'skipped:opted_out', 'a waiting text is cancelled');
select is(pg_temp.state('t199-retry'), 'skipped:opted_out', 'a text waiting to retry is cancelled');
select is(pg_temp.state('t199-done'), 'delivered', 'sent history is untouched');
select is(pg_temp.state('t199-other'), 'queued', 'other people keep their texts');
select is((select count(*)::int from public.payment_sms_reminders where job_id = pg_temp.u(100) and status = 'pending'), 0, 'waiting payment reminders are cancelled');
select pg_temp.queue('t199-late', 2, 100);
select is(pg_temp.state('t199-late'), 'skipped:opted_out', 'a new text cannot be queued');
select pg_temp.as_service();
select public.claim_transactional_sms('t199-claim', pg_temp.u(2), pg_temp.u(100), 'delivered', 'Pickuply: update', pg_temp.phone(2), 'queued', null, null);
select pg_temp.clear_auth();
select is(pg_temp.state('t199-claim'), 'skipped:opted_out', 'a claimed text is skipped too');

-- A row queued before the opt-out was known (as after the backfill).
alter table public.transactional_sms disable trigger transactional_sms_skip_opted_out;
insert into public.transactional_sms (dedupe_key, profile_id, kind, body, to_phone, status, retryable, attempt_count, created_at)
values ('t199-stale', pg_temp.u(2), 'delivered', 'Pickuply: update', pg_temp.phone(2), 'queued', true, 1, '2000-01-01');
alter table public.transactional_sms enable trigger transactional_sms_skip_opted_out;
update public.transactional_sms set claimed_at = now(), attempt_count = 1 where dedupe_key = 't199-stale';
select is(pg_temp.state('t199-stale'), 'skipped:opted_out', 'a stale queued text is skipped when picked up');

-- Delivery, in-app messages, support, and other channels continue.
select is((select status::text from public.jobs where id = pg_temp.u(100)), 'assigned', 'the opt-out leaves the booking alone');
select pg_temp.as_user(2);
select public.prepare_checkout(pg_temp.u(100));
select pg_temp.clear_auth();
select public.apply_authorization(pg_temp.u(100), 'pi_t199', 'ch_t199', now() + interval '7 days', pg_temp.u(10));
select pg_temp.inbound(10, 'STOP', 'SM0199c', 'stop');
select lives_ok($$select pg_temp.run(10, format('select public.advance_job(%L, ''en_route'')', pg_temp.u(100)))$$, 'an opted-out driver can start the delivery');
select is((select status::text from public.jobs where id = pg_temp.u(100)), 'en_route', 'the delivery advanced');
select lives_ok($$select pg_temp.run(2, format('select public.post_message(%L, ''See you soon'')', (select id from public.message_threads where job_id = pg_temp.u(100))))$$, 'an opted-out customer can send an in-app message');
select lives_ok($$select pg_temp.run(10, format('select public.post_message(%L, ''On my way'')', (select id from public.message_threads where job_id = pg_temp.u(100))))$$, 'an opted-out driver can reply in the app');
select lives_ok($$select pg_temp.run(10, 'select public.post_message(public.open_support_thread(), ''Hello support'')')$$, 'in-app support still works');
select lives_ok($$select pg_temp.run(1, format('select public.post_message(%L, ''Support here'')', (select id from public.message_threads where requester_id = pg_temp.u(10) and kind = 'support')))$$, 'an admin can answer in in-app support');
select ok((select email_enabled and push_enabled from public.notification_preferences where profile_id = pg_temp.u(2)), 'email and push stay on');
select pg_temp.as_service();
select is(public.enqueue_message_alert(m.id, m.thread_id, pg_temp.u(10), pg_temp.u(100), 'Pickuply: new message', pg_temp.phone(10), 'queued', null), 'skipped', 'the text alert for that message is skipped')
from public.messages m where m.sender_id = pg_temp.u(2) and m.body = 'See you soon';
select pg_temp.clear_auth();

-- ---------------------------------------------------------------- admin replies and history

select throws_ok($$select pg_temp.run(1, format('select public.admin_prepare_sms_reply(%L, ''Pickuply: Hello'')', pg_temp.thread(2)))$$, 'P0001', 'This person opted out.', 'an admin cannot reply by text');
select pg_temp.clear_auth();
select is((select count(*)::int from public.sms_messages where thread_id = pg_temp.thread(2)), 3, 'conversation history is kept');
select is(pg_temp.inbound(2, 'I still need help', 'SM0199d', 'message'), false, 'later inbound texts are still saved');
select is(pg_temp.blocked(2), true, 'an ordinary inbound text does not restore eligibility');
select is(pg_temp.n(1, format('select 1 from public.admin_sms_opt_outs(array[%L]::uuid[]) where source = ''inbound''', pg_temp.thread(2))), 1, 'the admin inbox sees the opt-out');
select is(pg_temp.n(2, 'select 1 from public.sms_opt_outs'), 0, 'customers cannot list opt-outs');
select is(pg_temp.n(2, 'select 1 where public.my_sms_opted_out()'), 1, 'a person can see their own opt-out');
select throws_ok($$select pg_temp.run(2, 'select * from public.admin_sms_opt_outs(''{}'')')$$, 'P0001', 'only an admin can read texts', 'customers cannot use the admin lookup');
select pg_temp.clear_auth();

-- An opt-out held only in the older consent record also blocks replies.
select pg_temp.inbound(3, 'Hello', 'SM0199e', 'message');
update public.sms_consents set opted_out_at = now() where profile_id = pg_temp.u(3);
select throws_ok($$select pg_temp.run(1, format('select public.admin_prepare_sms_reply(%L, ''Pickuply: Hello'')', pg_temp.thread(3)))$$, 'P0001', 'This person opted out.', 'an older consent opt-out blocks admin replies');
select pg_temp.clear_auth();
select is(pg_temp.n(1, format('select 1 from public.admin_sms_opt_outs(array[%L]::uuid[])', pg_temp.thread(3))), 1, 'the inbox shows an older opt-out');

select pg_temp.inbound(4, 'Hello', 'SM0199f', 'message');
select pg_temp.as_user(1);
select set_config('test.reply', public.admin_prepare_sms_reply(pg_temp.thread(4), 'Pickuply: Hello') ->> 'messageId', true);
select public.finish_sms_provider(current_setting('test.reply')::uuid, 'skipped', null, 'opted_out');
select pg_temp.clear_auth();
select is((select status || ':' || failure_reason from public.sms_messages where id = current_setting('test.reply')::uuid), 'skipped:opted_out', 'a blocked reply is recorded');

select pg_temp.make_job(101, 4, 'Duluth, 30096', 'Atlanta, 30303');
select is(pg_temp.in_market(11, pg_temp.ga()) + pg_temp.in_market(11, pg_temp.dfw()), 2, 'the driver is in both market audiences');
select pg_temp.inbound(11, 'STOP', 'SM0199g', 'stop');
select is(pg_temp.n(1, format('select 1 from public.admin_start_dispatch(%L, array[%L]::uuid[], ''New job'') where not included', pg_temp.u(101), pg_temp.u(11))), 1, 'emergency dispatch skips an opted-out driver');

-- ---------------------------------------------------------------- campaigns and markets

select is(pg_temp.reached(2, 'promotional') + pg_temp.reached(2, 'operational'), 0, 'campaigns leave out opted-out people');
select pg_temp.make_job(102, 5, 'Dallas, 75201', 'Dallas, 75201');
select pg_temp.make_job(103, 5, 'Duluth, 30096', 'Atlanta, 30303');
select is((select count(distinct market_id)::int from public.jobs where customer_id = pg_temp.u(5)), 2, 'the customer has jobs in two markets');
select pg_temp.queue('t199-dfw', 5, 102);
select pg_temp.queue('t199-ga', 5, 103);
select pg_temp.inbound(5, 'STOP', 'SM0199h', 'stop');
select is(pg_temp.state('t199-dfw') || ' ' || pg_temp.state('t199-ga'), 'skipped:opted_out skipped:opted_out', 'one opt-out stops texts in both markets');
select is(pg_temp.in_market(11, pg_temp.ga()) + pg_temp.in_market(11, pg_temp.dfw()), 0, 'one opt-out removes a driver from both market audiences');

insert into public.sms_campaigns (id, created_by, purpose, body, audience, audience_is_test, status, scheduled_for, estimated_count, confirmed)
values (pg_temp.u(600), pg_temp.u(1), 'promotional', 'Pickuply: News. Reply STOP to opt out.', '{"kind":"customers"}', false, 'sending', now(), 1, true);
select pg_temp.as_service();
select is((select count(*)::int from public.sms_campaign_recipients(pg_temp.u(600)) where profile_id = pg_temp.u(5)), 0, 'a campaign scheduled earlier skips the person');
select is(public.reserve_sms_message(pg_temp.u(600), pg_temp.u(5), pg_temp.phone(5), 'Pickuply: News.', 1), null, 'a campaign in progress skips the person');
select is(public.reserve_sms_message(pg_temp.u(600), pg_temp.u(8), pg_temp.phone(8), 'Pickuply: News.', 1), null, 'marketing consent is checked again at send time');
select isnt(public.reserve_sms_message(pg_temp.u(600), pg_temp.u(4), pg_temp.phone(4), 'Pickuply: News.', 1), null, 'consenting recipients are still sent to');
select pg_temp.clear_auth();

-- ---------------------------------------------------------------- restoring

select pg_temp.run(2, $$select public.record_sms_consent('login')$$);
select pg_temp.run(2, 'select public.save_notification_preferences(true, true, true, true)');
select is(pg_temp.blocked(2), true, 'in-app consent does not restore eligibility');
select pg_temp.inbound(9, 'STOP', 'SM0199i', 'stop');
select pg_temp.run(9, $$select public.record_sms_consent('request')$$);
select ok((select bool_and(opted_out_at is not null) from public.sms_consents where profile_id = pg_temp.u(9)), 'first consent after an opt-out stays blocked');

select pg_temp.as_service();
select public.record_sms_opt_in(pg_temp.phone(2));
select pg_temp.clear_auth();
select is(pg_temp.blocked(2), true, 'the old pre-check cannot restore eligibility');

select pg_temp.inbound(2, 'START', 'SM0199j', 'start');
select is(pg_temp.blocked(2), false, 'START restores eligibility');
select is(pg_temp.state('t199-wait'), 'skipped:opted_out', 'cancelled texts stay cancelled after START');
select is(pg_temp.reached(2, 'promotional'), 1, 'separate marketing consent applies again');
select ok((select restored_at is not null from public.sms_opt_outs where provider_sid = 'SM0199b'), 'the opt-out history is kept');
select pg_temp.inbound(2, 'STOP', 'SM0199k', 'stop');
select is(pg_temp.inbound(2, 'START', 'SM0199j', 'start'), true, 'a replayed START is a duplicate');
select is(pg_temp.blocked(2), true, 'a replayed START does not undo a later STOP');
select pg_temp.inbound(2, 'UNSTOP', 'SM0199l', 'start');
select is(pg_temp.blocked(2), false, 'UNSTOP restores eligibility');

select pg_temp.inbound(8, 'STOP', 'SM0199m', 'stop');
select pg_temp.inbound(8, 'START', 'SM0199n', 'start');
select is(pg_temp.reached(8, 'operational'), 1, 'START restores operational texts');
select is(pg_temp.reached(8, 'promotional'), 0, 'START does not grant marketing consent');
select is((select promotional_sms from public.notification_preferences where profile_id = pg_temp.u(8)), false, 'marketing consent stays off');

-- ---------------------------------------------------------------- Twilio blocks

select pg_temp.as_service();
set local role service_role;
select public.record_twilio_opt_out(pg_temp.phone(6));
select public.record_twilio_opt_out(pg_temp.phone(900));
select is((select count(*)::int from public.sms_opted_out_profiles(array[pg_temp.u(6), pg_temp.u(7)])), 1, 'the batch lookup finds the blocked person');
select is(public.sms_send_blocked('nonsense'), true, 'an unreadable number is not sent to');
reset role;
select pg_temp.clear_auth();
select ok((select bool_and(opted_out_at is not null) from public.sms_consents where profile_id = pg_temp.u(6)), 'a Twilio block updates consent');
select pg_temp.queue('t199-admin', 900);
select is(pg_temp.state('t199-admin'), 'skipped:opted_out', 'a blocked number without an account gets no texts');
select pg_temp.make_user(900);
select pg_temp.consent(900);
select is(pg_temp.reached(900, 'promotional'), 0, 'a new account on a blocked number stays blocked');

-- ---------------------------------------------------------------- reconciliation

-- 20: consent only, account deleted. 21: stored STOP. 22: stored 21610.
-- 23: STOP then START. 24: 21610 then a delivered text.
select pg_temp.make_user(n) from generate_series(20, 24) n;
select pg_temp.consent(n) from generate_series(20, 24) n;
insert into public.sms_threads (phone, profile_id) select pg_temp.phone(n), pg_temp.u(n) from generate_series(20, 23) n;
update public.sms_consents set opted_out_at = now() - interval '5 days' where profile_id = pg_temp.u(20);
update auth.users set phone = null where id = pg_temp.u(20);
insert into public.sms_messages (thread_id, direction, body, segments, status, created_at) values
  (pg_temp.thread(21), 'in', 'Stop!', 1, 'delivered', now() - interval '4 days'),
  (pg_temp.thread(23), 'in', 'STOP', 1, 'delivered', now() - interval '4 days'),
  (pg_temp.thread(23), 'in', 'start', 1, 'delivered', now() - interval '3 days');
insert into public.transactional_sms (dedupe_key, profile_id, kind, body, to_phone, status, error_code, created_at) values
  ('t199-b1', pg_temp.u(22), 'new_job', 'x', pg_temp.phone(22), 'failed', '21610', now() - interval '2 days'),
  ('t199-b2', pg_temp.u(24), 'new_job', 'x', pg_temp.phone(24), 'failed', '21610', now() - interval '2 days'),
  ('t199-b3', pg_temp.u(24), 'new_job', 'x', pg_temp.phone(24), 'delivered', null, now() - interval '1 day');
select ok(public.backfill_sms_opt_outs() >= 3, 'the backfill adds records');
select is(public.backfill_sms_opt_outs(), 0, 'the backfill can be repeated');
select is((select string_agg(source, ',' order by phone) from public.sms_opt_outs where phone in (select pg_temp.phone(n) from generate_series(20, 24) n)),
  'consent_record,inbound,twilio_block', 'consent, stored keywords, and Twilio refusals are reconciled');
select is(pg_temp.blocked(20), true, 'an opt-out survives account deletion');
select is(pg_temp.blocked(23) or pg_temp.blocked(24), false, 'opt-outs that ended are not revived');
select is(public.sms_history_keyword('cancel my pickup?'), null, 'ordinary history is ignored');
select is(public.sms_history_keyword('Please stop texting me'), 'stop', 'plain requests in history count');

create temp table evidence as select jsonb_build_array(
  jsonb_build_object('phone', pg_temp.phone(7), 'at', now() - interval '1 day', 'sid', 'SM0199r1'),
  jsonb_build_object('phone', pg_temp.phone(6), 'at', now() - interval '1 day', 'sid', 'SM0199r2'),
  jsonb_build_object('phone', pg_temp.phone(8), 'at', now() - interval '1 day', 'sid', 'SM0199r3')) as j;
select is(public.reconcile_sms_opt_outs((select j from evidence)), '{"applied":false,"new":1,"already_recorded":1,"superseded":1}'::jsonb, 'a dry run counts');
select is(pg_temp.blocked(7), false, 'a dry run changes nothing');
select public.reconcile_sms_opt_outs((select j from evidence), true);
select is(pg_temp.blocked(7), true, 'reconciliation records a missed opt-out');
select is(pg_temp.blocked(8), false, 'reconciliation respects a later opt-in');
select is(public.reconcile_sms_opt_outs((select j from evidence), true) ->> 'new', '0', 'reconciliation can be repeated');
select is((select count(*)::int from public.audit_log where action = 'sms_opt_outs_reconciled'), 1, 'reconciliation is audited once');

select pg_temp.as_service();
select public.recover_inbound_sms(pg_temp.phone(4), 'STOP', 'SM0199rec', now() - interval '1 hour');
select pg_temp.clear_auth();
select is(pg_temp.blocked(4), true, 'a recovered STOP counts');

select * from finish();
rollback;
