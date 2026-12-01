-- Admin replacement, booking edits, emergency dispatch records, and the late-pickup queue.
-- Apply after 0151. This does not depend on the capture migration.
-- A higher total is refused here. A lower total is refused until capture can charge that total.
-- The same total reuses the existing authorization. This file does not capture a card or send a text.

alter table public.job_private
  add column if not exists delivery_notes text;

create or replace function public.message_participant(target_thread uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.message_threads threads
    left join public.jobs on jobs.id = threads.job_id
    left join public.profiles requester on requester.id = threads.requester_id
    where threads.id = target_thread
      and public.test_lane_matches(coalesce(jobs.is_test, requester.is_test, false))
      and (
        public.is_admin()
        or threads.requester_id = auth.uid()
        or (threads.driver_id = auth.uid() and threads.archived_at is null)
      )
  );
$$;

create or replace function public.block_start_during_reassignment()
returns trigger
language plpgsql
as $function$
begin
  if new.status = 'en_route'
    and old.status = 'assigned'
    and old.needs_reassignment then
    raise exception 'This booking is being reassigned. Do not start.';
  end if;
  return new;
end;
$function$;

drop trigger if exists jobs_block_start_during_reassignment on public.jobs;
create trigger jobs_block_start_during_reassignment
  before update of status on public.jobs
  for each row execute function public.block_start_during_reassignment();

create or replace function public.block_assigned_driver(target_job uuid)
returns void
language plpgsql
security definer
set search_path = public
as $function$
declare
  job_row public.jobs%rowtype;
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  select * into job_row from public.jobs where id = target_job for update;
  if not found or job_row.assigned_driver_id is null or job_row.status is distinct from 'assigned' then
    raise exception 'only an assigned booking can be held';
  end if;
  update public.jobs set needs_reassignment = true where id = target_job;
  insert into public.job_events (job_id, actor_id, type, data)
  values (target_job, auth.uid(), 'driver_start_blocked', jsonb_build_object('driver_id', job_row.assigned_driver_id));
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'block_assigned_driver', 'job', target_job, jsonb_build_object('driver_id', job_row.assigned_driver_id));
end;
$function$;

revoke all on function public.block_assigned_driver(uuid) from public, anon, service_role;
grant execute on function public.block_assigned_driver(uuid) to authenticated;

create or replace function public.replace_assigned_driver(
  target_job uuid,
  new_driver uuid,
  bid_cents integer,
  reason text,
  next_date text,
  make_asap boolean,
  instructions text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  job_row public.jobs%rowtype;
  payment_row public.job_payments%rowtype;
  profile_row public.profiles%rowtype;
  driver_row public.drivers%rowtype;
  breakdown jsonb;
  next_total integer;
  clean_reason text := left(btrim(coalesce(reason, '')), 500);
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  if clean_reason = '' or char_length(clean_reason) < 3 then
    raise exception 'a reason is required';
  end if;
  select * into job_row from public.jobs where id = target_job for update;
  if not found then
    raise exception 'booking was not found';
  end if;
  if job_row.status is distinct from 'assigned' or job_row.assigned_driver_id is null then
    raise exception 'only an assigned booking can be replaced';
  end if;
  if job_row.assigned_driver_id = new_driver then
    raise exception 'choose a different driver';
  end if;
  if job_row.payment_status is distinct from 'authorized' or job_row.captured_cents is not null then
    raise exception 'the card authorization is not available';
  end if;
  select * into payment_row from public.job_payments where job_id = target_job;
  if payment_row.payment_intent_id is null then
    raise exception 'the card authorization is not available';
  end if;
  if payment_row.capture_before is not null and payment_row.capture_before <= now() then
    raise exception 'the card authorization expired';
  end if;

  profile_row := null;
  driver_row := null;
  select * into profile_row from public.profiles where id = new_driver;
  select * into driver_row from public.drivers where profile_id = new_driver;
  if profile_row.id is null or driver_row.profile_id is null
    or profile_row.blocked or profile_row.deleted_at is not null
    or public.account_is_suspended(new_driver)
    or driver_row.status not in ('active', 'approved_new')
    or driver_row.driving_stopped_at is not null then
    raise exception 'that driver is not available';
  end if;
  if new_driver = job_row.customer_id then
    raise exception 'that driver is not available';
  end if;
  if driver_row.services is not null and not (job_row.service = any (driver_row.services)) then
    raise exception 'that driver does not cover this service';
  end if;
  if job_row.required_vehicle is not null and not exists (
    select 1 from public.vehicles where driver_id = new_driver and type = job_row.required_vehicle
  ) then
    raise exception 'that driver does not have the required vehicle';
  end if;
  if exists (
    select 1 from public.customer_driver_blocks
    where customer_id = job_row.customer_id and driver_id = new_driver
  ) then
    raise exception 'that driver is not available';
  end if;

  breakdown := public.price_breakdown('forward', bid_cents);
  next_total := (breakdown->>'customer_total_cents')::integer;
  if next_total > job_row.price_cents then
    raise exception 'a higher price needs a new card authorization';
  end if;
  if next_total < job_row.price_cents then
    raise exception 'a lower total waits until capture can charge that total';
  end if;

  update public.message_threads
  set archived_at = coalesce(archived_at, now()),
      closes_at = coalesce(closes_at, now()),
      driver_id = null
  where job_id = target_job
    and archived_at is null;

  perform set_config('pickuply.admin_reassign', 'yes', true);
  perform set_config('pickuply.admin_assign', 'yes', true);
  perform set_config('pickuply.offer_chosen', 'yes', true);
  update public.jobs
  set assigned_driver_id = new_driver,
      needs_reassignment = false,
      price_cents = next_total,
      driver_pay_cents = (breakdown->>'driver_earnings_cents')::integer,
      platform_fee_cents = (breakdown->>'platform_fee_cents')::integer,
      service_fee_cents = (breakdown->>'service_fee_cents')::integer,
      commission_bps = (breakdown->>'commission_bps')::integer,
      offer_cents = case when pricing_method = 'quote' then null else bid_cents end,
      preferred_date = case
        when coalesce(make_asap, false) then 'asap'
        when nullif(btrim(coalesce(next_date, '')), '') is not null then left(btrim(next_date), 40)
        else preferred_date
      end,
      time_window = case when coalesce(make_asap, false) then null else time_window end
  where id = target_job;

  if nullif(btrim(coalesce(instructions, '')), '') is not null then
    update public.job_private
    set delivery_notes = left(btrim(instructions), 2000)
    where job_id = target_job;
  end if;

  insert into public.job_events (job_id, actor_id, type, data)
  values (
    target_job, auth.uid(), 'driver_replaced',
    jsonb_build_object(
      'from_driver_id', job_row.assigned_driver_id,
      'to_driver_id', new_driver,
      'price_cents', next_total,
      'reason', clean_reason
    )
  );
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (
    auth.uid(), 'replace_assigned_driver', 'job', target_job,
    jsonb_build_object('from_driver_id', job_row.assigned_driver_id, 'to_driver_id', new_driver, 'price_cents', next_total, 'reason', clean_reason)
  );
  return breakdown || jsonb_build_object('path', case when next_total = job_row.price_cents then 'same' else 'lower' end);
end;
$function$;

revoke all on function public.replace_assigned_driver(uuid, uuid, integer, text, text, boolean, text) from public, anon, service_role;
grant execute on function public.replace_assigned_driver(uuid, uuid, integer, text, text, boolean, text) to authenticated;

create or replace function public.admin_revise_booking_price(target_job uuid, bid_cents integer, reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  job_row public.jobs%rowtype;
  payment_row public.job_payments%rowtype;
  breakdown jsonb;
  next_total integer;
  clean_reason text := left(btrim(coalesce(reason, '')), 500);
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  if char_length(clean_reason) < 3 then
    raise exception 'a reason is required';
  end if;
  select * into job_row from public.jobs where id = target_job for update;
  if not found or job_row.payment_status is distinct from 'authorized' or job_row.captured_cents is not null then
    raise exception 'the card authorization is not available';
  end if;
  select * into payment_row from public.job_payments where job_id = target_job;
  if payment_row.capture_before is not null and payment_row.capture_before <= now() then
    raise exception 'the card authorization expired';
  end if;
  breakdown := public.price_breakdown('forward', bid_cents);
  next_total := (breakdown->>'customer_total_cents')::integer;
  if next_total > job_row.price_cents then
    raise exception 'a higher price needs a new card authorization';
  end if;
  if next_total < job_row.price_cents then
    raise exception 'a lower total waits until capture can charge that total';
  end if;
  perform set_config('pickuply.offer_chosen', 'yes', true);
  perform set_config('pickuply.admin_reassign', 'yes', true);
  update public.jobs
  set price_cents = next_total,
      driver_pay_cents = (breakdown->>'driver_earnings_cents')::integer,
      platform_fee_cents = (breakdown->>'platform_fee_cents')::integer,
      service_fee_cents = (breakdown->>'service_fee_cents')::integer,
      commission_bps = (breakdown->>'commission_bps')::integer,
      offer_cents = case when pricing_method = 'quote' then null else bid_cents end
  where id = target_job;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'revise_booking_price', 'job', target_job, jsonb_build_object('price_cents', next_total, 'reason', clean_reason));
  return breakdown;
end;
$function$;

revoke all on function public.admin_revise_booking_price(uuid, integer, text) from public, anon, service_role;
grant execute on function public.admin_revise_booking_price(uuid, integer, text) to authenticated;

create or replace function public.admin_edit_booking(
  target_job uuid,
  next_pickup_address text,
  next_dropoff_address text,
  next_pickup_unit text,
  next_dropoff_unit text,
  next_contact_name text,
  next_contact_phone text,
  next_date text,
  make_asap boolean,
  next_description text,
  next_access_notes text,
  next_delivery_notes text,
  next_pickup_area text,
  next_dropoff_area text
)
returns void
language plpgsql
security definer
set search_path = public
as $function$
declare
  job_row public.jobs%rowtype;
  private_row public.job_private%rowtype;
  pickup_changed boolean;
  dropoff_changed boolean;
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  select * into job_row from public.jobs where id = target_job for update;
  if not found then
    raise exception 'booking was not found';
  end if;
  select * into private_row from public.job_private where job_id = target_job for update;
  if not found then
    raise exception 'booking details were not found';
  end if;
  pickup_changed := nullif(btrim(coalesce(next_pickup_address, '')), '') is not null
    and btrim(next_pickup_address) is distinct from private_row.pickup_address;
  dropoff_changed := nullif(btrim(coalesce(next_dropoff_address, '')), '') is not null
    and btrim(next_dropoff_address) is distinct from private_row.dropoff_address;

  update public.job_private
  set pickup_address = case when pickup_changed then left(btrim(next_pickup_address), 300) else pickup_address end,
      dropoff_address = case when dropoff_changed then left(btrim(next_dropoff_address), 300) else dropoff_address end,
      pickup_unit = case when next_pickup_unit is null then pickup_unit else left(btrim(next_pickup_unit), 40) end,
      dropoff_unit = case when next_dropoff_unit is null then dropoff_unit else left(btrim(next_dropoff_unit), 40) end,
      customer_name = case when nullif(btrim(coalesce(next_contact_name, '')), '') is null then customer_name else left(btrim(next_contact_name), 120) end,
      customer_phone = case when nullif(btrim(coalesce(next_contact_phone, '')), '') is null then customer_phone else left(btrim(next_contact_phone), 20) end,
      access_notes = case when next_access_notes is null then access_notes else left(btrim(next_access_notes), 2000) end,
      delivery_notes = case when next_delivery_notes is null then delivery_notes else left(btrim(next_delivery_notes), 2000) end,
      pickup_lat = case when pickup_changed then null else pickup_lat end,
      pickup_lng = case when pickup_changed then null else pickup_lng end,
      dropoff_lat = case when dropoff_changed then null else dropoff_lat end,
      dropoff_lng = case when dropoff_changed then null else dropoff_lng end,
      pickup_verified = case when pickup_changed then false else pickup_verified end,
      dropoff_verified = case when dropoff_changed then false else dropoff_verified end
  where job_id = target_job;

  update public.jobs
  set description = case when next_description is null then description else left(btrim(next_description), 2000) end,
      preferred_date = case
        when coalesce(make_asap, false) then 'asap'
        when nullif(btrim(coalesce(next_date, '')), '') is not null then left(btrim(next_date), 40)
        else preferred_date
      end,
      time_window = case when coalesce(make_asap, false) then null else time_window end,
      pickup_area = case when nullif(btrim(coalesce(next_pickup_area, '')), '') is null then pickup_area else left(btrim(next_pickup_area), 80) end,
      dropoff_area = case when nullif(btrim(coalesce(next_dropoff_area, '')), '') is null then dropoff_area else left(btrim(next_dropoff_area), 80) end
  where id = target_job;

  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (
    auth.uid(), 'edit_booking', 'job', target_job,
    jsonb_build_object('pickup_changed', pickup_changed, 'dropoff_changed', dropoff_changed, 'pins_cleared', pickup_changed or dropoff_changed)
  );
  insert into public.job_events (job_id, actor_id, type, data)
  values (target_job, auth.uid(), 'booking_edited', jsonb_build_object('pins_cleared', pickup_changed or dropoff_changed));
end;
$function$;

revoke all on function public.admin_edit_booking(uuid, text, text, text, text, text, text, text, boolean, text, text, text, text, text) from public, anon, service_role;
grant execute on function public.admin_edit_booking(uuid, text, text, text, text, text, text, text, boolean, text, text, text, text, text) to authenticated;

create or replace function public.admin_attention_queue()
returns table (
  job_id uuid,
  pickup_area text,
  dropoff_area text,
  driver_name text,
  preferred_date text,
  reason text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    jobs.id,
    jobs.pickup_area,
    jobs.dropoff_area,
    profiles.full_name,
    jobs.preferred_date,
    case
      when jobs.needs_reassignment then 'Needs a driver'
      when jobs.preferred_date ~ '^\d{4}-\d{2}-\d{2}$' and jobs.preferred_date::date < current_date then 'Pickup time has passed'
      when not exists (
        select 1 from public.messages
        join public.message_threads on message_threads.id = messages.thread_id
        where message_threads.job_id = jobs.id
          and message_threads.archived_at is null
          and messages.sender_id = jobs.assigned_driver_id
      ) then 'Driver has not replied'
      else 'Driver has not started'
    end
  from public.jobs
  left join public.profiles on profiles.id = jobs.assigned_driver_id
  where public.is_admin()
    and jobs.is_test = false
    and jobs.status = 'assigned'
    and jobs.payment_status = 'authorized'
    and (
      jobs.needs_reassignment
      or (jobs.preferred_date ~ '^\d{4}-\d{2}-\d{2}$' and jobs.preferred_date::date < current_date)
      or jobs.updated_at < now() - interval '45 minutes'
    );
$$;

revoke all on function public.admin_attention_queue() from public, anon, service_role;
grant execute on function public.admin_attention_queue() to authenticated;

create table if not exists public.dispatch_broadcasts (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs (id),
  body text not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  constraint dispatch_body_length check (char_length(body) between 1 and 600)
);

create table if not exists public.dispatch_recipients (
  id uuid primary key default gen_random_uuid(),
  broadcast_id uuid not null references public.dispatch_broadcasts (id),
  driver_id uuid not null references public.profiles (id),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (broadcast_id, driver_id)
);

alter table public.dispatch_broadcasts enable row level security;
alter table public.dispatch_recipients enable row level security;

drop policy if exists dispatch_broadcasts_admin on public.dispatch_broadcasts;
create policy dispatch_broadcasts_admin on public.dispatch_broadcasts
  for select to authenticated
  using (public.is_admin());

drop policy if exists dispatch_recipients_admin on public.dispatch_recipients;
create policy dispatch_recipients_admin on public.dispatch_recipients
  for select to authenticated
  using (public.is_admin());

grant select on public.dispatch_broadcasts, public.dispatch_recipients to authenticated;

create or replace function public.admin_start_dispatch(target_job uuid, driver_ids uuid[], body text)
returns table (driver_id uuid, phone text, included boolean, reason text, recipient_id uuid)
language plpgsql
security definer
set search_path = public
as $function$
declare
  job_row public.jobs%rowtype;
  private_row public.job_private%rowtype;
  broadcast uuid;
  candidate uuid;
  profile_row public.profiles%rowtype;
  driver_row public.drivers%rowtype;
  opted_out boolean;
  sms_on boolean;
  recent boolean;
  recipient uuid;
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  if btrim(coalesce(body, '')) = '' then
    raise exception 'message is empty';
  end if;
  select * into job_row from public.jobs where id = target_job;
  select * into private_row from public.job_private where job_id = target_job;
  if private_row.pickup_address is not null and position(lower(private_row.pickup_address) in lower(body)) > 0 then
    raise exception 'exact addresses cannot be texted';
  end if;
  if private_row.dropoff_address is not null and position(lower(private_row.dropoff_address) in lower(body)) > 0 then
    raise exception 'exact addresses cannot be texted';
  end if;
  insert into public.dispatch_broadcasts (job_id, body, created_by)
  values (target_job, left(btrim(body), 600), auth.uid())
  returning id into broadcast;

  foreach candidate in array coalesce(driver_ids, '{}'::uuid[])
  loop
    profile_row := null;
    driver_row := null;
    select * into profile_row from public.profiles where id = candidate;
    select * into driver_row from public.drivers where profile_id = candidate;
    recent := exists (
      select 1
      from public.dispatch_recipients existing
      join public.dispatch_broadcasts earlier on earlier.id = existing.broadcast_id
      where earlier.job_id = target_job
        and existing.driver_id = candidate
        and earlier.created_at > now() - interval '1 hour'
        and earlier.id is distinct from broadcast
    );
    select exists (
      select 1 from public.sms_consents where profile_id = candidate and opted_out_at is not null
    ) into opted_out;
    select sms_enabled into sms_on from public.notification_preferences where profile_id = candidate;
    if profile_row.id is null or driver_row.profile_id is null
      or profile_row.blocked or public.account_is_suspended(candidate)
      or driver_row.status not in ('active', 'approved_new') then
      driver_id := candidate; phone := null; included := false; reason := 'Not eligible'; recipient_id := null; return next;
    elsif recent then
      driver_id := candidate; phone := null; included := false; reason := 'Already texted this hour'; recipient_id := null; return next;
    elsif coalesce(opted_out, false) or not coalesce(sms_on, false) then
      driver_id := candidate; phone := null; included := false; reason := 'Texting is off for this driver'; recipient_id := null; return next;
    else
      insert into public.dispatch_recipients (broadcast_id, driver_id)
      values (broadcast, candidate)
      returning id into recipient;
      driver_id := candidate; phone := profile_row.phone; included := true; reason := null; recipient_id := recipient; return next;
    end if;
  end loop;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'emergency_dispatch', 'job', target_job, jsonb_build_object('broadcast_id', broadcast));
end;
$function$;

revoke all on function public.admin_start_dispatch(uuid, uuid[], text) from public, anon, service_role;
grant execute on function public.admin_start_dispatch(uuid, uuid[], text) to authenticated;

create or replace function public.admin_mark_dispatch_sent(target_recipient uuid)
returns void
language plpgsql
security definer
set search_path = public
as $function$
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  update public.dispatch_recipients
  set sent_at = now()
  where id = target_recipient
    and sent_at is null;
end;
$function$;

revoke all on function public.admin_mark_dispatch_sent(uuid) from public, anon, service_role;
grant execute on function public.admin_mark_dispatch_sent(uuid) to authenticated;

create or replace function public.replacement_edits_ready()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select true;
$$;

revoke all on function public.replacement_edits_ready() from public, anon, authenticated;
grant execute on function public.replacement_edits_ready() to service_role;
