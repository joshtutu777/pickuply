-- Quote requests get their offers back when a payment window closes.
-- The selected offer and offers set aside only because another driver was chosen
-- become selectable again. Withdrawn, expired, unavailable, and suspended offers stay closed.
-- The saved price is cleared so an open request does not keep a booking total.
-- This does not rewrite requests that were already released, and it does not send a text.
-- Payout automation is not changed.

alter table public.platform_settings
  add column if not exists offer_price_alerts_enabled_at timestamptz;

update public.platform_settings
set offer_price_alerts_enabled_at = now()
where id = 1
  and offer_price_alerts_enabled_at is null;

alter table public.payment_sms_reminders
  drop constraint if exists payment_sms_reminders_type;

alter table public.payment_sms_reminders
  add constraint payment_sms_reminders_type
  check (reminder_type in ('selected', 'after_30', 'before_30', 'before_10', 'expired'));

create table if not exists public.booking_events (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs (id) on delete cascade,
  event text not null,
  created_at timestamptz not null default now(),
  detail jsonb not null default '{}'::jsonb,
  constraint booking_events_event check (
    event in (
      'request_created',
      'first_offer',
      'offer_viewed',
      'driver_selected',
      'payment_screen_viewed',
      'checkout_clicked',
      'checkout_session_created',
      'checkout_failed',
      'payment_authorized',
      'payment_window_expired',
      'booking_confirmed',
      'delivery_completed'
    )
  ),
  constraint booking_events_detail check (jsonb_typeof(detail) = 'object')
);

create index if not exists booking_events_job_idx
  on public.booking_events (job_id, created_at);

alter table public.booking_events enable row level security;

drop policy if exists booking_events_admin_read on public.booking_events;
create policy booking_events_admin_read on public.booking_events
  for select to authenticated
  using (public.is_admin());

revoke all on public.booking_events from public, anon, authenticated, service_role;
grant select on public.booking_events to authenticated;

create or replace function public.record_booking_event(
  target_job uuid,
  event_name text,
  detail jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  clean jsonb := '{}'::jsonb;
  attempt_text text;
begin
  if event_name not in (
    'request_created',
    'first_offer',
    'offer_viewed',
    'driver_selected',
    'payment_screen_viewed',
    'checkout_clicked',
    'checkout_session_created',
    'checkout_failed',
    'payment_authorized',
    'payment_window_expired',
    'booking_confirmed',
    'delivery_completed'
  ) then
    raise exception 'event is not valid';
  end if;
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    if auth.uid() is null then
      raise exception 'sign in required';
    end if;
    if event_name not in (
      'payment_screen_viewed',
      'checkout_clicked',
      'checkout_session_created',
      'checkout_failed'
    ) then
      raise exception 'event is not valid';
    end if;
    if not exists (
      select 1 from public.jobs
      where id = target_job and customer_id = auth.uid()
    ) then
      raise exception 'only the customer can record this';
    end if;
  end if;
  if jsonb_typeof(coalesce(detail, '{}'::jsonb)) = 'object' then
    attempt_text := detail->>'attempt';
    clean := jsonb_strip_nulls(jsonb_build_object(
      'reason', nullif(left(coalesce(detail->>'reason', ''), 80), ''),
      'attempt', case when attempt_text ~ '^[0-9]{1,2}$' then attempt_text::integer else null end
    ));
  end if;
  if event_name = 'payment_screen_viewed' and exists (
    select 1 from public.booking_events
    where job_id = target_job
      and event = 'payment_screen_viewed'
      and created_at > now() - interval '30 minutes'
  ) then
    return;
  end if;
  insert into public.booking_events (job_id, event, detail)
  values (target_job, event_name, clean);
end;
$$;

revoke all on function public.record_booking_event(uuid, text, jsonb) from public, anon;
grant execute on function public.record_booking_event(uuid, text, jsonb) to authenticated, service_role;

create or replace function public.note_booking_step()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.booking_events (job_id, event)
    values (new.id, 'request_created');
    return new;
  end if;
  if new.accepted_offer_id is not null
    and old.accepted_offer_id is distinct from new.accepted_offer_id
    and new.status = 'assigned'
  then
    insert into public.booking_events (job_id, event)
    values (new.id, 'driver_selected');
  end if;
  if new.payment_status = 'authorized' and old.payment_status is distinct from 'authorized' then
    insert into public.booking_events (job_id, event) values (new.id, 'payment_authorized');
    insert into public.booking_events (job_id, event) values (new.id, 'booking_confirmed');
  end if;
  if new.status = 'completed' and old.status is distinct from 'completed' then
    insert into public.booking_events (job_id, event) values (new.id, 'delivery_completed');
  end if;
  return new;
end;
$$;

drop trigger if exists jobs_note_booking_step on public.jobs;
create trigger jobs_note_booking_step
  after insert or update of status, payment_status, accepted_offer_id on public.jobs
  for each row
  execute function public.note_booking_step();

create or replace function public.note_first_offer()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.job_offers
    where job_id = new.job_id and id <> new.id
  ) then
    insert into public.booking_events (job_id, event)
    values (new.job_id, 'first_offer');
  end if;
  return new;
end;
$$;

drop trigger if exists job_offers_note_first on public.job_offers;
create trigger job_offers_note_first
  after insert on public.job_offers
  for each row
  execute function public.note_first_offer();

create or replace function public.note_offer_view()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  target uuid;
begin
  select job_id into target from public.job_offers where id = new.offer_id;
  if target is not null and not exists (
    select 1 from public.booking_events
    where job_id = target and event = 'offer_viewed'
  ) then
    insert into public.booking_events (job_id, event)
    values (target, 'offer_viewed');
  end if;
  return new;
end;
$$;

drop trigger if exists offer_views_note_booking on public.offer_views;
create trigger offer_views_note_booking
  after insert on public.offer_views
  for each row
  execute function public.note_offer_view();

create or replace function public.release_overdue_job(target_job uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
declare
  job_row public.jobs%rowtype;
  former_driver uuid;
begin
  select * into job_row from public.jobs where id = target_job for update;
  if not found
    or job_row.status is distinct from 'assigned'
    or job_row.payment_status not in ('awaiting_payment', 'failed')
    or job_row.payment_due_at is null
    or job_row.payment_due_at >= now() then
    return false;
  end if;

  former_driver := job_row.assigned_driver_id;
  update public.job_offers
  set status = 'active'
  where id in (
    select distinct on (offers.driver_id) offers.id
    from public.job_offers offers
    where offers.job_id = target_job
      and offers.unavailable_at is null
      and coalesce(offers.needs_reconfirmation, false) = false
      and (offers.expires_at is null or offers.expires_at > now())
      and not public.account_is_suspended(offers.driver_id)
      and (
        (offers.id = job_row.accepted_offer_id and offers.status = 'chosen')
        or offers.status = 'declined'
      )
      and not exists (
        select 1
        from public.job_offers current_offer
        where current_offer.job_id = offers.job_id
          and current_offer.driver_id = offers.driver_id
          and current_offer.id <> offers.id
          and current_offer.status = 'active'
      )
    order by offers.driver_id, (offers.id = job_row.accepted_offer_id) desc, offers.created_at desc
  );

  perform set_config('pickuply.system_release', 'yes', true);
  perform set_config('pickuply.system_payment', 'yes', true);
  update public.jobs
  set status = 'open',
      assigned_driver_id = null,
      accepted_offer_id = null,
      price_cents = null,
      driver_pay_cents = null,
      platform_fee_cents = null,
      service_fee_cents = null,
      service_fee_bps = null,
      payment_status = 'none',
      payment_due_at = null
  where id = target_job;

  insert into public.job_events (job_id, actor_id, type, data)
  values (
    target_job, null, 'payment_deadline',
    jsonb_build_object(
      'released_driver_id', former_driver,
      'pricing_method', job_row.pricing_method,
      'total_cents', job_row.price_cents
    )
  );
  insert into public.booking_events (job_id, event)
  values (target_job, 'payment_window_expired');
  insert into public.payment_sms_reminders (job_id, deadline, reminder_type, send_at)
  values (target_job, job_row.payment_due_at, 'expired', now())
  on conflict (job_id, deadline, reminder_type) do nothing;

  perform public.enqueue_notification(
    job_row.customer_id, target_job, 'payment_deadline',
    'Payment window closed',
    'The payment window closed. Nothing was charged. Your driver offers are available again.',
    '/jobs/' || target_job::text,
    'payment-deadline-customer:' || target_job::text
  );
  perform public.enqueue_notification(
    former_driver, target_job, 'payment_deadline',
    'Job released',
    'The customer did not pay in time, so you are no longer assigned. Your offer is still available.',
    '/driver',
    'payment-deadline-driver:' || target_job::text
  );
  perform public.notify_admins(
    target_job, 'payment_deadline',
    'Unpaid job reopened',
    'The payment deadline passed. The driver was released and the offers are available again.',
    '/admin/requests/' || target_job::text,
    'payment-deadline-admin:' || target_job::text
  );
  return true;
end;
$function$;

revoke all on function public.release_overdue_job(uuid) from public, anon, authenticated;
grant execute on function public.release_overdue_job(uuid) to service_role;

create or replace function public.defer_payment_reminder(target uuid, next_send timestamptz)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  update public.payment_sms_reminders
  set status = 'pending',
      send_at = next_send,
      claimed_at = null,
      updated_at = now()
  where id = target
    and status = 'sending'
    and provider_sid is null
    and next_send < case when reminder_type = 'expired' then now() + interval '16 hours' else deadline end;
end;
$$;

revoke all on function public.defer_payment_reminder(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.defer_payment_reminder(uuid, timestamptz) to service_role;

create or replace function public.claim_expired_payment_notice()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  item public.payment_sms_reminders%rowtype;
  job_row public.jobs%rowtype;
  phone text;
  opted_out boolean;
  total_cents integer;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;

  update public.payment_sms_reminders
  set status = 'unknown',
      failure_reason = 'provider did not answer',
      updated_at = now()
  where status = 'sending'
    and reminder_type = 'expired'
    and provider_sid is null
    and claimed_at < now() - interval '2 minutes';

  select reminders.* into item
  from public.payment_sms_reminders reminders
  where reminders.status = 'pending'
    and reminders.reminder_type = 'expired'
    and reminders.send_at <= now()
  order by reminders.send_at, reminders.id
  for update skip locked
  limit 1;

  if not found then
    return null;
  end if;

  select * into job_row from public.jobs where id = item.job_id;
  select public.sms_e164(users.phone) into phone
  from auth.users
  where users.id = job_row.customer_id;
  select
    exists (
      select 1 from public.sms_consents consents
      where consents.profile_id = job_row.customer_id
        and consents.opted_out_at is not null
    )
    or exists (
      select 1 from public.sms_threads threads
      where threads.profile_id = job_row.customer_id
        and threads.opted_out
    )
    or not exists (
      select 1 from public.sms_consents consents
      where consents.profile_id = job_row.customer_id
        and consents.consented_at is not null
        and consents.opted_out_at is null
    )
  into opted_out;
  select (events.data->>'total_cents')::integer into total_cents
  from public.job_events events
  where events.job_id = item.job_id
    and events.type = 'payment_deadline'
    and events.data->>'total_cents' ~ '^[0-9]+$'
  order by events.created_at desc
  limit 1;

  update public.payment_sms_reminders
  set status = 'sending', claimed_at = now(), updated_at = now()
  where id = item.id;

  return jsonb_build_object(
    'id', item.id,
    'jobId', item.job_id,
    'reminderType', item.reminder_type,
    'deadline', item.deadline,
    'phone', phone,
    'optedOut', coalesce(opted_out, true),
    'isTest', coalesce(job_row.is_test, false),
    'totalCents', total_cents,
    'city', job_row.pickup_area,
    'service', job_row.service
  );
end;
$$;

revoke all on function public.claim_expired_payment_notice() from public, anon, authenticated;
grant execute on function public.claim_expired_payment_notice() to service_role;

create or replace function public.admin_booking_funnel(target_job uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  job_row public.jobs%rowtype;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'admin required';
  end if;
  select * into job_row from public.jobs where id = target_job;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'requestCreated', job_row.created_at,
    'firstOffer', (
      select min(created_at) from public.job_offers where job_id = target_job
    ),
    'offerViewed', (
      select min(views.viewed_at)
      from public.offer_views views
      join public.job_offers offers on offers.id = views.offer_id
      where offers.job_id = target_job
    ),
    'driverSelected', (
      select min(created_at) from public.job_events
      where job_id = target_job and type = 'offer_chosen'
    ),
    'paymentWindowExpired', (
      select max(created_at) from public.job_events
      where job_id = target_job and type = 'payment_deadline'
    ),
    'checkoutStarted', exists (
      select 1 from public.job_payments payments
      where payments.job_id = target_job and payments.checkout_session_id is not null
    ),
    'paymentAuthorized', job_row.payment_status in ('authorized', 'paid', 'captured'),
    'deliveryCompleted', job_row.status = 'completed',
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('event', events.event, 'at', events.created_at) order by events.created_at)
      from public.booking_events events
      where events.job_id = target_job
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.admin_booking_funnel(uuid) from public, anon, service_role;
grant execute on function public.admin_booking_funnel(uuid) to authenticated;

alter table public.sms_threads
  add column if not exists job_id uuid references public.jobs (id);

create or replace function public.link_inbound_text()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  owner uuid;
  open_job uuid;
  words text;
begin
  if new.direction is distinct from 'in' then
    return new;
  end if;
  select profile_id into owner from public.sms_threads where id = new.thread_id;
  if owner is null then
    return new;
  end if;
  select jobs.id into open_job
  from public.jobs
  where jobs.customer_id = owner
    and jobs.status in (
      'requested', 'in_review', 'quoted', 'open', 'assigned',
      'en_route', 'arrived', 'item_check', 'in_transit', 'delivered'
    )
  order by jobs.created_at desc
  limit 1;
  if open_job is not null then
    update public.sms_threads set job_id = open_job where id = new.thread_id;
  end if;
  words := upper(btrim(new.body));
  if words in ('STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'START', 'UNSTOP', 'YES') then
    return new;
  end if;
  perform public.notify_admins(
    open_job,
    'sms_help',
    'Customer replied by text',
    'A customer replied to a Pickuply text and may need help.',
    '/admin/sms/' || new.thread_id::text,
    'sms-help:' || new.id::text
  );
  return new;
end;
$$;

drop trigger if exists sms_messages_link_request on public.sms_messages;
create trigger sms_messages_link_request
  after insert on public.sms_messages
  for each row
  execute function public.link_inbound_text();
