-- Synthetic payouts that 0166 and 0167 expect. Loaded inside each test's transaction.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
)
select '00000000-0000-0000-0000-000000000000', id::uuid, 'authenticated', 'authenticated',
  email, 'test-hash', now(), '{"provider":"email","providers":["email"]}'::jsonb,
  '{}'::jsonb, now(), now(), id, '', id || '-email', id || '-recovery'
from (values
  ('a1650000-0000-4000-8000-000000000001', 'shot-customer@pickuply.test'),
  ('1329f574-7068-4d02-b13b-8050505b87b1', 'shot-driver@pickuply.test')
) u(id, email);
update public.profiles set role = 'customer', full_name = 'Fixture Customer', is_test = true where id = 'a1650000-0000-4000-8000-000000000001';
update public.profiles set role = 'driver', full_name = 'Fixture Driver', is_test = true where id = '1329f574-7068-4d02-b13b-8050505b87b1';
insert into public.drivers (profile_id, status, zone_id, is_online)
values ('1329f574-7068-4d02-b13b-8050505b87b1', 'active', (select id from public.zones limit 1), true);
insert into public.driver_connect_accounts (driver_id, stripe_account_id, payouts_enabled, details_submitted, livemode, transfers_active)
values ('1329f574-7068-4d02-b13b-8050505b87b1', 'acct_localshot', true, true, false, true);
insert into public.jobs (
  id, customer_id, service, status, pickup_area, description, pieces, size, item_value_cents,
  stairs_pickup, elevator, help_loading, preferred_date, pricing_method, offer_cents
)
select ('a1650000-0000-4000-8000-00000000010' || n)::uuid, 'a1650000-0000-4000-8000-000000000001', 'delivery', 'open',
  'Atlanta, 30306', 'fixture', 1, 'medium', 0, 0, false, false, 'asap', 'fixed', 12000
from generate_series(1, 3) n;
update public.jobs
set status = 'completed', payment_status = 'captured', captured_cents = 12000, assigned_driver_id = '1329f574-7068-4d02-b13b-8050505b87b1'
where customer_id = 'a1650000-0000-4000-8000-000000000001';
insert into public.ledger_entries (id, job_id, driver_id, amount_cents, status, stripe_transfer_id, transfer_status, available_on)
select ('a1650000-0000-4000-8000-00000000020' || n)::uuid, ('a1650000-0000-4000-8000-00000000010' || n)::uuid,
  '1329f574-7068-4d02-b13b-8050505b87b1', cents, 'transferred', transfer, 'created', now() - interval '2 days'
from (values (1, 7225, 'tr_localshota'), (2, 8500, 'tr_localshotb'), (3, 3000, 'tr_localshotc')) l(n, cents, transfer);
insert into public.driver_bank_payouts (stripe_payout_id, driver_id, amount_cents, status, method, automatic, arrival_date, paid_at, livemode, balance_transaction)
values
  ('po_localshotpaid', '1329f574-7068-4d02-b13b-8050505b87b1', 15725, 'paid', 'standard', false, '2026-12-04', now() - interval '1 day', false, 'txn_localpaid157'),
  ('po_localshotpend', '1329f574-7068-4d02-b13b-8050505b87b1', 3000, 'pending', 'standard', false, '2026-12-08', null, false, null);
insert into public.driver_payout_allocations (stripe_payout_id, ledger_id, amount_cents)
values
  ('po_localshotpaid', 'a1650000-0000-4000-8000-000000000201', 7225),
  ('po_localshotpaid', 'a1650000-0000-4000-8000-000000000202', 8500),
  ('po_localshotpend', 'a1650000-0000-4000-8000-000000000203', 3000);
