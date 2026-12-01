-- Higher-price driver replacement. Apply after 0152.
-- The original one-booking table public.replacement_authorizations stays untouched.
-- This file does not capture a card or send a text.

create table if not exists public.higher_price_replacements (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs (id),
  original_driver_id uuid not null,
  replacement_driver_id uuid not null,
  bid_cents integer not null,
  price_cents integer not null,
  driver_pay_cents integer not null,
  platform_fee_cents integer not null,
  service_fee_cents integer not null,
  commission_bps integer not null,
  reason text not null,
  next_date text,
  make_asap boolean not null default false,
  instructions text,
  previous_payment_intent_id text not null,
  checkout_session_id text,
  payment_intent_id text,
  charge_id text,
  capture_before timestamptz,
  status text not null default 'awaiting_authorization',
  customer_notice text,
  driver_notice text,
  notices_sent_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  constraint replacement_authorization_status check (
    status in ('awaiting_authorization', 'attached', 'completed', 'expired', 'cancelled')
  )
);

create unique index if not exists higher_price_replacements_one_open
  on public.higher_price_replacements (job_id)
  where status in ('awaiting_authorization', 'attached');

alter table public.higher_price_replacements enable row level security;

drop policy if exists higher_price_replacements_admin_read on public.higher_price_replacements;
create policy higher_price_replacements_admin_read on public.higher_price_replacements
  for select to authenticated
  using (public.is_admin());

grant select on public.higher_price_replacements to authenticated;

create or replace function public.begin_higher_price_replacement(
  target_job uuid,
  new_driver uuid,
  bid_cents integer,
  reason text,
  next_date text,
  make_asap boolean,
  instructions text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $function$
declare
  job_row public.jobs%rowtype;
  payment_row public.job_payments%rowtype;
  driver_row public.drivers%rowtype;
  profile_row public.profiles%rowtype;
  breakdown jsonb;
  next_total integer;
  request_id uuid;
  clean_reason text := left(btrim(coalesce(reason, '')), 500);
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  if char_length(clean_reason) < 3 then
    raise exception 'a reason is required';
  end if;
  select * into job_row from public.jobs where id = target_job for update;
  if not found or job_row.status is distinct from 'assigned' or job_row.assigned_driver_id is null then
    raise exception 'only an assigned booking can be replaced';
  end if;
  if job_row.payment_status is distinct from 'authorized' or job_row.captured_cents is not null then
    raise exception 'the card authorization is not available';
  end if;
  select * into payment_row from public.job_payments where job_id = target_job;
  if payment_row.payment_intent_id is null
    or (payment_row.capture_before is not null and payment_row.capture_before <= now()) then
    raise exception 'the card authorization expired';
  end if;
  profile_row := null;
  driver_row := null;
  select * into profile_row from public.profiles where id = new_driver;
  select * into driver_row from public.drivers where profile_id = new_driver;
  if profile_row.id is null or driver_row.profile_id is null
    or profile_row.blocked or public.account_is_suspended(new_driver)
    or driver_row.status not in ('active', 'approved_new')
    or driver_row.driving_stopped_at is not null
    or new_driver = job_row.customer_id
    or new_driver = job_row.assigned_driver_id then
    raise exception 'that driver is not available';
  end if;
  breakdown := public.price_breakdown('forward', bid_cents);
  next_total := (breakdown->>'customer_total_cents')::integer;
  if next_total <= job_row.price_cents then
    raise exception 'this price does not need a new card authorization';
  end if;
  if exists (
    select 1 from public.higher_price_replacements
    where job_id = target_job and status in ('awaiting_authorization', 'attached')
  ) then
    raise exception 'a replacement authorization is already open';
  end if;

  insert into public.higher_price_replacements (
    job_id, original_driver_id, replacement_driver_id, bid_cents, price_cents,
    driver_pay_cents, platform_fee_cents, service_fee_cents, commission_bps,
    reason, next_date, make_asap, instructions, previous_payment_intent_id, created_by
  )
  values (
    target_job, job_row.assigned_driver_id, new_driver, bid_cents, next_total,
    (breakdown->>'driver_earnings_cents')::integer,
    (breakdown->>'platform_fee_cents')::integer,
    (breakdown->>'service_fee_cents')::integer,
    (breakdown->>'commission_bps')::integer,
    clean_reason, nullif(btrim(coalesce(next_date, '')), ''), coalesce(make_asap, false),
    nullif(btrim(coalesce(instructions, '')), ''), payment_row.payment_intent_id, auth.uid()
  )
  returning id into request_id;

  update public.jobs set needs_reassignment = true where id = target_job;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'begin_higher_price_replacement', 'job', target_job, jsonb_build_object('request_id', request_id, 'price_cents', next_total));
  return request_id;
end;
$function$;

revoke all on function public.begin_higher_price_replacement(uuid, uuid, integer, text, text, boolean, text) from public, anon, service_role;
grant execute on function public.begin_higher_price_replacement(uuid, uuid, integer, text, text, boolean, text) to authenticated;

create or replace function public.set_replacement_checkout(target_request uuid, session_id text)
returns void
language plpgsql
security definer
set search_path = public
as $function$
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  update public.higher_price_replacements
  set checkout_session_id = session_id
  where id = target_request
    and status = 'awaiting_authorization'
    and checkout_session_id is null;
  if not found then
    raise exception 'the replacement checkout could not be saved';
  end if;
end;
$function$;

revoke all on function public.set_replacement_checkout(uuid, text) from public, anon, service_role;
grant execute on function public.set_replacement_checkout(uuid, text) to authenticated;

create or replace function public.cancel_replacement_authorization(target_request uuid)
returns void
language plpgsql
security definer
set search_path = public
as $function$
declare
  request_row public.higher_price_replacements%rowtype;
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  select * into request_row from public.higher_price_replacements where id = target_request for update;
  if not found or request_row.status not in ('awaiting_authorization', 'expired') then
    raise exception 'this replacement cannot be cancelled';
  end if;
  update public.higher_price_replacements set status = 'cancelled' where id = target_request;
  update public.jobs
  set needs_reassignment = false
  where id = request_row.job_id
    and assigned_driver_id = request_row.original_driver_id
    and status = 'assigned';
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'cancel_replacement_authorization', 'job', request_row.job_id, jsonb_build_object('request_id', target_request));
end;
$function$;

revoke all on function public.cancel_replacement_authorization(uuid) from public, anon, service_role;
grant execute on function public.cancel_replacement_authorization(uuid) to authenticated;

create or replace function public.open_higher_price_replacements()
returns table (
  request_id uuid,
  job_id uuid,
  status text,
  checkout_session_id text,
  previous_payment_intent_id text,
  payment_intent_id text,
  price_cents integer,
  stripe_livemode boolean,
  customer_id uuid,
  replacement_driver_id uuid,
  customer_notice text,
  driver_notice text,
  notices_sent_at timestamptz
)
language sql
security definer
set search_path = public
as $$
  select
    higher_price_replacements.id,
    higher_price_replacements.job_id,
    higher_price_replacements.status,
    higher_price_replacements.checkout_session_id,
    higher_price_replacements.previous_payment_intent_id,
    higher_price_replacements.payment_intent_id,
    higher_price_replacements.price_cents,
    coalesce(job_payments.stripe_livemode, false),
    jobs.customer_id,
    higher_price_replacements.replacement_driver_id,
    higher_price_replacements.customer_notice,
    higher_price_replacements.driver_notice,
    higher_price_replacements.notices_sent_at
  from public.higher_price_replacements
  join public.jobs on jobs.id = higher_price_replacements.job_id
  join public.job_payments on job_payments.job_id = higher_price_replacements.job_id
  where coalesce(auth.role(), '') = 'service_role'
    and higher_price_replacements.status in ('awaiting_authorization', 'attached', 'completed')
    and (
      higher_price_replacements.status in ('awaiting_authorization', 'attached')
      or higher_price_replacements.notices_sent_at is null
    );
$$;

revoke all on function public.open_higher_price_replacements() from public, anon, authenticated;
grant execute on function public.open_higher_price_replacements() to service_role;

create or replace function public.attach_higher_price_replacement(
  target_request uuid,
  next_payment_intent text,
  next_charge_id text,
  amount_cents integer,
  next_capture_before timestamptz
)
returns text
language plpgsql
security definer
set search_path = public
as $function$
declare
  request_row public.higher_price_replacements%rowtype;
  job_row public.jobs%rowtype;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  select * into request_row from public.higher_price_replacements where id = target_request for update;
  if not found then
    raise exception 'replacement was not found';
  end if;
  if request_row.status = 'completed' then
    return null;
  end if;
  if request_row.status = 'attached' then
    return request_row.previous_payment_intent_id;
  end if;
  if request_row.status is distinct from 'awaiting_authorization' then
    raise exception 'replacement is not waiting for a card';
  end if;
  if amount_cents is distinct from request_row.price_cents then
    raise exception 'the card amount does not match the replacement total';
  end if;
  select * into job_row from public.jobs where id = request_row.job_id for update;
  if job_row.payment_status is distinct from 'authorized' or job_row.captured_cents is not null then
    raise exception 'the original card authorization is not available';
  end if;
  if job_row.assigned_driver_id is distinct from request_row.original_driver_id then
    raise exception 'the assigned driver changed';
  end if;

  update public.message_threads
  set archived_at = coalesce(archived_at, now()),
      closes_at = coalesce(closes_at, now()),
      driver_id = null
  where job_id = request_row.job_id
    and archived_at is null;

  perform set_config('pickuply.admin_reassign', 'yes', true);
  perform set_config('pickuply.admin_assign', 'yes', true);
  perform set_config('pickuply.offer_chosen', 'yes', true);
  perform set_config('pickuply.system_payment', 'yes', true);
  update public.jobs
  set assigned_driver_id = request_row.replacement_driver_id,
      needs_reassignment = false,
      price_cents = request_row.price_cents,
      driver_pay_cents = request_row.driver_pay_cents,
      platform_fee_cents = request_row.platform_fee_cents,
      service_fee_cents = request_row.service_fee_cents,
      commission_bps = request_row.commission_bps,
      offer_cents = case when pricing_method = 'quote' then null else request_row.bid_cents end,
      preferred_date = case
        when request_row.make_asap then 'asap'
        when request_row.next_date is not null then request_row.next_date
        else preferred_date
      end,
      time_window = case when request_row.make_asap then null else time_window end
  where id = request_row.job_id;

  if request_row.instructions is not null then
    update public.job_private
    set delivery_notes = left(request_row.instructions, 2000)
    where job_id = request_row.job_id;
  end if;

  update public.job_payments
  set payment_intent_id = next_payment_intent,
      charge_id = next_charge_id,
      capture_before = next_capture_before,
      updated_at = now()
  where job_id = request_row.job_id;

  update public.higher_price_replacements
  set status = 'attached',
      payment_intent_id = next_payment_intent,
      charge_id = next_charge_id,
      capture_before = next_capture_before,
      customer_notice = 'Your replacement driver is confirmed. The new card hold replaces the earlier one. You are charged after delivery.',
      driver_notice = 'You are assigned to this Pickuply delivery. Open the app for the address and instructions.'
  where id = target_request;

  insert into public.job_events (job_id, actor_id, type, data)
  values (
    request_row.job_id, null, 'driver_replaced',
    jsonb_build_object('request_id', target_request, 'to_driver_id', request_row.replacement_driver_id, 'price_cents', request_row.price_cents)
  );
  return request_row.previous_payment_intent_id;
end;
$function$;

revoke all on function public.attach_higher_price_replacement(uuid, text, text, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.attach_higher_price_replacement(uuid, text, text, integer, timestamptz) to service_role;

create or replace function public.finish_replacement_authorization(target_request uuid)
returns void
language plpgsql
security definer
set search_path = public
as $function$
declare
  request_row public.higher_price_replacements%rowtype;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  select * into request_row from public.higher_price_replacements where id = target_request for update;
  if not found or request_row.status not in ('attached', 'completed') then
    return;
  end if;
  update public.higher_price_replacements set status = 'completed' where id = target_request and status = 'attached';
  insert into public.notifications (profile_id, job_id, kind, title, body, href, dedupe_key)
  select jobs.customer_id, request_row.job_id, 'replacement_confirmed', 'Driver confirmed',
    left(request_row.customer_notice, 400), '/jobs/' || request_row.job_id::text,
    'replacement-customer:' || target_request::text
  from public.jobs
  where jobs.id = request_row.job_id
  on conflict (profile_id, dedupe_key) do nothing;
  insert into public.notifications (profile_id, job_id, kind, title, body, href, dedupe_key)
  values (
    request_row.replacement_driver_id, request_row.job_id, 'replacement_assigned', 'Delivery assigned',
    left(coalesce(request_row.driver_notice, 'You are assigned to this delivery.'), 400),
    '/driver/jobs/' || request_row.job_id::text,
    'replacement-driver:' || target_request::text
  )
  on conflict (profile_id, dedupe_key) do nothing;
end;
$function$;

revoke all on function public.finish_replacement_authorization(uuid) from public, anon, authenticated;
grant execute on function public.finish_replacement_authorization(uuid) to service_role;

create or replace function public.mark_replacement_notices_sent(target_request uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
declare
  updated integer;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  update public.higher_price_replacements
  set notices_sent_at = now()
  where id = target_request
    and status = 'completed'
    and notices_sent_at is null;
  get diagnostics updated = row_count;
  return updated = 1;
end;
$function$;

revoke all on function public.mark_replacement_notices_sent(uuid) from public, anon, authenticated;
grant execute on function public.mark_replacement_notices_sent(uuid) to service_role;

create or replace function public.expire_replacement_authorization(target_request uuid)
returns void
language plpgsql
security definer
set search_path = public
as $function$
declare
  request_row public.higher_price_replacements%rowtype;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  select * into request_row from public.higher_price_replacements where id = target_request for update;
  if not found or request_row.status is distinct from 'awaiting_authorization' then
    return;
  end if;
  update public.higher_price_replacements set status = 'expired' where id = target_request;
  update public.jobs
  set needs_reassignment = false
  where id = request_row.job_id
    and assigned_driver_id = request_row.original_driver_id
    and status = 'assigned';
end;
$function$;

revoke all on function public.expire_replacement_authorization(uuid) from public, anon, authenticated;
grant execute on function public.expire_replacement_authorization(uuid) to service_role;

create or replace function public.higher_price_replacement_ready()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select true;
$$;

revoke all on function public.higher_price_replacement_ready() from public, anon, authenticated;
grant execute on function public.higher_price_replacement_ready() to service_role;
