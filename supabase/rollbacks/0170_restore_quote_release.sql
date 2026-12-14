-- Rolls back the booking-conversion database changes.
-- Restores the previous payment-window release. Does not change payouts, transfers, or earnings.
-- Does not text anyone and does not rewrite requests that were already released.
-- Also removes the 0171 permission that lets a release clear a saved price.
-- Do not apply this file unless the owner asks to undo 0170 and 0171.
-- Stop if an expiration text was already sent. Those rows use the new reminder type.

do $$
declare
  src text := replace(pg_get_functiondef('public.guard_jobs()'::regprocedure), chr(13), '');
  old_text text := replace($old$  prices_allowed boolean := coalesce(public.can_set_quote_prices(), false)
    or coalesce(current_setting('pickuply.offer_chosen', true), '') = 'yes'
    or coalesce(current_setting('pickuply.job_claimed', true), '') = 'yes';$old$, chr(13), '');
  new_text text := replace($new$  prices_allowed boolean := coalesce(public.can_set_quote_prices(), false)
    or coalesce(current_setting('pickuply.offer_chosen', true), '') = 'yes'
    or coalesce(current_setting('pickuply.job_claimed', true), '') = 'yes'
    or (
      coalesce(current_setting('pickuply.system_release', true), '') = 'yes'
      and new.price_cents is null
      and new.driver_pay_cents is null
      and new.platform_fee_cents is null
      and new.service_fee_cents is null
    );$new$, chr(13), '');
  next text;
begin
  next := replace(src, new_text, old_text);
  if next = src then
    raise exception 'guard_jobs release price clear was not found';
  end if;
  execute next;
end $$;

do $$
begin
  if exists (
    select 1 from public.payment_sms_reminders
    where reminder_type = 'expired' and provider_sid is not null
  ) then
    raise exception 'an expiration text was already sent';
  end if;
end $$;

delete from public.payment_sms_reminders
where reminder_type = 'expired' and provider_sid is null;

alter table public.payment_sms_reminders
  drop constraint if exists payment_sms_reminders_type;

alter table public.payment_sms_reminders
  add constraint payment_sms_reminders_type
  check (reminder_type in ('selected', 'after_30', 'before_30', 'before_10'));

drop trigger if exists sms_messages_link_request on public.sms_messages;
drop trigger if exists offer_views_note_booking on public.offer_views;
drop trigger if exists job_offers_note_first on public.job_offers;
drop trigger if exists jobs_note_booking_step on public.jobs;

drop function if exists public.link_inbound_text();
drop function if exists public.note_offer_view();
drop function if exists public.note_first_offer();
drop function if exists public.note_booking_step();
drop function if exists public.admin_booking_funnel(uuid);
drop function if exists public.claim_expired_payment_notice();
drop function if exists public.defer_payment_reminder(uuid, timestamptz);
drop function if exists public.record_booking_event(uuid, text, jsonb);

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
  if job_row.pricing_method is distinct from 'quote' then
    update public.job_offers
    set status = 'active'
    where id in (
      select distinct on (offers.driver_id) offers.id
      from public.job_offers offers
      where offers.job_id = target_job
        and offers.unavailable_at is null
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
  end if;

  perform set_config('pickuply.system_release', 'yes', true);
  perform set_config('pickuply.system_payment', 'yes', true);
  update public.jobs
  set status = 'open',
      assigned_driver_id = null,
      accepted_offer_id = null,
      payment_status = 'none',
      payment_due_at = null
  where id = target_job;

  insert into public.job_events (job_id, actor_id, type, data)
  values (
    target_job, null, 'payment_deadline',
    jsonb_build_object('released_driver_id', former_driver, 'pricing_method', job_row.pricing_method)
  );
  perform public.enqueue_notification(
    job_row.customer_id, target_job, 'payment_deadline',
    'Payment window closed',
    'The payment window closed. Your driver offers are available again.',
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

alter table public.sms_threads drop column if exists job_id;
drop table if exists public.booking_events;
alter table public.platform_settings drop column if exists offer_price_alerts_enabled_at;
