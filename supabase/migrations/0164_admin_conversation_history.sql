-- Admin conversation history. Closed threads stay visible to an admin.
-- Do not apply this file to the hosted project until the owner approves.
-- Existing bookings, messages, payments, and cancellation rules are not changed.

drop function if exists public.admin_conversation_history(boolean, text, text, text);

create or replace function public.admin_conversation_history(
  include_test boolean,
  list_filter text,
  search_text text,
  on_date text,
  page_number integer default 1,
  page_size integer default 25
)
returns table (
  thread_id uuid,
  kind text,
  label text,
  customer_name text,
  driver_name text,
  earlier_drivers text,
  job_id uuid,
  job_status text,
  payment_status text,
  unread integer,
  last_at timestamptz,
  group_name text,
  cancel_by text,
  cancel_reason text,
  message_count integer,
  attachment_count integer,
  total_count integer
)
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  lane boolean := public.actor_is_test();
  show_all boolean := coalesce(include_test, false) and public.is_admin() and not lane;
  chosen text := case
    when list_filter in ('active', 'completed', 'cancelled', 'archived') then list_filter
    else 'all'
  end;
  needle text := replace(replace(btrim(coalesce(search_text, '')), '%', ''), '_', '');
  day date := case
    when on_date ~ '^\d{4}-\d{2}-\d{2}$' then on_date::date
    else null
  end;
  row_limit integer := least(greatest(coalesce(page_size, 25), 1), 50);
  offset_rows integer := (least(greatest(coalesce(page_number, 1), 1), 1000) - 1) * row_limit;
begin
  if not public.is_admin() then
    return;
  end if;

  return query
  with threads as (
    select
      message_threads.*,
      jobs.status::text as booking_status,
      jobs.payment_status as booking_payment,
      jobs.created_at as job_created_at,
      jobs.is_test as job_test,
      customer.full_name as customer_label,
      customer.is_test as customer_test,
      driver.full_name as driver_label,
      (
        select max(messages.created_at)
        from public.messages
        where messages.thread_id = message_threads.id
          and messages.deleted_at is null
      ) as latest_at
    from public.message_threads
    left join public.jobs on jobs.id = message_threads.job_id
    left join public.profiles customer on customer.id = message_threads.requester_id
    left join public.profiles driver on driver.id = message_threads.driver_id
  ),
  grouped as (
    select
      threads.*,
      case
        when threads.archived_at is not null then 'archived'
        when threads.kind = 'support' and threads.resolved_at is not null then 'archived'
        when threads.booking_status = 'cancelled' then 'cancelled'
        when threads.booking_status = 'completed' then 'completed'
        else 'active'
      end as conversation_group
    from threads
    where (
      show_all
      or coalesce(threads.job_test, threads.customer_test, false) = lane
    )
  ),
  matched as (
    select
      grouped.id,
      grouped.kind,
      case
        when grouped.kind = 'support' then 'Support · ' || split_part(coalesce(grouped.customer_label, 'Pickuply'), ' ', 1)
        else 'Job in ' || left(coalesce(jobs.pickup_area, 'the service area'), 80)
      end as row_label,
      nullif(btrim(coalesce(grouped.customer_label, '')), '') as row_customer,
      nullif(btrim(coalesce(grouped.driver_label, '')), '') as row_driver,
      (
        select string_agg(names.name, ', ' order by names.name)
        from (
          select distinct split_part(coalesce(sender.full_name, 'Driver'), ' ', 1) as name
          from public.messages earlier
          join public.profiles sender on sender.id = earlier.sender_id
          where earlier.thread_id = grouped.id
            and sender.role = 'driver'
            and earlier.sender_id is distinct from grouped.driver_id
        ) names
      ) as row_earlier,
      grouped.job_id as row_job,
      grouped.booking_status as row_status,
      grouped.booking_payment as row_payment,
      (
        select count(*)::integer
        from public.messages
        where messages.thread_id = grouped.id
          and messages.deleted_at is null
          and messages.sender_id is distinct from auth.uid()
          and messages.created_at > coalesce(
            (
              select message_reads.last_read_at
              from public.message_reads
              where message_reads.thread_id = grouped.id
                and message_reads.profile_id = auth.uid()
            ),
            '-infinity'::timestamptz
          )
      ) as row_unread,
      grouped.latest_at as row_last,
      grouped.conversation_group as row_group,
      (
        select coalesce(actor.full_name, 'Pickuply')
        from public.job_events events
        left join public.profiles actor on actor.id = events.actor_id
        where events.job_id = grouped.job_id
          and events.type in ('customer_cancel', 'admin_cancel', 'pickup_rejected', 'customer_no_show')
        order by events.created_at desc
        limit 1
      ) as row_cancel_by,
      (
        select nullif(events.data->>'reason', '')
        from public.job_events events
        where events.job_id = grouped.job_id
          and events.type in ('customer_cancel', 'admin_cancel', 'pickup_rejected', 'customer_no_show')
        order by events.created_at desc
        limit 1
      ) as row_cancel_reason,
      (
        select count(*)::integer
        from public.messages
        where messages.thread_id = grouped.id
          and messages.deleted_at is null
      ) as row_messages,
      (
        select count(*)::integer
        from public.message_attachments
        where message_attachments.thread_id = grouped.id
      ) as row_files,
      grouped.created_at as row_created
    from grouped
    left join public.jobs on jobs.id = grouped.job_id
    where (chosen = 'all' or grouped.conversation_group = chosen)
      and (
        needle = ''
        or grouped.job_id::text ilike '%' || needle || '%'
        or grouped.id::text ilike '%' || needle || '%'
        or coalesce(grouped.customer_label, '') ilike '%' || needle || '%'
        or coalesce(grouped.driver_label, '') ilike '%' || needle || '%'
        or exists (
          select 1
          from public.messages earlier
          join public.profiles sender on sender.id = earlier.sender_id
          where earlier.thread_id = grouped.id
            and sender.role = 'driver'
            and coalesce(sender.full_name, '') ilike '%' || needle || '%'
        )
      )
      and (
        day is null
        or (grouped.created_at at time zone 'America/New_York')::date = day
        or (grouped.latest_at at time zone 'America/New_York')::date = day
        or (grouped.job_created_at at time zone 'America/New_York')::date = day
      )
  )
  select
    matched.id,
    matched.kind,
    matched.row_label,
    matched.row_customer,
    matched.row_driver,
    matched.row_earlier,
    matched.row_job,
    matched.row_status,
    matched.row_payment,
    matched.row_unread,
    matched.row_last,
    matched.row_group,
    matched.row_cancel_by,
    matched.row_cancel_reason,
    matched.row_messages,
    matched.row_files,
    count(*) over ()::integer
  from matched
  order by
    case when matched.row_group = 'active' then 0 else 1 end,
    matched.row_last desc nulls last,
    matched.row_created desc
  limit row_limit
  offset offset_rows;
end;
$function$;

revoke all on function public.admin_conversation_history(boolean, text, text, text, integer, integer) from public, anon, service_role;
grant execute on function public.admin_conversation_history(boolean, text, text, text, integer, integer) to authenticated;
