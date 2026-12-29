-- Scheduling and time labels follow the job's market. Georgia stays on America/New_York.
-- Stored instants and fixed-length deadlines do not change.

create function pg_temp.patch(fn regprocedure, find text, replacement text)
returns void language plpgsql as $$
declare
  src text := replace(pg_get_functiondef(fn), chr(13), '');
  needle text := replace(find, chr(13), '');
begin
  if position(needle in src) = 0 then
    raise exception 'patch target not found in %: %', fn, needle;
  end if;
  execute replace(src, needle, replacement);
end;
$$;

alter table public.jobs drop constraint jobs_pickup_timezone_check;
alter table public.jobs drop constraint jobs_schedule_pair_check;
alter table public.jobs add constraint jobs_schedule_pair_check check (
  (pickup_availability is null and pickup_timezone is null)
  or (pickup_availability is not null and pickup_timezone is not null)
);

create function public.job_timezone(target_job uuid)
returns text language sql stable security definer set search_path = public as $$
  select public.market_timezone((select market_id from public.jobs where id = target_job));
$$;

create function public.timezone_label(tz text)
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select timezone_label from public.markets where timezone = tz limit 1), tz);
$$;

create function public.feed_date_group_in_zone(preferred text, tz text, at_time timestamptz default now())
returns text language sql stable set search_path = public as $$
  select case
    when preferred in ('asap', 'today') then 'today'
    when preferred ~ '^\d{4}-\d{2}-\d{2}$' and preferred::date <= (timezone(tz, at_time))::date then 'today'
    when preferred ~ '^\d{4}-\d{2}-\d{2}$' and preferred::date = (timezone(tz, at_time))::date + 1 then 'tomorrow'
    when preferred ~ '^\d{4}-\d{2}-\d{2}$'
      and preferred::date <= (date_trunc('week', timezone(tz, at_time))::date + 6) then 'later_week'
    else 'later'
  end;
$$;

create function public.booking_date_allowed_in_zone(preferred text, tz text, at_time timestamptz default now())
returns boolean language plpgsql stable set search_path = public as $$
declare
  today date := (timezone(tz, at_time))::date;
begin
  if preferred is null or preferred in ('asap', 'today', '') then
    return true;
  end if;
  if preferred !~ '^\d{4}-\d{2}-\d{2}$' then
    return false;
  end if;
  return preferred::date >= today and preferred::date <= today + 6;
end;
$$;

-- Same rule as pickup_instant: a skipped spring-forward time is refused and a
-- repeated fall-back time uses the later (standard time) occurrence.
create function public.pickup_instant_in_zone(day text, clock text, tz text)
returns timestamptz language plpgsql stable set search_path = public as $$
declare
  moment timestamptz;
begin
  if day is null or clock is null
    or day !~ '^\d{4}-\d{2}-\d{2}$'
    or clock !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'Enter a pickup date and time.';
  end if;
  moment := (day || ' ' || clock || ':00')::timestamp at time zone tz;
  if to_char(moment at time zone tz, 'YYYY-MM-DD HH24:MI') is distinct from day || ' ' || clock then
    raise exception 'That time does not exist in the pickup time zone.';
  end if;
  return moment;
end;
$$;

create function public.booking_instant_allowed_in_zone(moment timestamptz, tz text)
returns boolean language sql stable set search_path = public as $$
  select moment is not null
    and public.booking_date_allowed_in_zone(to_char(moment at time zone tz, 'YYYY-MM-DD'), tz);
$$;

create function public.coarse_time_window_in_zone(moment timestamptz, tz text)
returns public.time_window language sql stable set search_path = public as $$
  select (case
    when extract(hour from moment at time zone tz) < 12 then 'morning'
    when extract(hour from moment at time zone tz) < 17 then 'afternoon'
    else 'evening'
  end)::public.time_window;
$$;

create function public.payment_due_label(due timestamptz, tz text)
returns text language sql stable security definer set search_path = public as $$
  select to_char(due at time zone tz, 'Mon DD, HH12:MI AM') || ' ' || public.timezone_label(tz);
$$;

-- A driver's own market, else the market of their latest job, else Eastern.
create function public.profile_timezone(target uuid)
returns text language sql stable security definer set search_path = public as $$
  select public.market_timezone(coalesce(
    (select market_id from public.driver_markets where driver_id = target and is_home limit 1),
    (select market_id from public.jobs where customer_id = target and market_id is not null order by created_at desc limit 1)
  ));
$$;

select pg_temp.patch('public.guard_booking_window()',
  'public.booking_date_allowed(new.preferred_date)',
  'public.booking_date_allowed_in_zone(new.preferred_date, public.market_timezone(new.market_id))');
select pg_temp.patch('public.driver_browse_jobs()',
  'public.feed_date_group(j.preferred_date)',
  'public.feed_date_group_in_zone(j.preferred_date, public.market_timezone(j.market_id))');

select pg_temp.patch('public.apply_pickup_schedule(uuid, jsonb)',
  'public.pickup_instant(entry->>''date'', entry->>''start'')',
  'public.pickup_instant_in_zone(entry->>''date'', entry->>''start'', public.market_timezone(job_row.market_id))');
select pg_temp.patch('public.apply_pickup_schedule(uuid, jsonb)',
  'public.pickup_instant(entry->>''date'', entry->>''end'')',
  'public.pickup_instant_in_zone(entry->>''date'', entry->>''end'', public.market_timezone(job_row.market_id))');
select pg_temp.patch('public.apply_pickup_schedule(uuid, jsonb)',
  'public.booking_date_allowed(day)',
  'public.booking_date_allowed_in_zone(day, public.market_timezone(job_row.market_id))');
select pg_temp.patch('public.apply_pickup_schedule(uuid, jsonb)',
  'public.pickup_instant(day, start_clock)',
  'public.pickup_instant_in_zone(day, start_clock, public.market_timezone(job_row.market_id))');
select pg_temp.patch('public.apply_pickup_schedule(uuid, jsonb)',
  'public.pickup_instant(day, end_clock)',
  'public.pickup_instant_in_zone(day, end_clock, public.market_timezone(job_row.market_id))');
select pg_temp.patch('public.apply_pickup_schedule(uuid, jsonb)',
  'public.coarse_time_window(first_start)',
  'public.coarse_time_window_in_zone(first_start, public.market_timezone(job_row.market_id))');

select pg_temp.patch('public.offer_schedule(uuid, text, text, uuid)',
  'public.pickup_instant(proposed_date, proposed_time)',
  'public.pickup_instant_in_zone(proposed_date, proposed_time, public.market_timezone(job_row.market_id))');
select pg_temp.patch('public.offer_schedule(uuid, text, text, uuid)',
  'public.booking_instant_allowed(arrival)',
  'public.booking_instant_allowed_in_zone(arrival, public.market_timezone(job_row.market_id))');
select pg_temp.patch('public.assert_saved_schedule(public.job_offers, public.jobs)',
  'public.booking_instant_allowed(offer_row.proposed_pickup_start)',
  'public.booking_instant_allowed_in_zone(offer_row.proposed_pickup_start, public.market_timezone(job_row.market_id))');

select pg_temp.patch(fn, '''America/New_York''', 'public.market_timezone(job_row.market_id)')
from unnest(array[
  'public.apply_pickup_schedule(uuid, jsonb)',
  'public.update_open_pickup_timing(uuid, text)',
  'public.flag_driver_no_show(uuid)'
]::regprocedure[]) fn;

select pg_temp.patch('public.customer_update_open_request(uuid, text, text, text, text, text, text, boolean)',
  'public.booking_date_allowed(date_value)',
  'public.booking_date_allowed_in_zone(date_value, public.market_timezone(job_row.market_id))');
select pg_temp.patch('public.request_reschedule(uuid, text, text)',
  'public.booking_date_allowed(next_date)',
  'public.booking_date_allowed_in_zone(next_date, public.job_timezone(target_job))');

select pg_temp.patch('public.notify_on_job()',
  'to_char(new.payment_due_at at time zone ''America/New_York'', ''Mon DD, HH12:MI AM'') || '' ET''',
  'public.payment_due_label(new.payment_due_at, public.market_timezone(new.market_id))');
select pg_temp.patch('public.announcement_sms_state(uuid, text, timestamptz)',
  '''America/New_York''', 'public.profile_timezone(target)');

revoke all on function
  public.job_timezone(uuid), public.timezone_label(text),
  public.feed_date_group_in_zone(text, text, timestamptz),
  public.booking_date_allowed_in_zone(text, text, timestamptz),
  public.pickup_instant_in_zone(text, text, text),
  public.booking_instant_allowed_in_zone(timestamptz, text),
  public.coarse_time_window_in_zone(timestamptz, text),
  public.payment_due_label(timestamptz, text), public.profile_timezone(uuid)
from public, anon, authenticated, service_role;
grant execute on function public.job_timezone(uuid), public.profile_timezone(uuid) to service_role;

drop function pg_temp.patch(regprocedure, text, text);
