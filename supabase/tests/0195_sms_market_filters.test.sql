-- Local Supabase only. Everything here is rolled back. Nothing is sent.

begin;
select no_plan();

create function pg_temp.u(n int) returns uuid language sql immutable as
$$ select ('c1950000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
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
  perform set_config('pickuply.driver_review', '', true);
end;
$$;

create function pg_temp.make_user(n int, user_role text default 'customer', lane boolean default false) returns void language plpgsql as $$
begin
  insert into auth.users (
    instance_id, id, aud, role, email, phone, encrypted_password, email_confirmed_at, phone_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
  ) values (
    '00000000-0000-0000-0000-000000000000', pg_temp.u(n), 'authenticated', 'authenticated',
    'm' || n || '@pickuply.test', '+1555195' || lpad(n::text, 4, '0'), 'test-hash', now(), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
    pg_temp.u(n)::text, '', n || '-email-195', n || '-recovery-195'
  );
  update public.profiles
  set role = user_role::public.profile_role, first_name = 'Test', last_name = 'Person',
      full_name = 'Test Person ' || n, phone = '+1555195' || lpad(n::text, 4, '0'), is_test = lane
  where id = pg_temp.u(n);
  insert into public.notification_preferences (profile_id, sms_enabled, promotional_sms)
  values (pg_temp.u(n), true, true)
  on conflict (profile_id) do update set sms_enabled = true, promotional_sms = true;
  insert into public.sms_consents (profile_id, disclosure_version, source)
  values (pg_temp.u(n), '2026-11-26', 'login');
end;
$$;

-- Applicants keep the customer role, as submit_quick_application leaves them.
create function pg_temp.make_driver(n int, zip text, driver_state text default 'active', lane boolean default false) returns void language plpgsql as $$
begin
  perform pg_temp.make_user(n, case when driver_state in ('applied', 'pending_review', 'removed') then 'customer' else 'driver' end, lane);
  insert into public.drivers (profile_id, status, zone_id, home_zip, service_level, services, is_online,
    license_url, license_expires, insurance_url, insurance_expires)
  values (pg_temp.u(n), driver_state::public.driver_status,
    case when zip like '75%' then null else (select id from public.zones where slug = 'west_metro') end,
    zip, 'full', array['delivery', 'junk']::public.job_service[], driver_state = 'active',
    pg_temp.u(n) || '/license.jpg', current_date + 400, pg_temp.u(n) || '/insurance.jpg', current_date + 300);
  if zip like '75%' and driver_state in ('active', 'approved_new') then
    update public.driver_markets set status = 'approved', approved_at = now() where driver_id = pg_temp.u(n);
  end if;
end;
$$;

create function pg_temp.join_market(n int, market uuid, membership text) returns void language sql as $$
  insert into public.driver_markets (driver_id, market_id, status) values (pg_temp.u(n), market, membership)
  on conflict (driver_id, market_id) do update set status = excluded.status;
$$;
create function pg_temp.suspend(n int) returns void language sql as $$
  insert into public.account_suspensions (profile_id, status, kind, reason, created_by)
  values (pg_temp.u(n), 'active', 'indefinite', 'Local test fixture', pg_temp.u(1));
$$;

create function pg_temp.aud(chosen_status text, variadic chosen uuid[]) returns jsonb language sql immutable as
$$ select jsonb_build_object('kind', 'drivers', 'market_ids', to_jsonb(chosen), 'driver_status', chosen_status) $$;
create function pg_temp.num(id uuid) returns int language sql immutable as
$$ select right(id::text, 12)::int $$;
-- Only this test's people, so rows already in a local database do not matter.
create function pg_temp.who(audience jsonb, purpose text default 'operational', lane boolean default false) returns int[] language sql as $$
  select coalesce(array_agg(pg_temp.num(profile_id) order by profile_id), '{}')
  from public.sms_audience_rows(lane, purpose, audience)
  where profile_id::text like 'c1950000-%';
$$;
create function pg_temp.total(audience jsonb) returns int language sql as
$$ select count(*)::int from public.sms_audience_rows(false, 'operational', audience) $$;
create function pg_temp.save(audience jsonb, body text default 'Pickuply: Jobs are open today.', confirmed boolean default true) returns uuid language sql as
$$ select public.admin_save_sms_campaign('operational', body, audience, now() + interval '1 hour', confirmed) $$;
create function pg_temp.sent_to(campaign uuid) returns int[] language plpgsql as $$
declare result int[];
begin
  update public.sms_campaigns set status = 'sending' where id = campaign;
  perform pg_temp.as_service();
  select coalesce(array_agg(pg_temp.num(profile_id) order by profile_id), '{}') into result
  from public.sms_campaign_recipients(campaign) where profile_id::text like 'c1950000-%';
  perform pg_temp.clear_auth();
  return result;
end;
$$;
create temp table saved (label text primary key, id uuid, n int);

update public.platform_settings set sms_enabled = true where id = 1;
-- With launch stages installed (0193), Dallas needs authorization before approvals.
do $$
begin
  if to_regprocedure('public.set_market_stage_authorization(text, text, boolean, text)') is not null then
    perform public.set_market_activation_lock('dallas-fort-worth', false, 'Local test fixture only');
    execute $q$select public.set_market_stage_authorization('dallas-fort-worth', 'driver_approval', true, 'Local test fixture only')$q$;
  end if;
end $$;
select pg_temp.make_user(1, 'admin');
select pg_temp.make_user(2);                                   -- customer
select pg_temp.make_driver(10, '30106');                       -- Georgia, online
select pg_temp.make_driver(11, '30106', 'approved_new');       -- Georgia, offline
select pg_temp.make_driver(12, '30106');                       -- Georgia and Dallas
select pg_temp.join_market(12, pg_temp.dfw(), 'approved');
select pg_temp.make_driver(13, '75201');                       -- Dallas
select pg_temp.make_driver(14, '30106');                       -- Georgia, waiting for Dallas
select pg_temp.join_market(14, pg_temp.dfw(), 'pending');
select pg_temp.make_driver(15, null);                          -- no ZIP, Georgia membership
select pg_temp.make_driver(20, '30106', 'pending_review');
select pg_temp.make_driver(21, '75201', 'pending_review');
select pg_temp.make_driver(22, '30106', 'applied');

-- ---------------------------------------------------------------- selection and isolation

select is(pg_temp.who(pg_temp.aud('approved', pg_temp.ga())), '{10,11,12,14,15}', 'Georgia approved drivers');
select is(pg_temp.who(pg_temp.aud('approved', pg_temp.dfw())), '{12,13}', 'Dallas approved drivers, with no Georgia-only driver');
select is(pg_temp.who(pg_temp.aud('approved', pg_temp.ga(), pg_temp.dfw())), '{10,11,12,13,14,15}', 'a driver in two chosen markets is counted once');
select is(pg_temp.who(pg_temp.aud('approved', pg_temp.dfw(), pg_temp.dfw())), '{12,13}', 'a repeated market is counted once');
select is(pg_temp.who(pg_temp.aud('approved', pg_temp.ga()) || '{"kind":"online_drivers"}'), '{10,12,14,15}', 'online drivers are limited to the chosen market');
select is(pg_temp.who(pg_temp.aud('approved', pg_temp.dfw()), 'promotional'), '{12,13}', 'promotional texts use the same markets');

-- ---------------------------------------------------------------- pending applicants

select is(pg_temp.who(pg_temp.aud('pending', pg_temp.ga())), '{20,22}', 'Georgia pending applicants');
select is(pg_temp.who(pg_temp.aud('pending', pg_temp.dfw())), '{14,21}', 'Dallas pending applicants include a request from another market');
select is(pg_temp.who(pg_temp.aud('pending', pg_temp.ga(), pg_temp.dfw())), '{14,20,21,22}', 'pending applicants in both markets');
select is(pg_temp.who(pg_temp.aud('both', pg_temp.ga(), pg_temp.dfw())), '{10,11,12,13,14,15,20,21,22}', 'approved and pending together, each person once');

-- ---------------------------------------------------------------- earlier audiences and customers

select is(pg_temp.who('{"kind":"drivers"}'), '{10,11,12,14,15}', 'a driver audience without markets is limited to Georgia');
select is(pg_temp.who('{"kind":"online_drivers"}'), '{10,12,14,15}', 'an online audience without markets is limited to Georgia');
select is(pg_temp.who('{"kind":"customers"}'), '{2,20,21,22}', 'the customer audience is unchanged');
select is(pg_temp.who(jsonb_build_object('kind', 'person', 'ids', jsonb_build_array(pg_temp.u(13)))), '{13}', 'one chosen person needs no market');
select is((select count(*)::int from public.sms_audience_rows(false, 'operational', '{"kind":"phone","phone":"+15551959999"}')), 1, 'an entered number is unchanged');

-- ---------------------------------------------------------------- exclusions

select pg_temp.make_driver(30, '30106');
select pg_temp.suspend(30);
select pg_temp.make_driver(31, '30106', 'pending_review');
select pg_temp.suspend(31);
select pg_temp.make_driver(32, '30106', 'paused');
select pg_temp.join_market(32, pg_temp.dfw(), 'pending');
select pg_temp.make_driver(33, '30106', 'removed');
select pg_temp.join_market(33, pg_temp.dfw(), 'pending');
select pg_temp.make_driver(34, '30106');
update public.drivers set driving_stopped_at = now() where profile_id = pg_temp.u(34);
select pg_temp.make_driver(35, '30106');
update public.profiles set blocked = true where id = pg_temp.u(35);
select pg_temp.make_driver(36, '30106');
update public.profiles set deleted_at = now() where id = pg_temp.u(36);
select pg_temp.make_driver(37, '30106');
select pg_temp.join_market(37, pg_temp.ga(), 'removed');
select pg_temp.make_driver(38, '75201');
select pg_temp.join_market(38, pg_temp.dfw(), 'paused');
select pg_temp.make_driver(39, '30106');
update public.sms_consents set opted_out_at = now() where profile_id = pg_temp.u(39);
select pg_temp.make_driver(40, '75201', 'pending_review');
update public.sms_consents set opted_out_at = now() where profile_id = pg_temp.u(40);
select pg_temp.make_driver(41, '30106');
update public.notification_preferences set sms_enabled = false, promotional_sms = false where profile_id = pg_temp.u(41);
select pg_temp.make_driver(42, '30106', 'active', true);
select pg_temp.make_user(43, 'admin', true);

select is(pg_temp.who(pg_temp.aud('both', pg_temp.ga(), pg_temp.dfw())), '{10,11,12,13,14,15,20,21,22}',
  'suspended, paused, removed, stopped, blocked, deleted, opted-out, and unconsented people are left out');
select is(pg_temp.who(pg_temp.aud('both', pg_temp.ga(), pg_temp.dfw()), 'promotional'), '{10,11,12,13,14,15,20,21,22}',
  'the same people are left out of promotional texts');
select ok(not 30 = any (pg_temp.who(pg_temp.aud('approved', pg_temp.ga()))), 'a suspended driver is left out');
select ok(not 39 = any (pg_temp.who(pg_temp.aud('approved', pg_temp.ga()))), 'an opted-out driver is left out');
select is(pg_temp.who(pg_temp.aud('approved', pg_temp.ga()), 'operational', true), '{42}', 'the test lane reaches only test drivers');
select pg_temp.join_market(37, pg_temp.dfw(), 'approved');
select is(pg_temp.who(pg_temp.aud('approved', pg_temp.dfw())), '{12,13,37}', 'removal from one market does not affect another');
delete from public.driver_markets where driver_id = pg_temp.u(37) and market_id = pg_temp.dfw();

-- ---------------------------------------------------------------- invalid filters

select throws_ok($$select pg_temp.who(pg_temp.aud('approved', pg_temp.u(999)))$$, 'P0001', 'A chosen market was not found.', 'an unknown market is refused');
select throws_ok($$select pg_temp.who(pg_temp.aud('approved', pg_temp.ga(), pg_temp.u(999)))$$, 'P0001', 'A chosen market was not found.', 'one unknown market refuses the whole audience');
select throws_ok($$select pg_temp.who('{"kind":"drivers","market_ids":["georgia"],"driver_status":"approved"}')$$, 'P0001', 'A chosen market was not found.', 'a malformed market id is refused');
select throws_ok($$select pg_temp.who('{"kind":"drivers","market_ids":[null],"driver_status":"approved"}')$$, 'P0001', 'A chosen market was not found.', 'a null market id is refused');
select throws_ok($$select pg_temp.who('{"kind":"drivers","market_ids":[],"driver_status":"approved"}')$$, 'P0001', 'Choose at least one market.', 'an empty market list is refused');
select throws_ok($$select pg_temp.who('{"kind":"drivers","market_ids":null,"driver_status":"approved"}')$$, 'P0001', 'Choose at least one market.', 'a null market list does not fall back to Georgia');
select throws_ok($$select pg_temp.who('{"kind":"drivers","driver_status":"pending"}')$$, 'P0001', 'Choose at least one market.', 'a status without markets is refused');
select throws_ok($$select pg_temp.who(jsonb_build_object('kind', 'drivers', 'market_ids', jsonb_build_array(pg_temp.ga())))$$, 'P0001', 'Choose approved drivers or pending applicants.', 'markets without a status are refused');
select throws_ok($$select pg_temp.who(pg_temp.aud('removed', pg_temp.ga()))$$, 'P0001', 'Choose approved drivers or pending applicants.', 'an unknown status is refused');
select throws_ok($$select pg_temp.who(pg_temp.aud('pending', pg_temp.ga()) || '{"kind":"online_drivers"}')$$, 'P0001', 'Only approved drivers can be chosen for an online driver text.', 'online audiences are approved drivers only');
select throws_ok($$select pg_temp.who(pg_temp.aud('approved', pg_temp.ga()) || '{"kind":"customers"}')$$, 'P0001', 'Markets can be chosen only for driver audiences.', 'a market filter on customers is refused instead of ignored');

-- ---------------------------------------------------------------- non-admin refusal

select pg_temp.as_user(10);
set local role authenticated;
select throws_ok($$select public.admin_sms_preview('operational', pg_temp.aud('approved', pg_temp.ga()))$$, 'P0001', 'only an admin can preview a text', 'a driver cannot preview');
select throws_ok($$select pg_temp.save(pg_temp.aud('approved', pg_temp.ga()))$$, 'P0001', 'only an admin can save a text', 'a driver cannot save');
select throws_ok($$select * from public.sms_audience_rows(false, 'operational', pg_temp.aud('approved', pg_temp.ga()))$$, '42501', null, 'a driver cannot read audience rows');
select throws_ok($$select public.sms_driver_matches(pg_temp.u(12), array[pg_temp.dfw()], 'approved')$$, '42501', null, 'a driver cannot probe memberships');
select throws_ok($$select public.sms_audience_markets('{}')$$, '42501', null, 'the filter helpers are internal');
select throws_ok($$select * from public.sms_campaign_recipients(pg_temp.u(1))$$, '42501', null, 'a driver cannot read recipients');
reset role;
select pg_temp.as_user(2);
select throws_ok($$select public.admin_sms_preview('operational', pg_temp.aud('approved', pg_temp.ga()))$$, 'P0001', 'only an admin can preview a text', 'a customer cannot preview');
select pg_temp.clear_auth();
set local role anon;
select throws_ok($$select public.admin_sms_preview('operational', pg_temp.aud('approved', pg_temp.ga()))$$, '42501', null, 'visitors cannot preview');
reset role;

-- ---------------------------------------------------------------- preview and save

insert into saved (label, n) values
  ('both', pg_temp.total(pg_temp.aud('approved', pg_temp.ga(), pg_temp.dfw()))),
  ('legacy', pg_temp.total('{"kind":"drivers"}'));

select pg_temp.as_user(43);
set local role authenticated;
select is((public.admin_sms_preview('operational', pg_temp.aud('approved', pg_temp.ga())) ->> 'count')::int >= 1, true, 'a test admin can preview');
select ok((public.admin_sms_preview('operational', pg_temp.aud('approved', pg_temp.ga())) -> 'names') ? 'Test Person 42', 'a test admin sees the test lane');
select ok(not (public.admin_sms_preview('operational', pg_temp.aud('approved', pg_temp.ga())) -> 'names') ? 'Test Person 10', 'a test admin does not see real drivers');
reset role;

select pg_temp.as_user(1);
set local role authenticated;
select is(public.admin_sms_preview('operational', pg_temp.aud('approved', pg_temp.dfw(), pg_temp.ga(), pg_temp.ga())) -> 'market_ids',
  to_jsonb(array(select m from unnest(array[pg_temp.ga(), pg_temp.dfw()]) m order by m)), 'the preview reports the markets it applied');
select is(public.admin_sms_preview('operational', pg_temp.aud('pending', pg_temp.ga())) ->> 'driver_status', 'pending', 'the preview reports the status it applied');
select ok(not public.admin_sms_preview('operational', '{"kind":"customers"}') ? 'market_ids', 'the customer preview is unchanged');
select throws_ok($$select public.admin_sms_preview('operational', pg_temp.aud('approved', pg_temp.u(999)))$$, 'P0001', 'A chosen market was not found.', 'preview refuses an unknown market');
select throws_ok($$select pg_temp.save(pg_temp.aud('approved', pg_temp.u(999)))$$, 'P0001', 'A chosen market was not found.', 'save refuses an unknown market');
select throws_ok($$select pg_temp.save(pg_temp.aud('approved', pg_temp.dfw()), 'Pickuply: Hello there.', false)$$, 'P0001', 'confirm send', 'saving needs confirmation');
select throws_ok($$select public.admin_save_sms_campaign('promotional', 'Pickuply: Hello. Reply STOP to opt out.', pg_temp.aud('approved', pg_temp.ga()),
  (((now() at time zone 'America/New_York')::date + 1) + time '22:00') at time zone 'America/New_York', true)$$,
  -- Since 0197 the message names every zone, because one of these drivers is also in Dallas.
  'P0001', 'Choose a time between 8:00 AM and 9:00 PM in every recipient''s time zone (Eastern and Central).', 'quiet hours still apply');
select set_config('test.both', pg_temp.save(pg_temp.aud('approved', pg_temp.dfw(), pg_temp.ga(), pg_temp.ga()) || '{"extra":1}')::text, true);
select throws_ok($$select pg_temp.save(pg_temp.aud('approved', pg_temp.ga(), pg_temp.dfw()))$$, 'P0001', 'That same text was just saved. Wait before sending it again.', 'the same markets in another order are a duplicate');
select set_config('test.pending', pg_temp.save(pg_temp.aud('pending', pg_temp.dfw()), 'Pickuply: Please finish your application.')::text, true);
select set_config('test.legacy', pg_temp.save('{"kind":"drivers"}', 'Pickuply: An older style text.')::text, true);
reset role;
select pg_temp.clear_auth();

select is((select estimated_count from public.sms_campaigns where id = current_setting('test.both')::uuid), (select n from saved where label = 'both'), 'the saved count matches the audience');
select is((select audience from public.sms_campaigns where id = current_setting('test.both')::uuid),
  pg_temp.aud('approved', variadic array(select m from unnest(array[pg_temp.ga(), pg_temp.dfw()]) m order by m)), 'the filters are stored once in a fixed form');
select is((select data ->> 'driver_status' from public.audit_log where target_id = current_setting('test.both')::uuid and action = 'admin_sms_campaign'), 'approved', 'the audit entry records the filters');
select is((select audience from public.sms_campaigns where id = current_setting('test.legacy')::uuid), '{"kind":"drivers"}'::jsonb, 'an audience from the earlier app is stored as sent');
select is((select estimated_count from public.sms_campaigns where id = current_setting('test.legacy')::uuid), (select n from saved where label = 'legacy'), 'the earlier app counts Georgia only');

-- One recipient still needs confirmation for a filtered audience.
select pg_temp.join_market(12, pg_temp.dfw(), 'paused');
select pg_temp.as_user(1);
select throws_ok($$select pg_temp.save(pg_temp.aud('approved', pg_temp.dfw()), 'Pickuply: One person.', false)$$, 'P0001', 'confirm send', 'even one recipient needs confirmation');
select pg_temp.clear_auth();
select pg_temp.join_market(12, pg_temp.dfw(), 'approved');

-- ---------------------------------------------------------------- send time

select pg_temp.suspend(10);
select pg_temp.join_market(13, pg_temp.dfw(), 'removed');
update public.sms_consents set opted_out_at = now() where profile_id = pg_temp.u(11);
select pg_temp.make_driver(16, '75201');
select pg_temp.join_market(14, pg_temp.dfw(), 'approved');
select pg_temp.make_driver(23, '75201', 'pending_review');

select is(pg_temp.sent_to(current_setting('test.both')::uuid), '{12,14,15,16}', 'a scheduled campaign is evaluated again at send time');
select is(pg_temp.sent_to(current_setting('test.pending')::uuid), '{21,23}', 'applicants approved since scheduling leave a pending campaign');
select is(pg_temp.sent_to(current_setting('test.legacy')::uuid), '{12,14,15}', 'an older scheduled campaign stays in Georgia');

select pg_temp.as_service();
set local role service_role;
select is((select row(role, driver_eligible, opted_out, suspended, is_test, sms_enabled)::text
  from public.sms_campaign_recipients(current_setting('test.pending')::uuid) where profile_id = pg_temp.u(21)),
  '(driver,t,f,f,f,t)', 'the dispatcher accepts a chosen applicant');
select is((select row(role, driver_eligible)::text
  from public.sms_campaign_recipients(current_setting('test.legacy')::uuid) where profile_id = pg_temp.u(12)),
  '(driver,t)', 'older campaigns report drivers as before');
reset role;
select pg_temp.clear_auth();

-- ---------------------------------------------------------------- limits

select pg_temp.as_user(1);
select pg_temp.save(pg_temp.aud('approved', pg_temp.ga()), 'Pickuply: Fourth text.');
select pg_temp.save(pg_temp.aud('approved', pg_temp.ga()), 'Pickuply: Fifth text.');
select throws_ok($$select pg_temp.save(pg_temp.aud('approved', pg_temp.ga()), 'Pickuply: Sixth text.')$$, 'P0001', 'That admin already sent 5 bulk texts this hour.', 'bulk limits still apply');
select pg_temp.clear_auth();

select * from finish();
rollback;
