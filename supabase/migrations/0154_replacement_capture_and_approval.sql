-- Lower-price replacement reuses the hold. Higher-price replacement can increase it
-- after a written customer approval. This file does not capture a card or send a text.
-- Apply after 0153.

alter table public.message_threads drop constraint if exists message_threads_job_id_key;

do $$
declare
  constraint_name text;
begin
  select con.conname into constraint_name
  from pg_constraint con
  join pg_class rel on rel.oid = con.conrelid
  join pg_namespace nsp on nsp.oid = rel.relnamespace
  where nsp.nspname = 'public'
    and rel.relname = 'message_threads'
    and con.contype = 'u'
    and pg_get_constraintdef(con.oid) ilike '%(job_id)%';
  if constraint_name is not null then
    execute format('alter table public.message_threads drop constraint %I', constraint_name);
  end if;
end $$;

create unique index if not exists message_threads_one_open_job
  on public.message_threads (job_id)
  where kind = 'job' and archived_at is null;

create or replace function public.ensure_job_thread()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.assigned_driver_id is not null
    and (tg_op = 'INSERT' or new.assigned_driver_id is distinct from old.assigned_driver_id) then
    update public.message_threads
    set driver_id = new.assigned_driver_id
    where job_id = new.id
      and kind = 'job'
      and archived_at is null;
    if not found then
      insert into public.message_threads (job_id, requester_id, driver_id, kind)
      values (new.id, new.customer_id, new.assigned_driver_id, 'job');
    end if;
  end if;

  if tg_op = 'UPDATE' and new.status in ('completed', 'cancelled') and old.status is distinct from new.status then
    update public.message_threads
    set closes_at = now()
    where job_id = new.id
      and archived_at is null;
  end if;

  return new;
end;
$$;

create or replace function public.job_thread(target_job uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select threads.id
  from public.message_threads threads
  where threads.job_id = target_job
    and threads.archived_at is null
    and public.message_participant(threads.id)
  order by threads.created_at desc
  limit 1;
$$;

alter table public.higher_price_replacements drop constraint if exists replacement_authorization_status;
alter table public.higher_price_replacements add constraint replacement_authorization_status check (
  status in ('awaiting_authorization', 'attached', 'completed', 'expired', 'cancelled', 'increasing', 'increased')
);

drop index if exists public.higher_price_replacements_one_open;
create unique index higher_price_replacements_one_open
  on public.higher_price_replacements (job_id)
  where status in ('awaiting_authorization', 'attached', 'increasing');

create table public.replacement_customer_approvals (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs (id),
  revised_total_cents integer not null,
  original_amount_cents integer not null,
  additional_cents integer not null,
  bid_cents integer not null,
  driver_earnings_cents integer not null,
  platform_fee_cents integer not null,
  service_fee_cents integer not null,
  commission_bps integer not null,
  new_driver uuid not null,
  confirmation_source text not null,
  message_id uuid,
  sms_message_id uuid,
  confirmation_text text,
  evidence_path text,
  admin_id uuid not null,
  confirmed_at timestamptz not null default now(),
  used_at timestamptz,
  created_at timestamptz not null default now(),
  constraint replacement_customer_approvals_total unique (job_id, revised_total_cents),
  constraint replacement_customer_approvals_source check (confirmation_source in ('message', 'manual')),
  constraint replacement_customer_approvals_amounts check (
    revised_total_cents > original_amount_cents
    and additional_cents = revised_total_cents - original_amount_cents
    and driver_earnings_cents > 0
    and platform_fee_cents >= 0
    and service_fee_cents >= 0
  ),
  constraint replacement_customer_approvals_evidence check (
    (
      confirmation_source = 'message'
      and ((message_id is not null and sms_message_id is null) or (message_id is null and sms_message_id is not null))
    )
    or (
      confirmation_source = 'manual'
      and confirmation_text is not null
      and char_length(btrim(confirmation_text)) >= 3
      and evidence_path is not null
    )
  )
);

create table public.replacement_authorization_attempts (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs (id),
  approval_id uuid not null references public.replacement_customer_approvals (id),
  admin_id uuid not null,
  original_amount_cents integer not null,
  revised_total_cents integer not null,
  result text not null,
  created_at timestamptz not null default now(),
  constraint replacement_authorization_attempts_result check (
    result in ('processing', 'increased', 'unsupported', 'declined', 'authentication_required', 'failed', 'checkout_started')
  )
);

create index replacement_authorization_attempts_job_idx
  on public.replacement_authorization_attempts (job_id, created_at);

create table public.replacement_payment_states (
  job_id uuid primary key references public.jobs (id),
  status text not null,
  detail text,
  updated_at timestamptz not null default now(),
  constraint replacement_payment_states_status check (
    status in (
      'existing_authorization_reused',
      'lower_total_approved',
      'customer_confirmation_required',
      'customer_confirmation_recorded',
      'authorization_increase_processing',
      'authorization_increase_successful',
      'authentication_required',
      'new_checkout_required',
      'authorization_failed',
      'driver_replacement_completed'
    )
  )
);

alter table public.replacement_customer_approvals enable row level security;
alter table public.replacement_authorization_attempts enable row level security;
alter table public.replacement_payment_states enable row level security;

create policy replacement_customer_approvals_admin_read on public.replacement_customer_approvals
  for select to authenticated using (public.is_admin());
create policy replacement_authorization_attempts_admin_read on public.replacement_authorization_attempts
  for select to authenticated using (public.is_admin());
create policy replacement_payment_states_admin_read on public.replacement_payment_states
  for select to authenticated using (public.is_admin());

grant select on public.replacement_customer_approvals to authenticated;
grant select on public.replacement_authorization_attempts to authenticated;
grant select on public.replacement_payment_states to authenticated;

create or replace function public.replacement_evidence_allowed(object_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_admin()
    and (storage.foldername(object_name))[1] = 'replacement-evidence'
    and (storage.foldername(object_name))[2] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
$$;

revoke all on function public.replacement_evidence_allowed(text) from public, anon, service_role;
grant execute on function public.replacement_evidence_allowed(text) to authenticated;

drop policy if exists replacement_evidence_admin on storage.objects;
create policy replacement_evidence_admin on storage.objects
  for all to authenticated
  using (bucket_id = 'message-files' and public.replacement_evidence_allowed(name))
  with check (bucket_id = 'message-files' and public.replacement_evidence_allowed(name));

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
  customer_body text;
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
  if exists (
    select 1 from public.higher_price_replacements
    where job_id = target_job and status in ('awaiting_authorization', 'attached', 'increasing')
  ) then
    raise exception 'a replacement authorization is already open';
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

  customer_body := case
    when next_total < job_row.price_cents then
      'Your price was reduced to $' || trim(to_char(next_total / 100.0, 'FM999999990.00'))
      || '. The same card hold stays in place. You are charged the new total after delivery.'
    else
      'Your driver was replaced. The price stays the same, and you are charged after delivery.'
  end;
  perform public.enqueue_notification(
    job_row.customer_id, target_job,
    case when next_total < job_row.price_cents then 'price_reduced' else 'driver_replaced' end,
    case when next_total < job_row.price_cents then 'Your price was reduced' else 'Driver replaced' end,
    customer_body,
    '/jobs/' || target_job::text,
    'replacement-customer:' || target_job::text || ':' || new_driver::text || ':' || next_total::text
  );
  perform public.enqueue_notification(
    new_driver, target_job, 'replacement_assigned', 'Delivery assigned',
    'You are assigned to this Pickuply delivery. Open the app for the address and instructions.',
    '/driver/jobs/' || target_job::text,
    'replacement-driver:' || target_job::text || ':' || new_driver::text
  );

  insert into public.replacement_payment_states (job_id, status, detail)
  values (
    target_job,
    case when next_total < job_row.price_cents then 'lower_total_approved' else 'existing_authorization_reused' end,
    'Driver replacement completed.'
  )
  on conflict (job_id) do update
  set status = excluded.status, detail = excluded.detail, updated_at = now();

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
    where job_id = target_job and status in ('awaiting_authorization', 'attached', 'increasing')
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

create or replace function public.save_replacement_approval(
  target_job uuid,
  new_driver uuid,
  bid_cents integer,
  source text,
  target_message uuid,
  target_sms uuid,
  confirmation text,
  evidence text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $function$
declare
  job_row public.jobs%rowtype;
  breakdown jsonb;
  next_total integer;
  approval_id uuid;
  used timestamptz;
  clean_confirmation text := nullif(left(btrim(coalesce(confirmation, '')), 500), '');
  clean_evidence text := nullif(left(btrim(coalesce(evidence, '')), 300), '');
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  if source not in ('message', 'manual') then
    raise exception 'customer confirmation is missing';
  end if;
  select * into job_row from public.jobs where id = target_job for update;
  if not found or job_row.payment_status is distinct from 'authorized' or job_row.captured_cents is not null then
    raise exception 'the card authorization is not available';
  end if;
  if new_driver = job_row.assigned_driver_id or new_driver = job_row.customer_id then
    raise exception 'that driver is not available';
  end if;
  breakdown := public.price_breakdown('forward', bid_cents);
  next_total := (breakdown->>'customer_total_cents')::integer;
  if next_total <= job_row.price_cents then
    raise exception 'this price does not need a new card authorization';
  end if;
  if source = 'message' then
    if target_message is not null and target_sms is not null then
      raise exception 'select one customer message';
    end if;
    if target_message is null and target_sms is null then
      raise exception 'select the customer message';
    end if;
    if target_message is not null and not exists (
      select 1
      from public.messages
      join public.message_threads on message_threads.id = messages.thread_id
      where messages.id = target_message
        and message_threads.job_id = target_job
        and messages.sender_id = job_row.customer_id
    ) then
      raise exception 'that message is not from the customer on this booking';
    end if;
    if target_sms is not null and not exists (
      select 1
      from public.sms_messages
      where id = target_sms
        and profile_id = job_row.customer_id
        and direction = 'in'
    ) then
      raise exception 'that text is not from the customer on this booking';
    end if;
  elsif clean_confirmation is null or char_length(clean_confirmation) < 3 or clean_evidence is null
    or clean_evidence !~ ('^replacement-evidence/' || target_job::text || '/[0-9a-f-]{36}\.(jpg|png|webp)$') then
    raise exception 'enter the customer confirmation and upload a screenshot';
  end if;

  select id, used_at into approval_id, used
  from public.replacement_customer_approvals
  where job_id = target_job and revised_total_cents = next_total
  for update;
  if approval_id is not null and used is not null then
    raise exception 'this customer approval was already used for that total';
  end if;
  if approval_id is not null then
    update public.replacement_customer_approvals
    set original_amount_cents = job_row.price_cents,
        additional_cents = next_total - job_row.price_cents,
        bid_cents = bid_cents,
        driver_earnings_cents = (breakdown->>'driver_earnings_cents')::integer,
        platform_fee_cents = (breakdown->>'platform_fee_cents')::integer,
        service_fee_cents = (breakdown->>'service_fee_cents')::integer,
        commission_bps = (breakdown->>'commission_bps')::integer,
        new_driver = save_replacement_approval.new_driver,
        confirmation_source = source,
        message_id = case when source = 'message' then target_message else null end,
        sms_message_id = case when source = 'message' then target_sms else null end,
        confirmation_text = case when source = 'manual' then clean_confirmation else null end,
        evidence_path = case when source = 'manual' then clean_evidence else null end,
        admin_id = auth.uid(),
        confirmed_at = now()
    where id = approval_id;
  else
    insert into public.replacement_customer_approvals (
      job_id, revised_total_cents, original_amount_cents, additional_cents, bid_cents,
      driver_earnings_cents, platform_fee_cents, service_fee_cents, commission_bps, new_driver,
      confirmation_source, message_id, sms_message_id, confirmation_text, evidence_path, admin_id
    ) values (
      target_job, next_total, job_row.price_cents, next_total - job_row.price_cents, bid_cents,
      (breakdown->>'driver_earnings_cents')::integer,
      (breakdown->>'platform_fee_cents')::integer,
      (breakdown->>'service_fee_cents')::integer,
      (breakdown->>'commission_bps')::integer,
      new_driver, source,
      case when source = 'message' then target_message else null end,
      case when source = 'message' then target_sms else null end,
      case when source = 'manual' then clean_confirmation else null end,
      case when source = 'manual' then clean_evidence else null end,
      auth.uid()
    )
    returning id into approval_id;
  end if;

  insert into public.replacement_payment_states (job_id, status, detail)
  values (target_job, 'customer_confirmation_recorded', 'The customer approval is saved for this total only.')
  on conflict (job_id) do update
  set status = excluded.status, detail = excluded.detail, updated_at = now();
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (
    auth.uid(), 'save_replacement_approval', 'job', target_job,
    jsonb_build_object('approval_id', approval_id, 'revised_total_cents', next_total, 'source', source)
  );
  return approval_id;
end;
$function$;

revoke all on function public.save_replacement_approval(uuid, uuid, integer, text, uuid, uuid, text, text) from public, anon, service_role;
grant execute on function public.save_replacement_approval(uuid, uuid, integer, text, uuid, uuid, text, text) to authenticated;

create or replace function public.record_replacement_attempt(target_approval uuid, result text)
returns void
language plpgsql
security definer
set search_path = public
as $function$
declare
  approval_row public.replacement_customer_approvals%rowtype;
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  if result not in ('processing', 'increased', 'unsupported', 'declined', 'authentication_required', 'failed', 'checkout_started') then
    raise exception 'the authorization result is not valid';
  end if;
  select * into approval_row from public.replacement_customer_approvals where id = target_approval;
  if not found or approval_row.used_at is not null then
    raise exception 'this customer approval was already used for that total';
  end if;
  insert into public.replacement_authorization_attempts (
    job_id, approval_id, admin_id, original_amount_cents, revised_total_cents, result
  ) values (
    approval_row.job_id, approval_row.id, auth.uid(), approval_row.original_amount_cents, approval_row.revised_total_cents, result
  );
  if result = 'processing' then
    insert into public.replacement_payment_states (job_id, status, detail)
    values (approval_row.job_id, 'authorization_increase_processing', 'The card hold is being increased. The driver is not assigned yet.')
    on conflict (job_id) do update
    set status = excluded.status, detail = excluded.detail, updated_at = now();
  end if;
end;
$function$;

revoke all on function public.record_replacement_attempt(uuid, text) from public, anon, service_role;
grant execute on function public.record_replacement_attempt(uuid, text) to authenticated;

create or replace function public.begin_authorization_increase(
  target_job uuid,
  target_approval uuid,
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
  approval_row public.replacement_customer_approvals%rowtype;
  request_id uuid;
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  select * into approval_row from public.replacement_customer_approvals where id = target_approval for update;
  if not found or approval_row.job_id is distinct from target_job or approval_row.used_at is not null then
    raise exception 'this customer approval was already used for that total';
  end if;
  if approval_row.new_driver is distinct from new_driver or approval_row.bid_cents is distinct from bid_cents then
    raise exception 'the customer approval does not match this replacement';
  end if;
  request_id := public.begin_higher_price_replacement(target_job, new_driver, bid_cents, reason, next_date, make_asap, instructions);
  update public.higher_price_replacements
  set status = 'increasing'
  where id = request_id and price_cents = approval_row.revised_total_cents;
  if not found then
    update public.higher_price_replacements set status = 'cancelled' where id = request_id;
    update public.jobs set needs_reassignment = false where id = target_job;
    raise exception 'the customer approval does not match this replacement';
  end if;
  insert into public.replacement_payment_states (job_id, status, detail)
  values (target_job, 'authorization_increase_processing', 'The card hold is being increased. The driver is not assigned yet.')
  on conflict (job_id) do update
  set status = excluded.status, detail = excluded.detail, updated_at = now();
  return request_id;
end;
$function$;

revoke all on function public.begin_authorization_increase(uuid, uuid, uuid, integer, text, text, boolean, text) from public, anon, service_role;
grant execute on function public.begin_authorization_increase(uuid, uuid, uuid, integer, text, text, boolean, text) to authenticated;

create or replace function public.cancel_increasing_replacement(target_request uuid)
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
  if not found or request_row.status is distinct from 'increasing' then
    return;
  end if;
  update public.higher_price_replacements set status = 'cancelled' where id = target_request;
  update public.jobs
  set needs_reassignment = false
  where id = request_row.job_id
    and not exists (
      select 1 from public.higher_price_replacements
      where job_id = request_row.job_id and status in ('awaiting_authorization', 'attached', 'increasing')
    );
end;
$function$;

revoke all on function public.cancel_increasing_replacement(uuid) from public, anon, service_role;
grant execute on function public.cancel_increasing_replacement(uuid) to authenticated;

create or replace function public.complete_incremental_replacement(target_request uuid, target_approval uuid)
returns void
language plpgsql
security definer
set search_path = public
as $function$
declare
  request_row public.higher_price_replacements%rowtype;
  approval_row public.replacement_customer_approvals%rowtype;
  job_row public.jobs%rowtype;
  payment_row public.job_payments%rowtype;
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  select * into request_row from public.higher_price_replacements where id = target_request for update;
  if not found or request_row.status is distinct from 'increasing' then
    raise exception 'the authorization increase is not open';
  end if;
  select * into approval_row from public.replacement_customer_approvals where id = target_approval for update;
  if not found or approval_row.used_at is not null
    or approval_row.job_id is distinct from request_row.job_id
    or approval_row.revised_total_cents is distinct from request_row.price_cents
    or approval_row.new_driver is distinct from request_row.replacement_driver_id then
    raise exception 'this customer approval was already used for that total';
  end if;
  select * into job_row from public.jobs where id = request_row.job_id for update;
  if job_row.status is distinct from 'assigned'
    or job_row.assigned_driver_id is distinct from request_row.original_driver_id
    or job_row.price_cents is distinct from approval_row.original_amount_cents
    or job_row.payment_status is distinct from 'authorized'
    or job_row.captured_cents is not null then
    raise exception 'the original card authorization is not available';
  end if;
  select * into payment_row from public.job_payments where job_id = request_row.job_id;
  if payment_row.payment_intent_id is distinct from request_row.previous_payment_intent_id
    or (payment_row.capture_before is not null and payment_row.capture_before <= now()) then
    raise exception 'the original card authorization is not available';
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

  update public.replacement_customer_approvals set used_at = now() where id = approval_row.id;
  update public.higher_price_replacements
  set status = 'increased',
      customer_notice = 'Your replacement driver is confirmed. The card hold was increased, and you are charged after delivery.',
      driver_notice = 'You are assigned to this Pickuply delivery. Open the app for the address and instructions.',
      notices_sent_at = now()
  where id = target_request;

  perform public.enqueue_notification(
    job_row.customer_id, request_row.job_id, 'replacement_confirmed', 'Driver confirmed',
    'Your replacement driver is confirmed. The card hold was increased, and you are charged after delivery.',
    '/jobs/' || request_row.job_id::text,
    'replacement-customer:' || target_request::text
  );
  perform public.enqueue_notification(
    request_row.replacement_driver_id, request_row.job_id, 'replacement_assigned', 'Delivery assigned',
    'You are assigned to this Pickuply delivery. Open the app for the address and instructions.',
    '/driver/jobs/' || request_row.job_id::text,
    'replacement-driver:' || target_request::text
  );
  insert into public.replacement_payment_states (job_id, status, detail)
  values (request_row.job_id, 'authorization_increase_successful', 'Driver replacement completed. The increased hold is captured after delivery.')
  on conflict (job_id) do update
  set status = excluded.status, detail = excluded.detail, updated_at = now();
  insert into public.job_events (job_id, actor_id, type, data)
  values (
    request_row.job_id, auth.uid(), 'driver_replaced',
    jsonb_build_object('request_id', target_request, 'to_driver_id', request_row.replacement_driver_id, 'price_cents', request_row.price_cents, 'increased', true)
  );
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (
    auth.uid(), 'complete_incremental_replacement', 'job', request_row.job_id,
    jsonb_build_object('request_id', target_request, 'approval_id', approval_row.id, 'price_cents', request_row.price_cents)
  );
end;
$function$;

revoke all on function public.complete_incremental_replacement(uuid, uuid) from public, anon, service_role;
grant execute on function public.complete_incremental_replacement(uuid, uuid) to authenticated;

create or replace function public.mark_replacement_approval_used()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
begin
  if new.status in ('attached', 'increased', 'completed') and old.status is distinct from new.status then
    update public.replacement_customer_approvals
    set used_at = coalesce(used_at, now())
    where job_id = new.job_id
      and revised_total_cents = new.price_cents
      and used_at is null;
  end if;
  return new;
end;
$function$;

drop trigger if exists higher_price_replacements_use_approval on public.higher_price_replacements;
create trigger higher_price_replacements_use_approval
  after update of status on public.higher_price_replacements
  for each row execute function public.mark_replacement_approval_used();

create or replace function public.set_replacement_payment_state(target_job uuid, next_status text, next_detail text)
returns void
language plpgsql
security definer
set search_path = public
as $function$
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  if next_status not in (
    'existing_authorization_reused', 'lower_total_approved', 'customer_confirmation_required',
    'customer_confirmation_recorded', 'authorization_increase_processing', 'authorization_increase_successful',
    'authentication_required', 'new_checkout_required', 'authorization_failed', 'driver_replacement_completed'
  ) then
    raise exception 'the replacement status is not valid';
  end if;
  insert into public.replacement_payment_states (job_id, status, detail)
  values (target_job, next_status, left(next_detail, 400))
  on conflict (job_id) do update
  set status = excluded.status, detail = excluded.detail, updated_at = now();
end;
$function$;

revoke all on function public.set_replacement_payment_state(uuid, text, text) from public, anon, service_role;
grant execute on function public.set_replacement_payment_state(uuid, text, text) to authenticated;

create or replace function public.replacement_capture_approval_ready()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select true;
$$;

revoke all on function public.replacement_capture_approval_ready() from public, anon, authenticated;
grant execute on function public.replacement_capture_approval_ready() to service_role;
