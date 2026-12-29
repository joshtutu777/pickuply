-- Local Supabase only. Everything here is rolled back. Nothing is sent.

begin;
select no_plan();

create function pg_temp.u(n int) returns uuid language sql immutable as
$$ select ('c1970000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.phone(n int) returns text language sql immutable as
$$ select '+1555197' || lpad(n::text, 4, '0') $$;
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
create function pg_temp.as_service() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end;
$$;
create function pg_temp.clear_auth() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  perform set_config('request.jwt.claims', '', true);
end;
$$;

create function pg_temp.make_user(n int, user_role text default 'customer', consent boolean default true) returns void language plpgsql as $$
begin
  insert into auth.users (
    instance_id, id, aud, role, email, phone, encrypted_password, email_confirmed_at, phone_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
  ) values (
    '00000000-0000-0000-0000-000000000000', pg_temp.u(n), 'authenticated', 'authenticated',
    'm' || n || '@pickuply.test', pg_temp.phone(n), 'test-hash', now(), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
    pg_temp.u(n)::text, '', n || '-email-197', n || '-recovery-197'
  );
  update public.profiles
  set role = user_role::public.profile_role, first_name = 'Test', last_name = 'Person',
      full_name = 'Test Person ' || n, phone = pg_temp.phone(n), is_test = false
  where id = pg_temp.u(n);
  insert into public.notification_preferences (profile_id, sms_enabled, promotional_sms)
  values (pg_temp.u(n), consent, true)
  on conflict (profile_id) do update set sms_enabled = consent, promotional_sms = true;
  if consent then
    insert into public.sms_consents (profile_id, disclosure_version, source) values (pg_temp.u(n), '2026-11-26', 'login');
  else
    delete from public.sms_consents where profile_id = pg_temp.u(n);
  end if;
end;
$$;

create function pg_temp.make_driver(n int, zip text, driver_state text default 'active') returns void language plpgsql as $$
begin
  perform pg_temp.make_user(n, case when driver_state in ('applied', 'pending_review') then 'customer' else 'driver' end);
  insert into public.drivers (profile_id, status, zone_id, home_zip, service_level, services, is_online,
    license_url, license_expires, insurance_url, insurance_expires)
  values (pg_temp.u(n), driver_state::public.driver_status,
    case when zip like '75%' then null else (select id from public.zones where slug = 'west_metro') end,
    zip, 'full', array['delivery', 'junk']::public.job_service[], false,
    pg_temp.u(n) || '/license.jpg', current_date + 400, pg_temp.u(n) || '/insurance.jpg', current_date + 300);
  if zip like '75%' and driver_state = 'active' then
    update public.driver_markets set status = 'approved', approved_at = now() where driver_id = pg_temp.u(n);
  end if;
end;
$$;
create function pg_temp.join_market(n int, market uuid, membership text) returns void language sql as $$
  insert into public.driver_markets (driver_id, market_id, status) values (pg_temp.u(n), market, membership)
  on conflict (driver_id, market_id) do update set status = excluded.status;
$$;
create function pg_temp.make_job(n int, customer int, area text, age interval) returns void language sql as $$
  insert into public.jobs (id, customer_id, service, status, pickup_area, dropoff_area, description,
    pieces, size, item_value_cents, stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents, created_at)
  values (pg_temp.u(n), pg_temp.u(customer), 'delivery', 'open', area, area, 'couch',
    1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000, now() - age);
$$;

create function pg_temp.aud(chosen_status text, variadic chosen uuid[]) returns jsonb language sql immutable as
$$ select jsonb_build_object('kind', 'drivers', 'market_ids', to_jsonb(chosen), 'driver_status', chosen_status) $$;
create function pg_temp.person(n int) returns jsonb language sql immutable as
$$ select jsonb_build_object('kind', 'person', 'ids', jsonb_build_array(pg_temp.u(n))) $$;
create function pg_temp.zones(n int) returns text[] language sql as
$$ select public.sms_recipient_time_zones(pg_temp.u(n)) $$;
create function pg_temp.reached(n int, purpose text default 'promotional') returns int language sql as
$$ select count(*)::int from public.sms_audience_rows(false, purpose, pg_temp.person(n)) $$;
-- A clock time tomorrow in Eastern, inside the 30 days a campaign may wait.
create function pg_temp.eastern(clock time) returns timestamptz language sql stable as
$$ select (((now() at time zone 'America/New_York')::date + 1) + clock) at time zone 'America/New_York' $$;
create function pg_temp.promo(audience jsonb, at timestamptz, note text default 'Hello') returns uuid language sql as
$$ select public.admin_save_sms_campaign('promotional', 'Pickuply: ' || note || '. Reply STOP to opt out.', audience, at, true) $$;
create function pg_temp.inbound(n int, body text, sid text, keyword text) returns boolean language plpgsql as $$
declare duplicate boolean;
begin
  perform pg_temp.as_service();
  duplicate := public.record_inbound_sms(pg_temp.phone(n), body, sid, keyword);
  perform pg_temp.clear_auth();
  return duplicate;
end;
$$;
create function pg_temp.flag(n int) returns boolean language sql as
$$ select opted_out from public.sms_threads where phone = pg_temp.phone(n) $$;
-- A zone where the local hour right now is in [low, high).
create function pg_temp.zone_now(low int, high int) returns text language sql stable as $$
  select name from pg_timezone_names
  where name ~ '^(Asia|Pacific|Europe|Africa)/[A-Za-z_]+$' and extract(hour from timezone(name, now())) >= low
    and extract(hour from timezone(name, now())) < high
  order by name limit 1
$$;

update public.platform_settings set sms_enabled = true where id = 1;
update public.sms_campaigns set status = 'canceled' where status = 'scheduled';
-- Other people in a local database stay out of these audiences.
update public.notification_preferences set promotional_sms = false where promotional_sms;
select public.set_market_activation_lock('dallas-fort-worth', false, 'Local test fixture only');
select public.set_market_stage_authorization('dallas-fort-worth', s, true, 'Local test fixture only')
from unnest(array['driver_approval', 'customer_requests']) s;
update public.markets set requests_open = true where id = pg_temp.dfw();

select pg_temp.make_user(1, 'admin');
select pg_temp.make_user(2);                                   -- no jobs
select pg_temp.make_user(3);                                   -- Georgia, then Dallas
select pg_temp.make_job(300, 3, 'Austell, 30106', interval '2 days');
select pg_temp.make_job(301, 3, 'Dallas, 75201', interval '1 day');
select pg_temp.make_user(4);                                   -- Dallas, then Georgia
select pg_temp.make_job(400, 4, 'Dallas, 75201', interval '2 days');
select pg_temp.make_job(401, 4, 'Austell, 30106', interval '1 day');
select pg_temp.make_driver(10, '30106');                       -- Georgia
select pg_temp.make_driver(11, '75201');                       -- Dallas
select pg_temp.make_driver(12, '30106');                       -- Georgia, later Dallas too
select pg_temp.make_driver(13, '75201', 'pending_review');     -- Dallas applicant

-- ---------------------------------------------------------------- recipient zones

select is(pg_temp.zones(2), '{America/New_York}', 'a customer without jobs falls back to Eastern');
select is(pg_temp.zones(3), '{America/Chicago}', 'a customer uses the market of the latest job');
select is(pg_temp.zones(4), '{America/New_York}', 'an older job in another market does not count');
select is(pg_temp.zones(10), '{America/New_York}', 'a Georgia driver uses Eastern');
select is(pg_temp.zones(11), '{America/Chicago}', 'a Dallas driver uses Central');
select is(pg_temp.zones(13), '{America/Chicago}', 'a Dallas applicant uses Central');
select is(pg_temp.zones(999), '{America/New_York}', 'an unknown person falls back to Eastern');
select is((select count(*)::int from unnest(array[2, 3, 4, 10, 11, 13]) n where pg_temp.zones(n) <> array[public.profile_timezone(pg_temp.u(n))]), 0,
  'one-market people match the 0189 zone');

-- ---------------------------------------------------------------- the window

select is(public.sms_next_send_time('{America/New_York}', '2027-01-12 13:00+00'), '2027-01-12 13:00+00'::timestamptz, '8:00 AM Eastern is open');
select is(public.sms_next_send_time('{America/New_York}', '2027-01-13 01:59+00'), '2027-01-13 01:59+00'::timestamptz, '8:59 PM Eastern is open');
select is(public.sms_next_send_time('{America/New_York}', '2027-01-13 02:00+00'), '2027-01-13 13:00+00'::timestamptz, '9:00 PM Eastern waits for the next morning');
select is(public.sms_next_send_time('{America/New_York}', '2027-03-14 03:00+00'), '2027-03-14 12:00+00'::timestamptz, 'the wait follows spring forward');
select is(public.sms_next_send_time('{America/Chicago}', '2027-11-07 03:00+00'), '2027-11-07 14:00+00'::timestamptz, 'the wait follows fall back');
select is(public.sms_next_send_time('{America/Chicago}', '2027-01-13 02:30+00'), '2027-01-13 02:30+00'::timestamptz, '8:30 PM Central is open');
select is(public.sms_next_send_time('{America/New_York,America/Chicago}', '2027-01-12 13:30+00'), '2027-01-12 14:00+00'::timestamptz, 'two zones wait for the later morning');
select is(public.sms_next_send_time('{America/Chicago,America/New_York}', '2027-01-13 02:30+00'), '2027-01-13 14:00+00'::timestamptz, 'two zones close at the earlier evening');
select is(public.sms_next_send_time('{America/New_York,America/Chicago}', '2027-01-12 18:00+00'), '2027-01-12 18:00+00'::timestamptz, 'midday is open in both');
select is(public.sms_next_send_time('{Etc/GMT,Etc/GMT+8,Etc/GMT-8}', '2027-01-12 12:00+00'), null, 'zones with no shared hours have no send time');

-- ---------------------------------------------------------------- scheduling

select pg_temp.as_user(1);
set local role authenticated;
select is(public.admin_sms_time_zones('promotional', pg_temp.aud('approved', pg_temp.ga())), '{America/New_York}', 'a Georgia audience is Eastern');
select is(public.admin_sms_time_zones('promotional', '{"kind":"drivers"}'), '{America/New_York}', 'an older driver audience is Eastern');
select is(public.admin_sms_time_zones('promotional', pg_temp.aud('approved', pg_temp.dfw(), pg_temp.ga())), '{America/New_York,America/Chicago}', 'two markets list Eastern first');
select is(public.admin_sms_time_zones('promotional', pg_temp.aud('approved', pg_temp.dfw()) || '{"kind":"online_drivers"}'), '{America/Chicago}', 'a chosen market counts before anyone is online');
select is(public.admin_sms_time_zones('promotional', '{"kind":"customers"}'), '{America/New_York,America/Chicago}', 'the customer audience covers each customer zone');
select throws_ok($$select public.sms_recipient_time_zones(pg_temp.u(3))$$, '42501', null, 'the zone helpers are internal');
select throws_ok($$select public.sms_audience_time_zones(false, 'promotional', '{"kind":"customers"}')$$, '42501', null, 'the audience helper is internal');

select throws_ok($$select pg_temp.promo(pg_temp.aud('approved', pg_temp.ga()), pg_temp.eastern('07:59'))$$, 'P0001', 'Choose a time between 8:00 AM and 9:00 PM Eastern.', 'Georgia keeps its morning limit and message');
select throws_ok($$select pg_temp.promo(pg_temp.aud('approved', pg_temp.ga()), pg_temp.eastern('21:00'))$$, 'P0001', 'Choose a time between 8:00 AM and 9:00 PM Eastern.', 'Georgia keeps its evening limit');
select lives_ok($$select pg_temp.promo(pg_temp.aud('approved', pg_temp.ga()), pg_temp.eastern('08:00'))$$, 'Georgia still accepts 8:00 AM Eastern');
select throws_ok($$select pg_temp.promo('{"kind":"nobody"}', pg_temp.eastern('03:00'))$$, 'P0001', 'Choose a time between 8:00 AM and 9:00 PM Eastern.', 'an invalid audience keeps the earlier order of errors');
select throws_ok($$select pg_temp.promo('{"kind":"nobody"}', pg_temp.eastern('12:00'))$$, 'P0001', 'choose an audience', 'an invalid audience is still refused');

select throws_ok($$select pg_temp.promo(pg_temp.aud('approved', pg_temp.dfw()), pg_temp.eastern('08:30'))$$, 'P0001', 'Choose a time between 8:00 AM and 9:00 PM Central.', 'Dallas refuses 7:30 AM Central');
select set_config('test.dfw', pg_temp.promo(pg_temp.aud('approved', pg_temp.dfw()), pg_temp.eastern('21:30'))::text, true);
select lives_ok($$select pg_temp.promo(pg_temp.person(3), pg_temp.eastern('21:30'))$$, 'a Dallas customer accepts 8:30 PM Central');
select throws_ok($$select pg_temp.promo(pg_temp.aud('approved', pg_temp.ga(), pg_temp.dfw()), pg_temp.eastern('08:30'))$$, 'P0001',
  'Choose a time between 8:00 AM and 9:00 PM in every recipient''s time zone (Eastern and Central).', 'two markets need both windows open');
select lives_ok($$select public.admin_save_sms_campaign('operational', 'Pickuply: Your documents expired.', pg_temp.person(3), pg_temp.eastern('03:00'), true)$$, 'operational texts have no window');

select throws_ok($$select public.admin_update_sms_campaign(current_setting('test.dfw')::uuid, 'Pickuply: Edited. Reply STOP to opt out.', pg_temp.eastern('08:30'))$$,
  'P0001', 'Choose a time between 8:00 AM and 9:00 PM Central.', 'editing checks the local window');
select lives_ok($$select public.admin_update_sms_campaign(current_setting('test.dfw')::uuid, 'Pickuply: Edited. Reply STOP to opt out.', pg_temp.eastern('21:45'))$$, 'editing accepts a local evening time');
reset role;
select pg_temp.clear_auth();
select is((select scheduled_for from public.sms_campaigns where id = current_setting('test.dfw')::uuid), pg_temp.eastern('21:45'), 'the Dallas campaign was saved and edited');

select pg_temp.as_user(2);
select throws_ok($$select public.admin_sms_time_zones('promotional', pg_temp.person(3))$$, 'P0001', 'only an admin can check text times', 'a customer cannot look up zones');
select pg_temp.clear_auth();
set local role anon;
select throws_ok($$select public.admin_sms_time_zones('promotional', '{"kind":"customers"}')$$, '42501', null, 'visitors cannot look up zones');
reset role;

-- ---------------------------------------------------------------- drivers in several markets

select pg_temp.join_market(12, pg_temp.dfw(), 'pending');
select is(pg_temp.zones(12), '{America/New_York,America/Chicago}', 'a pending second market counts');
select pg_temp.join_market(12, pg_temp.dfw(), 'approved');
select is(pg_temp.zones(12), '{America/New_York,America/Chicago}', 'an approved second market counts');
select is(public.sms_audience_time_zones(false, 'promotional', pg_temp.aud('approved', pg_temp.ga())), '{America/New_York,America/Chicago}', 'a recipient brings every market they belong to');
select is((select count(*)::int from public.sms_audience_rows(false, 'promotional', pg_temp.aud('approved', pg_temp.dfw())) where profile_id = pg_temp.u(10)), 0, 'market filters still leave out other markets');
select pg_temp.as_user(1);
select throws_ok($$select pg_temp.promo(pg_temp.person(12), pg_temp.eastern('20:59') + interval '2 minutes')$$, 'P0001',
  'Choose a time between 8:00 AM and 9:00 PM in every recipient''s time zone (Eastern and Central).', 'a two-market driver is refused when one window is closed');
select lives_ok($$select pg_temp.promo(pg_temp.person(12), pg_temp.eastern('09:00'))$$, 'a two-market driver is accepted when both are open');
select pg_temp.clear_auth();
select is((select send_after from public.announcement_sms_state(pg_temp.u(12), 'promotional', '2027-01-12 13:30+00')), '2027-01-12 14:00+00'::timestamptz, 'announcement texts wait for every market');
select is((select state from public.announcement_sms_state(pg_temp.u(12), 'promotional', '2027-01-12 18:00+00')), 'mocked', 'announcement texts go when every market is open');
select is((select send_after from public.announcement_sms_state(pg_temp.u(10), 'promotional', '2027-01-12 12:00+00')), '2027-01-12 13:00+00'::timestamptz, 'Georgia announcement texts are unchanged');
select pg_temp.join_market(12, pg_temp.dfw(), 'removed');
select is(pg_temp.zones(12), '{America/New_York}', 'a removed second market does not count');

-- ---------------------------------------------------------------- send time

-- claim_due_sms_campaign reads the clock, so this market's zone is chosen to be closed or open now.
update public.sms_campaigns set status = 'canceled' where status = 'scheduled';
insert into public.markets (id, slug, name, state_code, timezone, timezone_label, places_south, places_west, places_north, places_east)
values (pg_temp.u(500), 'clock-test', 'Clock Test', 'ZZ', pg_temp.zone_now(0, 6), 'XT', 10, 10, 11, 11);
select pg_temp.make_driver(20, '30106');
delete from public.driver_markets where driver_id = pg_temp.u(20);
insert into public.driver_markets (driver_id, market_id, status, is_home) values (pg_temp.u(20), pg_temp.u(500), 'pending', true);
insert into public.sms_campaigns (id, created_by, purpose, body, audience, audience_is_test, status, scheduled_for, estimated_count, confirmed) values
  (pg_temp.u(600), pg_temp.u(1), 'promotional', 'Pickuply: Night. Reply STOP to opt out.', pg_temp.person(20), false, 'scheduled', now() - interval '2 minutes', 1, true),
  (pg_temp.u(601), pg_temp.u(1), 'operational', 'Pickuply: Notice.', pg_temp.person(20), false, 'scheduled', now() - interval '1 minute', 1, true);

select pg_temp.as_service();
set local role service_role;
select set_config('test.claim', public.claim_due_sms_campaign()::text, true);
select is(public.claim_due_sms_campaign(), null, 'a closed promotional campaign is not claimed');
reset role;
select pg_temp.clear_auth();
select is(current_setting('test.claim')::jsonb ->> 'id', pg_temp.u(601)::text, 'the next campaign is claimed past a closed one');
select ok(not current_setting('test.claim')::jsonb ? 'timeZones', 'an operational claim is unchanged');
select is((select status from public.sms_campaigns where id = pg_temp.u(600)), 'scheduled', 'the closed campaign keeps waiting');
select is((select to_char(timezone(public.market_timezone(pg_temp.u(500)), scheduled_for), 'HH24:MI') from public.sms_campaigns where id = pg_temp.u(600)), '08:00', 'it waits for 8:00 AM local time');

update public.markets set timezone = pg_temp.zone_now(10, 18) where id = pg_temp.u(500);
update public.sms_campaigns set scheduled_for = now() - interval '1 minute' where id = pg_temp.u(600);
select pg_temp.as_service();
select set_config('test.claim', public.claim_due_sms_campaign()::text, true);
select pg_temp.clear_auth();
select is(current_setting('test.claim')::jsonb ->> 'id', pg_temp.u(600)::text, 'an open promotional campaign is claimed');
select is(current_setting('test.claim')::jsonb -> 'timeZones', jsonb_build_array(public.market_timezone(pg_temp.u(500))), 'the claim tells the dispatcher the zones');

-- ---------------------------------------------------------------- opt-out

select is(pg_temp.inbound(2, 'Please stop texting me', 'SM0197a', 'stop'), false, 'a natural-language opt-out is saved');
select ok((select bool_and(opted_out_at is not null) from public.sms_consents where profile_id = pg_temp.u(2)), 'the consent record is opted out');
select is((select sms_enabled from public.notification_preferences where profile_id = pg_temp.u(2)), false, 'optional texts are off');
select is(pg_temp.flag(2), true, 'the conversation is marked opted out');
select is(pg_temp.reached(2), 0, 'the person leaves promotional audiences');
select is(pg_temp.inbound(2, 'Please stop texting me', 'SM0197a', 'stop'), true, 'a repeated delivery is a duplicate');
select is((select count(*)::int from public.sms_messages where dedupe_key = 'auto:SM0197a'), 1, 'one confirmation is recorded');
select ok(exists (select 1 from public.notifications n join public.sms_messages m on n.dedupe_key = 'sms-help:' || m.id where m.provider_sid = 'SM0197a'), 'an admin still hears about a longer request');

select pg_temp.as_user(1);
select throws_ok($$select public.admin_prepare_sms_reply((select id from public.sms_threads where phone = pg_temp.phone(2)), 'Pickuply: Are you sure?')$$, 'P0001', 'This person opted out.', 'an admin cannot reply after an opt-out');
select pg_temp.clear_auth();

select pg_temp.inbound(2, 'START', 'SM0197b', 'start');
select is(pg_temp.flag(2), false, 'START clears the conversation');
select is(pg_temp.reached(2), 1, 'START restores the audience');
select pg_temp.inbound(2, 'Please stop texting me', 'SM0197a', 'stop');
select is(pg_temp.flag(2), false, 'a late duplicate does not undo START');

select pg_temp.inbound(4, 'Revoke', 'SM0197c', 'stop');
select ok(not exists (select 1 from public.notifications n join public.sms_messages m on n.dedupe_key = 'sms-help:' || m.id where m.provider_sid = 'SM0197c'), 'a plain keyword needs no admin alert');
select pg_temp.inbound(10, 'cancel my pickup?', 'SM0197d', 'message');
select is(pg_temp.flag(10), false, 'an ordinary message changes nothing');
select is(pg_temp.reached(10), 1, 'an ordinary sender stays in the audience');

-- Promotional texts without a consent row.
select pg_temp.make_user(5, 'customer', false);
select is(pg_temp.reached(5), 1, 'promotional consent alone reaches a person');
select pg_temp.inbound(5, 'opt out', 'SM0197e', 'stop');
select is(pg_temp.reached(5), 0, 'that person can opt out too');
select is((select state from public.announcement_sms_state(pg_temp.u(5), 'promotional', '2027-01-12 18:00+00')), 'skipped', 'announcement texts skip them');
select pg_temp.as_user(1);
select is((select opted_out from public.admin_sms_search(pg_temp.u(5)::text)), true, 'search shows the opt-out');
select pg_temp.clear_auth();

-- A number without an account.
select pg_temp.inbound(900, 'remove me', 'SM0197f', 'stop');
select is((select count(*)::int from public.sms_audience_rows(false, 'operational', jsonb_build_object('kind', 'phone', 'phone', pg_temp.phone(900)))), 0, 'a number without an account can opt out');

-- An opt-out during a send.
select pg_temp.inbound(20, 'STOP', 'SM0197g', 'stop');
select pg_temp.as_service();
select is(public.reserve_sms_message(pg_temp.u(600), pg_temp.u(20), pg_temp.phone(20), 'Pickuply: Night.', 1), null, 'an opt-out during a send stops that text');
select pg_temp.clear_auth();
select pg_temp.inbound(20, 'UNSTOP', 'SM0197h', 'start');
select pg_temp.as_service();
select isnt(public.reserve_sms_message(pg_temp.u(600), pg_temp.u(20), pg_temp.phone(20), 'Pickuply: Night.', 1), null, 'other texts are reserved as before');
select pg_temp.clear_auth();

select * from finish();
rollback;
