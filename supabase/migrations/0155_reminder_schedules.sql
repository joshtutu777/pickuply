-- Reminder schedules for offers, pickups, unread booking messages, and support.
-- Nothing is sent until reminder_schedules_enabled_at is set. This file does not send a text.

alter table public.platform_settings
  add column if not exists reminder_schedules_enabled_at timestamptz;

alter table public.jobs
  add column if not exists offer_reminders_paused_at timestamptz;

create or replace function public.pause_offer_reminders(target_job uuid, paused boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'admin required';
  end if;
  update public.jobs
  set offer_reminders_paused_at = case when paused then now() else null end
  where id = target_job
    and status = 'open';
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'pause_offer_reminders', 'job', target_job, jsonb_build_object('paused', paused));
end;
$$;

revoke all on function public.pause_offer_reminders(uuid, boolean) from public, anon, service_role;
grant execute on function public.pause_offer_reminders(uuid, boolean) to authenticated;

create or replace function public.admin_offer_wait_queue()
returns table (
  job_id uuid,
  customer_name text,
  service text,
  pickup_area text,
  offer_count integer,
  first_offer_at timestamptz,
  offers_viewed boolean,
  paused boolean,
  reminders_sent integer,
  stages_recorded integer,
  last_reminder_at timestamptz,
  last_reminder_status text,
  payment_status text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    jobs.id,
    profiles.full_name,
    jobs.service,
    jobs.pickup_area,
    count(distinct offers.id)::integer,
    min(offers.created_at),
    bool_or(views.offer_id is not null),
    jobs.offer_reminders_paused_at is not null,
    (count(distinct texts.id) filter (where texts.status <> 'skipped'))::integer,
    count(distinct texts.id)::integer,
    max(texts.created_at),
    (array_agg(texts.status order by texts.created_at desc))[1],
    jobs.payment_status
  from public.jobs
  join public.profiles on profiles.id = jobs.customer_id
  join public.job_offers offers on offers.job_id = jobs.id
    and offers.status = 'active'
    and (offers.expires_at is null or offers.expires_at > now())
  left join public.offer_views views on views.offer_id = offers.id
  left join public.transactional_sms texts on texts.job_id = jobs.id and texts.kind = 'offer_reminder'
  where public.is_admin()
    and jobs.is_test = false
    and jobs.status = 'open'
  group by jobs.id, profiles.full_name
  order by min(offers.created_at);
$$;

revoke all on function public.admin_offer_wait_queue() from public, anon, service_role;
grant execute on function public.admin_offer_wait_queue() to authenticated;

create or replace function public.admin_offer_reminder_summary()
returns table (stage text, reminded integer, selected integer, paid integer)
language sql
stable
security definer
set search_path = public
as $$
  select
    split_part(texts.dedupe_key, ':', 3),
    count(distinct texts.job_id)::integer,
    count(distinct texts.job_id) filter (where jobs.assigned_driver_id is not null)::integer,
    count(distinct texts.job_id) filter (where jobs.payment_status in ('authorized', 'paid', 'captured'))::integer
  from public.transactional_sms texts
  join public.jobs on jobs.id = texts.job_id
  where public.is_admin()
    and texts.kind = 'offer_reminder'
    and texts.status <> 'skipped'
    and jobs.is_test = false
  group by split_part(texts.dedupe_key, ':', 3);
$$;

revoke all on function public.admin_offer_reminder_summary() from public, anon, service_role;
grant execute on function public.admin_offer_reminder_summary() to authenticated;

create or replace function public.admin_driver_action_queue()
returns table (
  job_id uuid,
  customer_name text,
  driver_name text,
  payment_status text,
  authorized_at timestamptz,
  acknowledged boolean,
  pickup_at timestamptz,
  minutes_overdue integer,
  unread_messages integer,
  last_reminder_at timestamptz,
  last_reminder_status text,
  needs_admin boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select
    jobs.id,
    customer.full_name,
    driver.full_name,
    jobs.payment_status,
    (
      select max(job_events.created_at)
      from public.job_events
      where job_events.job_id = jobs.id and job_events.type = 'payment_authorized'
    ),
    exists (
      select 1 from public.job_events
      where job_events.job_id = jobs.id and job_events.type = 'driver_acknowledged'
    ),
    jobs.scheduled_pickup_start,
    case
      when jobs.scheduled_pickup_start is null or jobs.scheduled_pickup_start > now() then 0
      else floor(extract(epoch from (now() - jobs.scheduled_pickup_start)) / 60)::integer
    end,
    (
      select count(*)::integer
      from public.messages
      join public.message_threads on message_threads.id = messages.thread_id
      left join public.message_reads on message_reads.thread_id = messages.thread_id
        and message_reads.profile_id = jobs.assigned_driver_id
      where message_threads.job_id = jobs.id
        and message_threads.archived_at is null
        and message_threads.driver_id = jobs.assigned_driver_id
        and messages.sender_id = jobs.customer_id
        and (message_reads.last_read_at is null or messages.created_at > message_reads.last_read_at)
    ),
    texts.created_at,
    texts.status,
    (
      (jobs.scheduled_pickup_start is not null and jobs.scheduled_pickup_start <= now())
      or (
        not exists (
          select 1 from public.job_events
          where job_events.job_id = jobs.id and job_events.type = 'driver_acknowledged'
        )
        and exists (
          select 1 from public.job_events
          where job_events.job_id = jobs.id
            and job_events.type = 'payment_authorized'
            and job_events.created_at <= now() - interval '20 minutes'
        )
      )
    )
  from public.jobs
  join public.profiles customer on customer.id = jobs.customer_id
  left join public.profiles driver on driver.id = jobs.assigned_driver_id
  left join lateral (
    select created_at, status
    from public.transactional_sms
    where job_id = jobs.id
      and kind in ('ack_reminder', 'pickup_upcoming', 'pickup_missed', 'pickup_urgent', 'admin_pickup_late')
    order by created_at desc
    limit 1
  ) texts on true
  where public.is_admin()
    and jobs.is_test = false
    and jobs.status = 'assigned'
    and jobs.payment_status in ('authorized', 'paid');
$$;

revoke all on function public.admin_driver_action_queue() from public, anon, service_role;
grant execute on function public.admin_driver_action_queue() to authenticated;

create or replace function public.admin_help_attention()
returns table (
  request_id uuid,
  case_number text,
  requester_name text,
  status text,
  latest_reply_at timestamptz,
  waiting_minutes integer,
  last_admin_at timestamptz,
  sms_status text,
  escalation text,
  needs_admin boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select
    requests.id,
    requests.case_number,
    profiles.full_name,
    requests.status,
    latest.created_at,
    case
      when admin_reply.created_at is not null
        and admin_reply.created_at >= coalesce(attention.created_at, requests.created_at) then 0
      else greatest(0, floor(extract(epoch from (now() - coalesce(attention.created_at, requests.created_at))) / 60))::integer
    end,
    admin_reply.created_at,
    texts.status,
    case
      when texts.dedupe_key like 'support:wait:2h:%' then '2 hours'
      when texts.dedupe_key like 'support:wait:30m:%' then '30 minutes'
      else ''
    end,
    requests.status <> 'resolved'
      and (admin_reply.created_at is null or admin_reply.created_at < coalesce(attention.created_at, requests.created_at))
  from public.help_requests requests
  join public.profiles on profiles.id = requests.profile_id
  left join lateral (
    select created_at from public.help_messages
    where request_id = requests.id
    order by created_at desc
    limit 1
  ) latest on true
  left join lateral (
    select created_at from public.help_messages
    where request_id = requests.id and sender_id = requests.profile_id
    order by created_at desc
    limit 1
  ) attention on true
  left join lateral (
    select help_messages.created_at
    from public.help_messages
    join public.profiles sender on sender.id = help_messages.sender_id
    where help_messages.request_id = requests.id and sender.role = 'admin'
    order by help_messages.created_at desc
    limit 1
  ) admin_reply on true
  left join lateral (
    select status, dedupe_key
    from public.transactional_sms
    where dedupe_key like 'support:%:' || requests.id::text || ':%'
       or dedupe_key like 'support:wait:%:' || requests.id::text || ':%'
    order by created_at desc
    limit 1
  ) texts on true
  where public.is_admin()
  order by (
    requests.status <> 'resolved'
    and (admin_reply.created_at is null or admin_reply.created_at < coalesce(attention.created_at, requests.created_at))
  ) desc, requests.updated_at desc;
$$;

revoke all on function public.admin_help_attention() from public, anon, service_role;
grant execute on function public.admin_help_attention() to authenticated;

create or replace function public.admin_support_attention()
returns table (
  ticket_id uuid,
  reference text,
  requester_name text,
  status text,
  latest_reply_at timestamptz,
  waiting_minutes integer,
  last_admin_at timestamptz,
  sms_status text,
  escalation text,
  needs_admin boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select
    tickets.id,
    tickets.reference,
    tickets.first_name,
    tickets.status,
    latest.created_at,
    case
      when admin_reply.created_at is not null
        and admin_reply.created_at >= coalesce(attention.created_at, tickets.created_at) then 0
      else greatest(0, floor(extract(epoch from (now() - coalesce(attention.created_at, tickets.created_at))) / 60))::integer
    end,
    admin_reply.created_at,
    texts.status,
    case
      when texts.dedupe_key like 'support:wait:2h:%' then '2 hours'
      when texts.dedupe_key like 'support:wait:30m:%' then '30 minutes'
      else ''
    end,
    tickets.status not in ('resolved', 'closed')
      and (admin_reply.created_at is null or admin_reply.created_at < coalesce(attention.created_at, tickets.created_at))
  from public.support_tickets tickets
  left join lateral (
    select created_at from public.support_ticket_messages
    where ticket_id = tickets.id and kind <> 'internal'
    order by created_at desc
    limit 1
  ) latest on true
  left join lateral (
    select created_at from public.support_ticket_messages
    where ticket_id = tickets.id and kind = 'customer'
    order by created_at desc
    limit 1
  ) attention on true
  left join lateral (
    select created_at from public.support_ticket_messages
    where ticket_id = tickets.id and kind = 'admin'
    order by created_at desc
    limit 1
  ) admin_reply on true
  left join lateral (
    select status, dedupe_key
    from public.transactional_sms
    where dedupe_key like 'support:%:' || tickets.id::text || ':%'
       or dedupe_key like 'support:wait:%:' || tickets.id::text || ':%'
    order by created_at desc
    limit 1
  ) texts on true
  where public.is_admin()
    and tickets.is_test = false
  order by (
    tickets.status not in ('resolved', 'closed')
    and (admin_reply.created_at is null or admin_reply.created_at < coalesce(attention.created_at, tickets.created_at))
  ) desc, tickets.updated_at desc;
$$;

revoke all on function public.admin_support_attention() from public, anon, service_role;
grant execute on function public.admin_support_attention() to authenticated;

create or replace function public.reminder_schedules_ready()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select true;
$$;

revoke all on function public.reminder_schedules_ready() from public, anon, authenticated;
grant execute on function public.reminder_schedules_ready() to service_role;
