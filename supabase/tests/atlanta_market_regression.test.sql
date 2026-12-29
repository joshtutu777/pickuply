-- Atlanta / Georgia regression lock. Run before and after multi-market migrations.
-- Local only. This file does not change hosted data.

begin;

select plan(17);

select is(
  (select count(*)::int from public.ga_zip_centroids),
  952,
  'Georgia keeps all 952 service ZIP codes'
);

select ok(
  exists (select 1 from public.ga_zip_centroids where zip = '30132' and city = 'Dallas'),
  'Dallas, Georgia 30132 stays in the Georgia ZIP table'
);

select ok(
  exists (select 1 from public.ga_zip_centroids where zip = '30157' and city = 'Dallas'),
  'Dallas, Georgia 30157 stays in the Georgia ZIP table'
);

select ok(
  exists (select 1 from public.ga_zip_centroids where zip = '31401'),
  'Savannah 31401 stays in statewide Georgia coverage'
);

select ok(
  exists (select 1 from public.ga_zip_centroids where zip = '30311'),
  'Atlanta 30311 stays in Georgia coverage'
);

select ok(
  not exists (select 1 from public.ga_zip_centroids where zip = '75201'),
  'Dallas, Texas 75201 is not stored in ga_zip_centroids'
);

select ok(
  not exists (select 1 from public.ga_zip_centroids where zip = '76102'),
  'Fort Worth 76102 is not stored in ga_zip_centroids'
);

select is(
  public.georgia_today(),
  (timezone('America/New_York', now()))::date,
  'Georgia document dates still use America/New_York'
);

select ok(
  public.booking_date_allowed('today'),
  'Georgia booking still allows today'
);

select ok(
  public.booking_date_allowed(to_char((timezone('America/New_York', now()))::date, 'YYYY-MM-DD')),
  'Georgia booking still uses the Eastern calendar day'
);

create or replace function pg_temp.make_user(uid uuid, email text)
returns void language plpgsql as $$
begin
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
  ) values (
    '00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated',
    email, 'test-hash', now(), '{"provider":"email","providers":["email"]}'::jsonb,
    '{}'::jsonb, now(), now(), uid::text, '', uid::text || '-email', uid::text || '-recovery'
  );
end;
$$;

select pg_temp.make_user('a1000000-0000-4000-8000-000000000001', 'atlanta-regression@pickuply.test');

update public.profiles
set role = 'customer', full_name = 'Atlanta Regression'
where id = 'a1000000-0000-4000-8000-000000000001';

select lives_ok(
  $$insert into public.jobs (
    id, customer_id, service, status, pickup_area, description, pieces, size, item_value_cents,
    stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents
  ) values (
    'a1000000-0000-4000-8000-000000000101',
    'a1000000-0000-4000-8000-000000000001',
    'delivery', 'requested', 'Atlanta, 30311', 'georgia pickup', 1, 'medium', 0,
    0, false, false, 'today', 'fixed', 3500
  )$$,
  'an Atlanta pickup ZIP is accepted'
);

select lives_ok(
  $$insert into public.jobs (
    id, customer_id, service, status, pickup_area, description, pieces, size, item_value_cents,
    stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents
  ) values (
    'a1000000-0000-4000-8000-000000000102',
    'a1000000-0000-4000-8000-000000000001',
    'delivery', 'requested', 'Savannah, 31401', 'savannah pickup', 1, 'medium', 0,
    0, false, false, 'today', 'fixed', 3500
  )$$,
  'a Savannah pickup ZIP is accepted'
);

select lives_ok(
  $$insert into public.jobs (
    id, customer_id, service, status, pickup_area, dropoff_area, description, pieces, size, item_value_cents,
    stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents
  ) values (
    'a1000000-0000-4000-8000-000000000103',
    'a1000000-0000-4000-8000-000000000001',
    'delivery', 'requested', 'Dallas, 30132', 'Hiram, 30141', 'dallas georgia pickup', 1, 'medium', 0,
    0, false, false, 'today', 'fixed', 3500
  )$$,
  'Dallas, Georgia remains a valid Georgia trip'
);

select throws_ok(
  $$insert into public.jobs (
    id, customer_id, service, status, pickup_area, description, pieces, size, item_value_cents,
    stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents
  ) values (
    'a1000000-0000-4000-8000-000000000104',
    'a1000000-0000-4000-8000-000000000001',
    'delivery', 'requested', 'Dallas, 75201', 'texas pickup', 1, 'medium', 0,
    0, false, false, 'today', 'fixed', 3500
  )$$,
  'P0001',
  null,
  'a Dallas, Texas pickup is rejected while Dallas requests stay closed'
);

select throws_ok(
  $$insert into public.jobs (
    id, customer_id, service, status, pickup_area, dropoff_area, description, pieces, size, item_value_cents,
    stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents
  ) values (
    'a1000000-0000-4000-8000-000000000105',
    'a1000000-0000-4000-8000-000000000001',
    'delivery', 'requested', 'Atlanta, 30311', 'Dallas, 75201', 'cross market dropoff', 1, 'medium', 0,
    0, false, false, 'today', 'fixed', 3500
  )$$,
  'P0001',
  null,
  'a Texas drop-off is rejected for a Georgia pickup'
);

select ok(
  exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'guard_georgia_zip'
  ),
  'the Georgia ZIP guard remains installed'
);

select ok(
  (select relrowsecurity from pg_class where oid = 'public.jobs'::regclass),
  'jobs keep row level security enabled'
);

select * from finish();

rollback;
