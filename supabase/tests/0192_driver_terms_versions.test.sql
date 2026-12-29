-- Local Supabase only. Everything here is rolled back.

begin;
select no_plan();

create function pg_temp.u(n int) returns uuid language sql immutable as
$$ select ('c1920000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;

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
  perform set_config('pickuply.driver_application', '', true);
  perform set_config('pickuply.driver_online', '', true);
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
    't' || n || '@pickuply.test', '+1555192' || lpad(n::text, 4, '0'), 'test-hash', now(), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
    pg_temp.u(n)::text, '', n || '-email-192', n || '-recovery-192'
  );
  update public.profiles
  set role = user_role::public.profile_role, first_name = 'Test', last_name = 'Person',
      full_name = 'Test Person', phone = '+1555192' || lpad(n::text, 4, '0')
  where id = pg_temp.u(n);
end;
$$;

create function pg_temp.make_driver(n int, accepted text default null, driver_state text default 'active') returns void language plpgsql as $$
begin
  perform pg_temp.make_user(n, case when driver_state = 'active' then 'driver' else 'customer' end);
  insert into public.drivers (profile_id, status, zone_id, home_zip, service_level, services, is_online,
    license_url, license_expires, insurance_url, insurance_expires, terms_version, terms_accepted_at, agreement_signed_at)
  values (pg_temp.u(n), driver_state::public.driver_status, (select id from public.zones where slug = 'west_metro'),
    '30106', 'full', array['delivery']::public.job_service[], false,
    pg_temp.u(n) || '/license.jpg', current_date + 400, pg_temp.u(n) || '/insurance.jpg', current_date + 300,
    accepted, case when accepted is not null then '2026-11-01 12:00+00'::timestamptz end,
    case when accepted is not null then '2026-11-01 12:00+00'::timestamptz end);
end;
$$;

create function pg_temp.application(n int, shown text default null) returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('first_name', 'Test', 'last_name', 'Driver', 'contact_ok', 'true',
    'terms_ok', 'true', 'terms_version', shown,
    'email', 'applicant' || n || '@example.com', 'home_city', 'Hometown', 'home_zip', '30106',
    'service_level', 'full', 'vehicle_type', 'pickup', 'photo_path', pg_temp.u(n) || '/profile.jpg',
    'license_path', pg_temp.u(n) || '/license.jpg', 'license_expires', (current_date + 400)::text));
$$;

create function pg_temp.stored(n int) returns text language sql security definer as
$$ select terms_version from public.drivers where profile_id = pg_temp.u(n) $$;
create function pg_temp.kept_time(n int) returns boolean language sql security definer as
$$ select terms_accepted_at = '2026-11-01 12:00+00' from public.drivers where profile_id = pg_temp.u(n) $$;
create function pg_temp.history(n int) returns text language sql security definer as
$$ select coalesce(string_agg(version || ':' || source || ':' || version_confirmed, ',' order by version), '')
   from public.driver_terms_acceptances where driver_id = pg_temp.u(n) $$;
create function pg_temp.h(c text) returns text language sql immutable as $$ select repeat(c, 64) $$;

-- ---------------------------------------------------------------- seed and access

select is((select string_agg(version || '=' || status, ',' order by version) from public.driver_terms_versions),
  'driver-terms-v1=retired,driver-terms-v2=published,driver-terms-v3=draft', 'v2 is current and v3 is a draft');
select ok((select bool_and(is_material) from public.driver_terms_versions), 'seeded versions are material');
select ok(not exists (
  select 1 from pg_proc where pronamespace = 'public'::regnamespace
    and prosrc like '%''driver-terms-v2''%' and proname <> 'confirmed_driver_terms_version'
), 'no other function hardcodes the current version');
select ok(not exists (
  select 1 from public.driver_terms_acceptances a join public.drivers d on d.profile_id = a.driver_id
  where a.source = 'backfill' and a.version = d.terms_version and a.accepted_at is distinct from d.terms_accepted_at
), 'backfilled times match the driver rows');

select ok(not has_function_privilege(r, 'public.publish_driver_terms(text, text, text, boolean)', 'execute'),
  r || ' cannot publish') from unnest(array['anon', 'authenticated', 'service_role']) r;
select ok(not has_function_privilege(r, 'public.record_driver_terms_acceptance(uuid, text, text)', 'execute'),
  r || ' cannot write acceptance records directly') from unnest(array['anon', 'authenticated', 'service_role']) r;
select ok(not has_table_privilege(r, t, 'insert, update, delete, truncate'), r || ' cannot write ' || t)
from unnest(array['anon', 'authenticated', 'service_role']) r,
  unnest(array['public.driver_terms_versions', 'public.driver_terms_acceptances']) t;

set local role anon;
select is((select version || ' ' || sufficient_versions::text from public.current_driver_terms()),
  'driver-terms-v2 {driver-terms-v2}', 'visitors can read the current version');
select is((select count(*)::int from public.driver_terms_versions where status = 'draft'), 0, 'visitors cannot see drafts');
select throws_ok($$select * from public.driver_terms_acceptances$$, '42501', null, 'visitors cannot read acceptances');
select throws_ok($$select public.accept_driver_terms('driver-terms-v2')$$, '42501', null, 'visitors cannot accept');
reset role;

select pg_temp.make_user(1, 'admin');
select pg_temp.make_driver(2, 'driver-terms-v2');
select pg_temp.make_driver(3, 'driver-terms-v1');
select pg_temp.make_driver(4);
select pg_temp.make_user(5);
select pg_temp.make_user(6);
select pg_temp.make_driver(7, 'driver-terms-v2', 'pending_review');
select pg_temp.make_user(8);

-- ---------------------------------------------------------------- while v2 is current

select pg_temp.as_user(2);
set local role authenticated;
select lives_ok($$select public.accept_driver_terms('driver-terms-v2')$$, 'accepting v2 again succeeds');
select lives_ok($$select public.accept_driver_terms()$$, 'the old call still works on v2');
select ok(pg_temp.kept_time(2), 'repeat acceptance keeps the original time');
select is(pg_temp.history(2), '', 'repeat acceptance adds no history');
select lives_ok($$select public.set_driver_online(true)$$, 'an existing v2 driver can go Online');
reset role;

select pg_temp.as_user(3);
set local role authenticated;
select throws_ok($$select public.set_driver_online(true)$$, 'P0001', 'Accept the Driver Terms to go Online.', 'v1 is still not enough');
select throws_ok($$update public.drivers set terms_version = 'driver-terms-v2' where profile_id = pg_temp.u(3)$$,
  'P0001', 'use accept_driver_terms to accept the Driver Terms', 'a driver cannot write acceptance directly');
select throws_ok($$select public.accept_driver_terms('driver-terms-v1')$$, 'P0001',
  'The Driver Terms have changed. Reload the page and review them again.', 'a retired version is refused');
select throws_ok($$select public.accept_driver_terms('driver-terms-v3')$$, 'P0001',
  'The Driver Terms have changed. Reload the page and review them again.', 'a draft version is refused');
select throws_ok($$select public.accept_driver_terms(null)$$, 'P0001',
  'The Driver Terms have changed. Reload the page and review them again.', 'the new call requires a version');
select is(pg_temp.stored(3), 'driver-terms-v1', 'refused calls change nothing');
select lives_ok($$select public.accept_driver_terms('driver-terms-v2')$$, 'the shown version is accepted');
select lives_ok($$select public.accept_driver_terms('driver-terms-v2')$$, 'a second click succeeds');
select is(pg_temp.history(3), 'driver-terms-v2:dashboard:true', 'one confirmed acceptance is recorded');
select ok((select a.accepted_at = d.terms_accepted_at and a.content_hash = v.content_hash
  from public.driver_terms_acceptances a
  join public.drivers d on d.profile_id = a.driver_id
  join public.driver_terms_versions v on v.version = a.version
  where a.driver_id = pg_temp.u(3)), 'history matches the driver row and the document hash');
select lives_ok($$select public.set_driver_online(true)$$, 'accepting unlocks Online');
reset role;

select pg_temp.as_user(4);
set local role authenticated;
select lives_ok($$select public.accept_driver_terms()$$, 'the old call records v2');
select is(pg_temp.history(4), 'driver-terms-v2:dashboard:false', 'the old call is marked unconfirmed');
select is((select count(*)::int from public.driver_terms_acceptances), 1, 'a driver sees only their own history');
reset role;

select pg_temp.as_user(5);
set local role authenticated;
select throws_ok($$select public.accept_driver_terms('driver-terms-v2')$$, 'P0001', 'driver profile not found', 'only drivers accept');
select throws_ok($$select public.submit_quick_application(pg_temp.application(5, 'driver-terms-v1'))$$, 'P0001',
  'The Driver Terms have changed. Reload the page and review them again.', 'an application with an old version is refused');
select lives_ok($$select public.submit_quick_application(pg_temp.application(5, 'driver-terms-v2'))$$, 'an application with v2 is saved');
select is(pg_temp.stored(5) || ' ' || pg_temp.history(5), 'driver-terms-v2 driver-terms-v2:application:true', 'the application records v2');
reset role;
select pg_temp.clear_auth();

select pg_temp.as_user(6);
select lives_ok($$select public.submit_quick_application(pg_temp.application(6))$$, 'the old application works on v2');
select is(pg_temp.history(6), 'driver-terms-v2:application:false', 'the old application is marked unconfirmed');
select pg_temp.clear_auth();

select pg_temp.as_user(7);
select lives_ok($$select public.submit_quick_application(pg_temp.application(7, 'driver-terms-v2'))$$, 'an application can be resubmitted');
select ok(pg_temp.kept_time(7), 'resubmitting keeps the original time');
select pg_temp.clear_auth();

select pg_temp.as_user(1);
set local role authenticated;
select is((select count(*)::int from public.driver_terms_acceptances where driver_id::text like 'c1920000%'), 4, 'an admin can read history');
reset role;
select throws_ok($$select public.publish_driver_terms('driver-terms-v3', pg_temp.h('a'), 'Local test fixture only')$$,
  'P0001', 'only the database owner can publish Driver Terms', 'an app session cannot publish');
select pg_temp.clear_auth();

-- ---------------------------------------------------------------- append-only and frozen

select throws_ok($$update public.driver_terms_acceptances set accepted_at = now() - interval '1 day'$$, 'P0001',
  'Driver Terms acceptance records cannot be changed or deleted', 'history cannot be edited');
select throws_ok($$delete from public.driver_terms_acceptances$$, 'P0001',
  'Driver Terms acceptance records cannot be changed or deleted', 'history cannot be deleted');
select throws_ok($$truncate public.driver_terms_acceptances$$, 'P0001',
  'Driver Terms acceptance records cannot be changed or deleted', 'history cannot be truncated');
select throws_ok($$update public.driver_terms_versions set content_hash = pg_temp.h('b') where version = 'driver-terms-v2'$$,
  'P0001', 'released Driver Terms cannot be changed', 'released content is frozen');
select throws_ok($$update public.driver_terms_versions set status = 'published' where version = 'driver-terms-v3'$$,
  'P0001', 'use publish_driver_terms to publish Driver Terms', 'a draft cannot be published by hand');
select throws_ok($$insert into public.driver_terms_versions (version, status) values ('driver-terms-x', 'published')$$,
  'P0001', 'add Driver Terms as a draft, then publish them', 'new versions start as drafts');

-- ---------------------------------------------------------------- material update

select throws_ok($$select public.publish_driver_terms('driver-terms-v3', pg_temp.h('a'), 'short')$$,
  'P0001', 'record who approved these Driver Terms and why', 'publishing needs a reason');
select throws_ok($$select public.publish_driver_terms('driver-terms-v3', 'nope', 'Local test fixture only')$$,
  'P0001', 'enter the SHA-256 content hash of the approved document', 'publishing needs a hash');
select throws_ok($$select public.publish_driver_terms('driver-terms-v1', pg_temp.h('a'), 'Local test fixture only')$$,
  'P0001', 'only a draft Driver Terms version can be published', 'a retired version cannot be republished');
update public.driver_terms_versions set effective_at = now() + interval '1 day' where version = 'driver-terms-v3';
select throws_ok($$select public.publish_driver_terms('driver-terms-v3', pg_temp.h('a'), 'Local test fixture only')$$,
  'P0001', 'publish these Driver Terms on or after their effective date', 'a future version waits');
update public.driver_terms_versions set effective_at = null, content_hash = pg_temp.h('a') where version = 'driver-terms-v3';
select throws_ok($$select public.publish_driver_terms('driver-terms-v3', pg_temp.h('b'), 'Local test fixture only')$$,
  'P0001', 'the content hash does not match this draft', 'the hash must match the draft');

select lives_ok($$select public.publish_driver_terms('driver-terms-v3', pg_temp.h('a'), 'Local test fixture only')$$, 'the owner can publish');
select lives_ok($$set constraints public.driver_terms_versions_exactly_one immediate$$, 'exactly one version is current');
set constraints public.driver_terms_versions_exactly_one deferred;
select is((select string_agg(version || '=' || status, ',' order by version) from public.driver_terms_versions),
  'driver-terms-v1=retired,driver-terms-v2=retired,driver-terms-v3=published', 'publishing retires the previous version');
select ok((select published_at = now() and effective_at = now() and is_material from public.driver_terms_versions
  where version = 'driver-terms-v3'), 'publish times are recorded');
select is((select data->>'previous_version' || '>' || (data->>'version') from public.audit_log
  where action = 'publish_driver_terms' and data->>'version' = 'driver-terms-v3'),
  'driver-terms-v2>driver-terms-v3', 'publishing is audited');
select ok(pg_temp.stored(2) = 'driver-terms-v2' and pg_temp.kept_time(2), 'publishing does not accept for drivers');

select pg_temp.as_user(2);
set local role authenticated;
select throws_ok($$select public.set_driver_online(true)$$, 'P0001', 'Accept the Driver Terms to go Online.', 'a material update needs acceptance');
select throws_ok($$select public.accept_driver_terms()$$, 'P0001',
  'The Driver Terms have changed. Reload the page and review them again.', 'the old call cannot accept v3');
select throws_ok($$select public.accept_driver_terms('driver-terms-v2')$$, 'P0001',
  'The Driver Terms have changed. Reload the page and review them again.', 'a stale page cannot accept v3');
select is(pg_temp.stored(2), 'driver-terms-v2', 'v3 was not recorded');
reset role;

select pg_temp.as_user(3);
select public.accept_driver_terms('driver-terms-v3');
select is(pg_temp.history(3), 'driver-terms-v2:dashboard:true,driver-terms-v3:dashboard:true', 'the earlier acceptance is kept');
select lives_ok($$select public.set_driver_online(true)$$, 'accepting v3 unlocks Online');
select pg_temp.clear_auth();

select pg_temp.as_user(8);
select throws_ok($$select public.submit_quick_application(pg_temp.application(8))$$, 'P0001',
  'The Driver Terms have changed. Reload the page and review them again.', 'the old application cannot accept v3');
select lives_ok($$select public.submit_quick_application(pg_temp.application(8, 'driver-terms-v3'))$$, 'an application with v3 is saved');
select is(pg_temp.stored(8), 'driver-terms-v3', 'the application records v3');
select pg_temp.clear_auth();
select pg_temp.as_user(7);
select public.submit_quick_application(pg_temp.application(7, 'driver-terms-v3'));
select is(pg_temp.history(7), 'driver-terms-v3:application:true', 'resubmitting records the new version');
select pg_temp.clear_auth();

-- ---------------------------------------------------------------- non-material update

insert into public.driver_terms_versions (version) values ('driver-terms-v3.1'), ('driver-terms-v3.2'), ('driver-terms-v4');
select public.publish_driver_terms('driver-terms-v3.1', pg_temp.h('c'), 'Local test fixture only', false);
select public.publish_driver_terms('driver-terms-v3.2', pg_temp.h('d'), 'Local test fixture only', false);
select is((select sufficient_versions from public.current_driver_terms()),
  array['driver-terms-v3.2', 'driver-terms-v3.1', 'driver-terms-v3'], 'non-material updates keep earlier acceptance');
select pg_temp.as_user(3);
select lives_ok($$select public.set_driver_online(true)$$, 'a v3 driver can still go Online');
select is(pg_temp.stored(3) || ' ' || pg_temp.history(3),
  'driver-terms-v3 driver-terms-v2:dashboard:true,driver-terms-v3:dashboard:true', 'no acceptance is invented for a minor update');
select throws_ok($$select public.accept_driver_terms('driver-terms-v3')$$, 'P0001',
  'The Driver Terms have changed. Reload the page and review them again.', 'a new acceptance still names the current version');
select pg_temp.as_user(2);
select throws_ok($$select public.set_driver_online(true)$$, 'P0001', 'Accept the Driver Terms to go Online.',
  'a minor update does not revive acceptance from before a material one');
select pg_temp.clear_auth();

select public.publish_driver_terms('driver-terms-v4', pg_temp.h('e'), 'Local test fixture only');
select is(public.sufficient_driver_terms_versions(), array['driver-terms-v4'], 'the next material update resets acceptance');
select ok(not public.driver_terms_sufficient(null), 'no acceptance is never enough');

-- ---------------------------------------------------------------- account removal

select lives_ok($$delete from public.drivers where profile_id = pg_temp.u(6)$$, 'deleting a test driver still works');
select is(pg_temp.history(6), '', 'history leaves with the deleted driver');

select * from finish();
rollback;
