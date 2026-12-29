-- Local Supabase only. Everything here is rolled back.

begin;
select no_plan();

create function pg_temp.u(n int) returns uuid language sql immutable as
$$ select ('c1910000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.ph(n int) returns text language sql immutable as
$$ select '+1404191' || lpad(n::text, 4, '0') $$;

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
  perform set_config('pickuply.admin_pause', '', true);
  perform set_config('pickuply.release_phone', '', true);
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
    pg_temp.u(n)::text, '', n || '-email-191', n || '-recovery-191'
  );
  update public.profiles
  set role = user_role::public.profile_role, first_name = 'Test', last_name = 'Person', full_name = 'Test Person'
  where id = pg_temp.u(n);
end;
$$;

create function pg_temp.make_driver(n int, driver_state text default 'active') returns void language plpgsql as $$
begin
  perform pg_temp.make_user(n, case when driver_state in ('active', 'approved_new') then 'driver' else 'customer' end);
  insert into public.drivers (profile_id, status, zone_id, home_zip, service_level, services, is_online,
    license_url, license_expires, insurance_url, insurance_expires)
  values (pg_temp.u(n), driver_state::public.driver_status,
    (select id from public.zones where slug = 'west_metro'),
    '30106', 'full', array['delivery']::public.job_service[], false,
    pg_temp.u(n) || '/license.jpg', current_date + 400, pg_temp.u(n) || '/insurance.jpg', current_date + 300);
end;
$$;

create function pg_temp.make_job(n int, customer int) returns void language sql as $$
  insert into public.jobs (id, customer_id, service, status, pickup_area, description,
    pieces, size, item_value_cents, stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents)
  values (pg_temp.u(n), pg_temp.u(customer), 'delivery', 'open', 'Austell, 30106', 'couch',
    1, 'medium', 0, 0, false, false, 'asap', 'fixed', 5000);
$$;

-- Admin is user 1.
create function pg_temp.review(n int, decision text) returns void language plpgsql as $$
begin
  perform pg_temp.as_user(1);
  perform public.review_driver(pg_temp.u(n), decision, 'Reviewed in test', true);
  perform pg_temp.clear_auth();
end;
$$;
create function pg_temp.for_cause(n int, category text, span interval default interval '90 days') returns uuid language plpgsql as $$
declare made uuid;
begin
  perform pg_temp.as_user(1);
  made := public.remove_driver_for_cause(pg_temp.u(n), category, 'Misconduct in test', now() + span);
  perform pg_temp.clear_auth();
  return made;
end;
$$;
create function pg_temp.suspend(n int, span interval default null) returns void language plpgsql as $$
begin
  perform pg_temp.as_user(1);
  perform public.suspend_account(pg_temp.u(n), case when span is null then 'indefinite' else 'temporary' end,
    'Suspended in test', now() + span, null);
  perform pg_temp.clear_auth();
end;
$$;
create function pg_temp.due(n int) returns void language sql as $$
  insert into public.account_deletion_requests (profile_id, status, grace_ends_at)
  values (pg_temp.u(n), 'pending', now() - interval '1 minute');
$$;
create function pg_temp.del(n int) returns void language sql as $$
  select public.finish_account_deletion(pg_temp.u(n), null);
$$;
create function pg_temp.gone(n int) returns boolean language sql as $$
  select deleted_at is not null from public.profiles where id = pg_temp.u(n);
$$;
create function pg_temp.removal(n int) returns text language sql as $$
  select (r).category || '/' || (r).source from (select public.active_disciplinary_removal(pg_temp.u(n)) r) x;
$$;
create function pg_temp.stored(n int) returns text language sql as $$
  select category from public.phone_restrictions where source_profile_id = pg_temp.u(n) limit 1;
$$;
create function pg_temp.audits(n int, what text) returns int language sql as $$
  select count(*)::int from public.audit_log where target_id = pg_temp.u(n) and action = what;
$$;
create function pg_temp.held(n int) returns boolean language sql as $$
  select public.profile_phone_restricted(pg_temp.u(n));
$$;
create function pg_temp.past(n int, decision text, ago interval) returns void language sql as $$
  insert into public.audit_log (actor_id, action, target_type, target_id, data, created_at)
  values (pg_temp.u(1), 'review_driver', 'driver', pg_temp.u(n),
    jsonb_build_object('decision', decision, 'note', 'Earlier decision'), now() - ago);
$$;

delete from public.phone_restrictions;
update public.account_deletion_requests set status = 'cancelled' where status = 'pending';

-- ---------------------------------------------------------------- setup through Vault
-- This runs first: once the session setting is used it cannot be unset.

delete from vault.secrets where name in ('phone_hmac_secret', 'phone_hmac_secret_previous');
select is(public.phone_protection_state(), 'missing', 'no Vault secret means missing');
select throws_like($$select * from public.configure_phone_hmac('REPLACE_THIS_WITH_YOUR_REASON')$$,
  'replace the placeholder%', 'setup refuses the placeholder');
select throws_like($$select * from public.configure_phone_hmac('short')$$,
  'replace the placeholder%', 'setup refuses an empty reason');
insert into public.phone_restrictions (phone_hmac, expires_at) values ('orphan', now() + interval '1 day');
select throws_like($$select * from public.configure_phone_hmac('Initial setup for test')$$,
  '%active phone restrictions exist%', 'setup refuses to replace a lost secret while restrictions exist');
delete from public.phone_restrictions;
select is((select row(c.*)::text from public.configure_phone_hmac('Initial setup for test') c), '(t,t,0)',
  'setup returns only booleans and counts');
select ok(public.phone_hmac_secret() ~ '^[0-9a-f]{64}$', 'setup stores a 32-byte secret');
select ok(exists (select 1 from public.phone_hmac_keys where key_check = public.phone_hmac_key_check(public.phone_hmac_secret())),
  'setup records the key check');
select ok(exists (select 1 from public.audit_log where action = 'configure_phone_hmac'
  and data->>'reason' = 'Initial setup for test' and position(public.phone_hmac_secret() in data::text) = 0),
  'setup is audited without the secret');
select throws_ok($$select * from public.configure_phone_hmac('Initial setup for test')$$,
  'phone_hmac_secret is already configured', 'setup refuses a second run');

-- Rotation kept in Vault.
insert into public.phone_restrictions (phone_hmac, expires_at, key_check)
values (encode(extensions.hmac(pg_temp.ph(90), 'old-vault-key', 'sha256'), 'hex'), now() + interval '1 day',
  public.record_phone_hmac_key('old-vault-key'));
select is(public.phone_protection_state(), 'mismatch', 'a restriction from another secret is a mismatch');
select vault.create_secret('old-vault-key', 'phone_hmac_secret_previous', 'test') is not null;
select is(public.phone_protection_state(), 'ready', 'the previous secret in Vault covers rotation');
select ok(public.phone_is_restricted(pg_temp.ph(90)), 'an old restriction still matches after rotation');
delete from public.phone_restrictions;
delete from vault.secrets where name in ('phone_hmac_secret', 'phone_hmac_secret_previous');

-- ---------------------------------------------------------------- access
select set_config('pickuply.phone_hmac_secret', 'test-key-a', true);
select is(public.phone_protection_state(), 'ready', 'a different test secret works when nothing depends on the old one');
select throws_like($$select * from public.configure_phone_hmac('Initial setup for test')$$,
  '%is set in this session%', 'setup refuses while the session setting is used');

select pg_temp.make_user(1, 'admin');
select pg_temp.make_user(2);
select pg_temp.as_user(2);
set local role authenticated;
select throws_ok($$select public.remove_driver_for_cause(pg_temp.u(2), 'fraud', 'nope', now() + interval '1 day')$$,
  'only an admin can review drivers', 'customers cannot remove drivers');
select throws_ok($$select public.lift_disciplinary_removal(pg_temp.u(2), 'nope')$$,
  'only an admin can lift a removal', 'customers cannot lift removals');
select is(public.admin_phone_protection_status(), null, 'customers cannot read the protection state');
select throws_ok($$select * from public.phone_hmac_keys$$, '42501', null, 'key checks are private');
select throws_ok($$select public.phone_hmac_secret_previous()$$, '42501', null, 'the previous secret is private');
select throws_ok($$select * from public.configure_phone_hmac('Initial setup for test')$$, '42501', null, 'setup is owner only');
select throws_ok($$select public.profile_phone_restricted(pg_temp.u(2))$$, '42501', null, 'the profile check is internal');
select throws_ok($$delete from public.driver_disciplinary_removals$$, '42501', null, 'removals cannot be deleted directly');
reset role;
select pg_temp.clear_auth();

-- ---------------------------------------------------------------- no restriction
select pg_temp.del(2);
select ok(pg_temp.gone(2) and pg_temp.stored(2) is null, 'voluntary deletion creates no restriction');

select pg_temp.make_driver(3, 'pending_review');
select pg_temp.review(3, 'decline');
select is((select status::text from public.drivers where profile_id = pg_temp.u(3)), 'removed', 'decline still closes the application');
select pg_temp.del(3);
select is(pg_temp.stored(3), null, 'a declined application creates no restriction');

select pg_temp.make_driver(4, 'applied');
select pg_temp.del(4);
select is(pg_temp.stored(4), null, 'unfinished onboarding creates no restriction');

select pg_temp.make_driver(5, 'pending_review');
select pg_temp.review(5, 'remove');
select is(pg_temp.removal(5), null, 'the older remove call on a never-approved applicant is not disciplinary');
select is(pg_temp.audits(5, 'driver_removal_not_disciplinary'), 1, 'that outcome is audited');
select throws_like($$select pg_temp.for_cause(5, 'disciplinary')$$, 'this applicant was never approved%',
  'a never-approved applicant cannot get a disciplinary removal');
select pg_temp.clear_auth();

select pg_temp.make_driver(6, 'pending_review');
select pg_temp.review(6, 'pause');
select pg_temp.review(6, 'remove');
select is(pg_temp.removal(6), null, 'pausing an applicant first does not make it disciplinary');

select pg_temp.make_driver(7);
select pg_temp.review(7, 'decline');
select pg_temp.del(7);
select is(pg_temp.stored(7), null, 'decline never creates a restriction');

-- ---------------------------------------------------------------- disciplinary removal
select pg_temp.make_driver(10);
select throws_ok($$select pg_temp.for_cause(10, 'missing_documents')$$, 'choose a removal category', 'the category must be a misconduct category');
select throws_ok($$select pg_temp.for_cause(10, 'fraud', interval '-1 day')$$, 'choose an end date within the next 3 years', 'the end date must be in the future');
select throws_ok($$select pg_temp.for_cause(10, 'fraud', interval '4 years')$$, 'choose an end date within the next 3 years', 'the end date is capped at 3 years');
select throws_ok($$select pg_temp.for_cause(10, 'fraud', null)$$, 'choose an end date within the next 3 years', 'the end date is required');
select pg_temp.as_user(1);
select throws_ok($$select public.remove_driver_for_cause(pg_temp.u(10), 'fraud', ' ', now() + interval '1 day')$$,
  'explain the removal in 3 to 500 characters', 'a reason is required');
set local role authenticated;
select isnt(public.remove_driver_for_cause(pg_temp.u(10), 'fraud', 'Forged insurance card', now() + interval '90 days'), null,
  'an admin removes a driver for cause');
select is((select count(*)::int from public.driver_disciplinary_removals where driver_id = pg_temp.u(10)), 1, 'an admin can read the removal');
reset role;
select pg_temp.clear_auth();
select is(pg_temp.removal(10), 'fraud/admin', 'the chosen category is stored');
select is((select created_by from public.driver_disciplinary_removals where driver_id = pg_temp.u(10)), pg_temp.u(1), 'the admin is stored');
select is(pg_temp.audits(10, 'disciplinary_removal'), 1, 'the removal is audited once');
select is(pg_temp.audits(10, 'review_driver'), 1, 'the usual review audit is kept');
select is((select status::text from public.drivers where profile_id = pg_temp.u(10)), 'removed', 'the status is still removed');

select pg_temp.as_user(10);
set local role authenticated;
select is((select count(*)::int from public.driver_disciplinary_removals), 0, 'the driver cannot read removal records');
reset role;
-- The same status change a new application makes.
select set_config('pickuply.driver_application', 'yes', true);
select lives_ok($$update public.drivers set status = 'pending_review' where profile_id = pg_temp.u(10)$$, 'the driver reapplies');
select pg_temp.clear_auth();
select pg_temp.review(10, 'decline');
select is(pg_temp.removal(10), 'fraud/admin', 'reapplying and a later decline do not clear the removal');

update public.profiles set phone = null where id = pg_temp.u(10);
select pg_temp.del(10);
select is(pg_temp.stored(10), 'fraud', 'deletion stores the restriction even if the profile phone was cleared');
select is((select expires_at from public.phone_restrictions where source_profile_id = pg_temp.u(10)), now() + interval '90 days',
  'the restriction keeps the chosen end date');
select is(pg_temp.audits(10, 'phone_restriction_recorded'), 1, 'the stored restriction is audited');
select is(pg_temp.audits(10, 'disciplinary_removal'), 1, 'history survives deletion');

select pg_temp.make_user(11, 'customer', 10);
select ok(pg_temp.held(11), 'the same phone on a new account is restricted');
select throws_like($$select pg_temp.make_job(100, 11)$$, 'This phone number cannot be used%', 'that account cannot post a request');
update public.profiles set phone = pg_temp.ph(99) where id = pg_temp.u(11);
select ok(pg_temp.held(11), 'editing the profile phone does not escape the restriction');
select pg_temp.as_user(11);
select ok(public.my_phone_restricted(), 'the account sees its restriction');
select throws_like($$select public.assert_driver_can_take_job(pg_temp.u(100), 'offer')$$, 'This phone number cannot be used%',
  'that account cannot take jobs');
select pg_temp.clear_auth();

select pg_temp.make_driver(12, 'pending_review');
select pg_temp.for_cause(12, 'fraud');
select is((select previously_approved from public.driver_disciplinary_removals where driver_id = pg_temp.u(12)), false,
  'an applicant can be removed explicitly for fraud');

select pg_temp.make_driver(13);
select pg_temp.review(13, 'remove');
select is(pg_temp.removal(13), 'disciplinary/legacy_call', 'the older remove call on an approved driver is disciplinary');
select is((select expires_at from public.driver_disciplinary_removals where driver_id = pg_temp.u(13)), now() + interval '3 years',
  'the older call keeps the 3-year length');
select pg_temp.review(13, 'approve_active');
select is(pg_temp.removal(13), null, 'approving the driver again ends the removal');
select is(pg_temp.audits(13, 'lift_disciplinary_removal'), 1, 'ending it is audited');
select pg_temp.review(13, 'request_changes');
select pg_temp.review(13, 'remove');
select is(pg_temp.removal(13), 'disciplinary/legacy_call', 'an earlier approval still counts');
select pg_temp.as_user(1);
select lives_ok($$select public.lift_disciplinary_removal(pg_temp.u(13), 'Appeal accepted')$$, 'an admin can lift a removal');
select pg_temp.clear_auth();
select pg_temp.del(13);
select is(pg_temp.stored(13), null, 'a lifted removal creates no restriction');

select pg_temp.make_driver(14);
select pg_temp.for_cause(14, 'safety');
update public.driver_disciplinary_removals set created_at = now() - interval '2 days', expires_at = now() - interval '1 day'
where driver_id = pg_temp.u(14);
select pg_temp.del(14);
select is(pg_temp.stored(14), null, 'an expired removal creates no restriction');

-- ---------------------------------------------------------------- suspensions
select pg_temp.make_user(20);
select pg_temp.suspend(20);
select pg_temp.as_user(1);
select throws_like($$select public.admin_release_account(pg_temp.u(20))$$, 'lift the restriction%', 'admin release cannot skip a suspension');
select throws_like($$select public.admin_remove_customer(pg_temp.u(20))$$, 'lift the restriction%', 'admin customer removal cannot skip a suspension');
select throws_like($$select public.admin_release_account(pg_temp.u(12))$$, 'lift the restriction%', 'admin release cannot skip a removal');
select pg_temp.clear_auth();
select pg_temp.del(20);
select is((select category || (expires_at = now() + interval '3 years')::text from public.phone_restrictions where source_profile_id = pg_temp.u(20)),
  'suspensiontrue', 'an indefinite suspension keeps the 3-year restriction');

select pg_temp.make_driver(21);
select pg_temp.for_cause(21, 'abuse');
select pg_temp.suspend(21, interval '2 days');
select pg_temp.del(21);
select is(pg_temp.stored(21), 'abuse', 'the longer of a suspension and a removal wins');

select pg_temp.make_user(22, 'customer', 20);
select pg_temp.suspend(22, interval '2 days');
select pg_temp.del(22);
select is(pg_temp.stored(20), 'suspension', 'a shorter restriction does not overwrite a longer one');

select pg_temp.make_user(23);
select pg_temp.suspend(23, interval '5 days');
update public.profiles set created_at = now() - interval '2 years' where id = pg_temp.u(23);
select pg_temp.as_user(23);
select public.decline_phone_owner();
select pg_temp.clear_auth();
select ok(public.phone_is_restricted(pg_temp.ph(23)), 'starting over with a reclaimed phone keeps the restriction');

select pg_temp.make_user(24);
select pg_temp.as_user(1);
select is(public.admin_remove_customer(pg_temp.u(24)), 'removed', 'an unrestricted customer can still be removed');
select pg_temp.clear_auth();

-- ---------------------------------------------------------------- history
select pg_temp.make_driver(30, 'removed');
select pg_temp.past(30, 'approve_active', interval '10 days');
select pg_temp.past(30, 'remove', interval '5 days');
select pg_temp.make_driver(31, 'removed');
select pg_temp.past(31, 'approve_active', interval '10 days');
select pg_temp.past(31, 'remove', interval '8 days');
select pg_temp.past(31, 'decline', interval '5 days');
select pg_temp.make_driver(32, 'removed');
select pg_temp.make_driver(33, 'removed');
select pg_temp.past(33, 'remove', interval '5 days');
select is(public.backfill_disciplinary_removals(), 1, 'backfill classifies one driver');
select is(pg_temp.removal(30), 'disciplinary/backfill', 'a latest remove decision is disciplinary');
select is(pg_temp.removal(31), null, 'a later decline is not disciplinary');
select is(pg_temp.removal(32), null, 'unknown history stays unrestricted');
select is(pg_temp.removal(33), null, 'a never-approved applicant stays unrestricted');
select is(public.backfill_disciplinary_removals(), 0, 'backfill can run again');

-- ---------------------------------------------------------------- lost secret
select pg_temp.make_user(40);
update public.profiles set created_at = now() - interval '30 days' where id = pg_temp.u(40);
update auth.users set created_at = now() - interval '30 days' where id = pg_temp.u(40);
select pg_temp.make_user(41);
select pg_temp.make_user(42);
select pg_temp.make_user(43);
select pg_temp.suspend(42);
select ok(not pg_temp.held(41), 'with the right secret other new accounts are free');

select set_config('pickuply.phone_hmac_secret', '', true);
select ok(not pg_temp.held(40), 'without the secret an established account keeps working');
select lives_ok($$select pg_temp.make_job(101, 40)$$, 'an established account can post a request');
select ok(pg_temp.held(41), 'without the secret a newer account is held');
select throws_like($$select pg_temp.make_job(102, 41)$$, 'This phone number cannot be used%', 'a held account cannot post a request');
update public.profiles set created_at = '2000-01-01' where id = pg_temp.u(41);
select ok(pg_temp.held(41), 'backdating the profile does not escape the hold');
select lives_ok($$select pg_temp.make_user(44)$$, 'sign-in records can still be created');

select pg_temp.due(42);
select pg_temp.due(43);
select lives_ok($$select public.process_due_deletions()$$, 'one blocked deletion does not stop the batch');
select lives_ok($$select public.process_due_deletions()$$, 'the batch can run again');
select ok(not pg_temp.gone(42), 'the restricted deletion waits');
select ok(pg_temp.gone(43), 'the next deletion in the batch finishes');
select is((select blockers from public.account_deletion_requests where profile_id = pg_temp.u(42)),
  array['phone_restriction_unavailable'], 'the waiting deletion shows why');
select is(pg_temp.audits(42, 'phone_protection_missing'), 1, 'the wait is audited once');
select pg_temp.as_user(1);
select throws_ok($$select public.complete_account_deletion(pg_temp.u(42))$$, 'phone restriction cannot be recorded',
  'an admin cannot finish that deletion either');
select is(public.admin_phone_protection_status()->>'state', 'missing', 'admins see the missing state');
select is(public.admin_phone_protection_status()->>'blocked_deletions', '1', 'admins see the waiting deletion');
select pg_temp.clear_auth();

select set_config('pickuply.phone_hmac_secret', 'test-key-b', true);
select ok(pg_temp.held(41) and not pg_temp.held(40), 'a wrong secret holds only newer accounts');
select throws_ok($$select pg_temp.del(42)$$, 'phone restriction cannot be recorded', 'a wrong secret blocks the deletion');
select pg_temp.as_user(1);
set local role authenticated;
select is(public.admin_phone_protection_status()->>'state', 'mismatch', 'admins see the mismatch state');
select is(public.admin_phone_protection_ready(), false, 'the older boolean check also warns');
reset role;
select pg_temp.clear_auth();

-- ---------------------------------------------------------------- rotation
select set_config('pickuply.phone_hmac_secret_previous', 'test-key-a', true);
select is(public.phone_protection_state(), 'ready', 'rotation with the previous secret is ready');
select ok(not pg_temp.held(41), 'newer accounts are free again');
select ok(public.phone_is_restricted(pg_temp.ph(20)), 'old restrictions still match');
select public.process_due_deletions();
select ok(pg_temp.gone(42), 'the waiting deletion finishes once the secret is back');
select is((select key_check from public.phone_restrictions where source_profile_id = pg_temp.u(42)),
  public.phone_hmac_key_check('test-key-b'), 'new restrictions use the new secret');
select pg_temp.as_user(1);
select is(public.admin_phone_protection_ready(), true, 'the older boolean check reports ready');
select pg_temp.clear_auth();

select set_config('pickuply.phone_hmac_secret_previous', '', true);
select is(public.phone_protection_state(), 'mismatch', 'dropping the previous secret early is caught');
update public.phone_restrictions set expires_at = now() - interval '1 second'
where key_check = public.phone_hmac_key_check('test-key-a');
select is(public.phone_protection_state(), 'ready', 'the previous secret can go after old restrictions expire');

select * from finish();
rollback;
