-- Marketplace cleanup uses cancelled status so the request leaves the driver list.
-- That status is not a customer or assigned-booking cancellation, so it does not
-- create cancellation alerts or texts. A real cancellation still tells the customer,
-- the assigned driver, and admin. Pending new-job texts stop when a request leaves
-- the open list. Payment and assignment blocks on removal are unchanged.

create or replace function public.stop_pending_open_job_texts(target uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.transactional_sms
  set status = 'skipped',
      skip_reason = 'job_unavailable',
      retryable = false,
      updated_at = now()
  where job_id = target
    and kind in ('new_job', 'admin_followup')
    and status = 'queued'
    and provider_sid is null
    and send_started_at is null;
end;
$$;

revoke all on function public.stop_pending_open_job_texts(uuid) from public, anon, authenticated, service_role;


create or replace function public.notify_on_job()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  area text := left(coalesce(new.pickup_area, 'your area'), 80);
  due text;
  held text;
  driver_name text := 'Your driver';
  earn text := case
    when new.driver_pay_cents is null then null
    when new.driver_pay_cents % 100 = 0 then '$' || (new.driver_pay_cents / 100)::text
    else '$' || trim(to_char(new.driver_pay_cents / 100.0, 'FM999999990.00'))
  end;
begin
  if new.assigned_driver_id is not null then
    select coalesce(nullif(split_part(btrim(full_name), ' ', 1), ''), 'Your driver')
    into driver_name
    from public.profiles
    where id = new.assigned_driver_id;
  end if;

  if tg_op = 'INSERT' then
    perform public.enqueue_notification(
      new.customer_id, new.id, 'request_received', 'Request received',
      'We have your request in ' || area || '.',
      '/jobs/' || new.id, 'request-received:' || new.id
    );
    perform public.notify_admins(
      new.id, 'new_request', 'New request',
      'New request in ' || area || '.',
      '/admin/requests/' || new.id, 'new-request:' || new.id
    );
    return new;
  end if;

  if new.status is distinct from old.status then
    if new.status is distinct from 'open' then
      perform public.stop_pending_open_job_texts(new.id);
    end if;
    if new.status = 'quoted' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'quote_ready', 'Your quote is ready',
        'A price is ready for your request in ' || area || '.',
        '/jobs/' || new.id, 'quote-ready:' || new.id
      );
    elsif new.status = 'open' then
      perform public.notify_drivers_of_open_job(new);
    elsif new.status = 'assigned' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'driver_confirmed', 'Driver confirmed',
        'A driver is confirmed for your request in ' || area || '.',
        '/jobs/' || new.id, 'driver-confirmed:' || new.id
      );
      if new.assigned_driver_id is not null then
        perform public.enqueue_notification(
          new.assigned_driver_id, new.id, 'assigned', 'You are assigned',
          'The customer chose you for a job in ' || area || '.'
            || case when earn is null then '' else ' Your earnings are ' || earn || '.' end,
          '/driver/jobs/' || new.id, 'assigned:' || new.id
        );
      end if;
      if new.payment_status = 'awaiting_payment' then
        due := case
          when new.payment_due_at is null then 'before the driver can start'
          else to_char(new.payment_due_at at time zone 'America/New_York', 'Mon DD, HH12:MI AM') || ' ET'
        end;
        perform public.enqueue_notification(
          new.customer_id, new.id, 'payment_needed', 'Payment needed',
          'Payment is needed ' || due || ' for the job in ' || area || '.',
          '/jobs/' || new.id, 'payment-needed:' || new.id
        );
      end if;
    elsif new.status = 'en_route' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'en_route', 'Driver is on the way',
        driver_name || ' is on the way to pickup.',
        '/jobs/' || new.id, 'en-route:' || new.id
      );
    elsif new.status = 'arrived' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'arrived', 'Driver arrived',
        driver_name || ' has arrived at pickup.',
        '/jobs/' || new.id, 'arrived:' || new.id
      );
    elsif new.status = 'item_check' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'item_check', 'Item picked up',
        'Your item is picked up. Something wrong? Tell us within 10 minutes.',
        '/jobs/' || new.id, 'item-check:' || new.id
      );
    elsif new.status = 'in_transit' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'picked_up', 'Delivery proceeding',
        'Your item is on the way.',
        '/jobs/' || new.id, 'picked-up:' || new.id
      );
    elsif new.status = 'delivered' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'delivered', 'Confirm your delivery',
        'Confirm your delivery. If you do not respond, this finishes 24 hours after delivery.',
        '/jobs/' || new.id, 'delivered:' || new.id
      );
    elsif new.status = 'completed' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'completed', 'Delivery completed',
        'Delivery completed. Your receipt is ready, and you can leave a review.',
        '/jobs/' || new.id, 'completed:' || new.id
      );
    elsif new.status = 'cancelled' then
      -- Marketplace cleanup uses the same cancelled status. It is not a booking cancellation.
      if coalesce(current_setting('pickuply.marketplace_removal', true), '') is distinct from '1' then
        perform public.enqueue_notification(
          new.customer_id, new.id, 'cancelled', 'Cancelled',
          'The job in ' || area || ' was cancelled.',
          '/jobs/' || new.id, 'cancelled:' || new.id
        );
        if new.assigned_driver_id is not null then
          perform public.enqueue_notification(
            new.assigned_driver_id, new.id, 'cancelled', 'Job cancelled',
            'The job in ' || area || ' was cancelled.',
            '/driver/jobs/' || new.id, 'cancelled:' || new.id
          );
        end if;
      end if;
    elsif new.status = 'disputed' then
      perform public.enqueue_notification(
        new.customer_id, new.id, 'disputed', 'Problem reported',
        'Delivery paused while Pickuply reviews your report.',
        '/jobs/' || new.id, 'disputed:' || new.id
      );
      if new.assigned_driver_id is not null then
        perform public.enqueue_notification(
          new.assigned_driver_id, new.id, 'disputed', 'Problem reported',
          'A problem was reported on the job in ' || area || '.',
          '/driver/jobs/' || new.id, 'disputed:' || new.id
        );
      end if;
      perform public.notify_admins(
        new.id, 'disputed', 'Problem reported',
        'A problem was reported on a job in ' || area || '.',
        '/admin/requests/' || new.id, 'disputed:' || new.id
      );
    end if;
  end if;

  if new.payment_status is distinct from old.payment_status
    and new.payment_status = 'authorized' then
    held := case
      when new.price_cents is null then 'your total'
      when new.price_cents % 100 = 0 then '$' || (new.price_cents / 100)::text
      else '$' || trim(to_char(new.price_cents / 100.0, 'FM999999990.00'))
    end;
    perform public.enqueue_notification(
      new.customer_id, new.id, 'payment_confirmed',
      'Booking confirmed — ' || held || ' held on your card, charged after delivery.',
      'Booking confirmed — ' || held || ' held on your card, charged after delivery.',
      '/jobs/' || new.id, 'payment-confirmed:' || new.id
    );
    if new.assigned_driver_id is not null then
      perform public.enqueue_notification(
        new.assigned_driver_id, new.id, 'payment_confirmed',
        'Payment secured — you can start the trip.',
        'Payment secured — you can start the trip.'
          || case when earn is null then '' else ' Your earnings are ' || earn || '.' end,
        '/driver/jobs/' || new.id, 'payment-confirmed:' || new.id
      );
    end if;
  end if;

  return new;
end;
$$;

create or replace function public.admin_remove_from_marketplace(target uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := auth.uid();
  job_row public.jobs%rowtype;
  outcome text;
begin
  if not public.is_admin() then
    raise exception 'only an admin can remove a request from the marketplace';
  end if;

  select * into job_row from public.jobs where id = target for update;
  if not found then
    raise exception 'request not found';
  end if;

  outcome := public.marketplace_removal_code(job_row);
  if outcome = 'ready' then
    perform set_config('pickuply.marketplace_removal', '1', true);
    update public.jobs
    set status = 'cancelled'
    where id = target
      and status = 'open'
      and assigned_driver_id is null
      and accepted_offer_id is null;
    if not found then
      select * into job_row from public.jobs where id = target;
      outcome := public.marketplace_removal_code(job_row);
    else
      update public.job_offers
      set status = 'declined'
      where job_id = target
        and status = 'active';
      outcome := 'removed';
      insert into public.job_events (job_id, actor_id, type, data)
      values (
        target,
        actor,
        'removed_from_marketplace',
        jsonb_build_object('from', 'open', 'to', 'cancelled')
      );
    end if;
  end if;

  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (
    actor,
    'admin_remove_from_marketplace',
    'job',
    target,
    jsonb_build_object('outcome', outcome)
  );
  perform set_config('pickuply.marketplace_removal', '', true);
  return outcome;
end;
$$;

revoke all on function public.marketplace_removal_code(public.jobs) from public, anon, authenticated, service_role;
revoke all on function public.marketplace_removal_reason(uuid) from public, anon, service_role;
revoke all on function public.admin_remove_from_marketplace(uuid) from public, anon, service_role;
grant execute on function public.marketplace_removal_reason(uuid) to authenticated;
grant execute on function public.admin_remove_from_marketplace(uuid) to authenticated;

create or replace function public.admin_remove_verified_marketplace(
  target uuid,
  actor uuid,
  observed_payment_status text,
  verified_sessions text[],
  verified_intents text[],
  verified_charges text[]
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  job_row public.jobs%rowtype;
  outcome text;
  current_sessions text[] := array[]::text[];
  current_intents text[] := array[]::text[];
  current_charges text[] := array[]::text[];
begin
  if actor is null or not exists (
    select 1 from public.profiles
    where id = actor and role = 'admin' and not blocked
  ) then
    raise exception 'only an admin can remove a request from the marketplace';
  end if;

  select * into job_row from public.jobs where id = target for update;
  if not found then
    raise exception 'request not found';
  end if;

  outcome := public.marketplace_removal_eligibility(job_row);
  if outcome in ('ready', 'needs_stripe') then
    select coalesce(array_agg(distinct session_id), array[]::text[])
    into current_sessions
    from (
      select checkout_session_id as session_id from public.job_payments where job_id = target
      union all
      select checkout_session_id from public.payment_attempts where job_id = target
    ) found_ids
    where session_id is not null;

    select coalesce(array_agg(distinct intent_id), array[]::text[])
    into current_intents
    from (
      select payment_intent_id as intent_id from public.job_payments where job_id = target
      union all
      select payment_intent_id from public.payment_attempts where job_id = target
      union all
      select job_row.stripe_payment_intent_id
    ) found_ids
    where intent_id is not null;

    select coalesce(array_agg(distinct charge_id), array[]::text[])
    into current_charges
    from public.job_payments
    where job_id = target and charge_id is not null;

    if coalesce(job_row.payment_status, 'none')
        is distinct from coalesce(nullif(observed_payment_status, ''), 'none')
      or exists (
        select 1 from unnest(current_sessions) as id
        where id is not null and not (id = any(coalesce(verified_sessions, array[]::text[])))
      )
      or exists (
        select 1 from unnest(current_intents) as id
        where id is not null and not (id = any(coalesce(verified_intents, array[]::text[])))
      )
      or exists (
        select 1 from unnest(current_charges) as id
        where id is not null and not (id = any(coalesce(verified_charges, array[]::text[])))
      ) then
      outcome := 'payment_changed';
    end if;
  end if;

  if outcome in ('ready', 'needs_stripe') then
    perform set_config('pickuply.marketplace_removal', '1', true);
    update public.jobs
    set status = 'cancelled'
    where id = target
      and status = 'open'
      and assigned_driver_id is null
      and accepted_offer_id is null
      and coalesce(payment_status, 'none') in ('none', 'failed', 'canceled')
      and coalesce(payment_status, 'none') = coalesce(nullif(observed_payment_status, ''), 'none');
    if not found then
      select * into job_row from public.jobs where id = target;
      outcome := public.marketplace_removal_eligibility(job_row);
      if outcome in ('ready', 'needs_stripe') then
        outcome := 'payment_changed';
      end if;
    else
      update public.job_offers
      set status = 'declined'
      where job_id = target
        and status = 'active';
      outcome := 'removed';
      insert into public.job_events (job_id, actor_id, type, data)
      values (
        target,
        actor,
        'removed_from_marketplace',
        jsonb_build_object('from', 'open', 'to', 'cancelled')
      );
    end if;
  end if;

  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (
    actor,
    'admin_remove_from_marketplace',
    'job',
    target,
    jsonb_build_object('outcome', outcome)
  );
  perform set_config('pickuply.marketplace_removal', '', true);
  return outcome;
end;
$$;

revoke all on function public.marketplace_removal_eligibility(public.jobs) from public, anon, authenticated, service_role;
revoke all on function public.marketplace_removal_reason(uuid) from public, anon, service_role;
grant execute on function public.marketplace_removal_reason(uuid) to authenticated;
revoke all on function public.admin_remove_verified_marketplace(uuid, uuid, text, text[], text[], text[]) from public, anon, authenticated;
grant execute on function public.admin_remove_verified_marketplace(uuid, uuid, text, text[], text[], text[]) to service_role;
