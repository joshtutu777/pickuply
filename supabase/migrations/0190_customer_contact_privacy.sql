-- Customer contact privacy.
-- Drivers never read job_private directly. The assigned driver gets only the
-- operational fields through driver_job_details(), and only while the booking
-- is active and for 24 hours after it ends. is_assigned_driver() is unchanged
-- because jobs, photos, and storage still use it.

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

-- Only the customer and an admin read the private row.
alter policy job_private_select_parties on public.job_private
  using (
    (public.is_admin() and public.test_lane_matches(public.job_is_test(job_id)))
    or exists (select 1 from public.jobs where jobs.id = job_private.job_id and jobs.customer_id = auth.uid())
  );

-- Hides phone numbers and email addresses typed into free text.
create function public.hide_contact_details(value text)
returns text language sql immutable set search_path = public as $$
  select case when value is null then null else regexp_replace(
    regexp_replace(value, '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '[contact info hidden]', 'gi'),
    '(?<![0-9])(\+?1[[:space:].-]*)?\(?[0-9]{3}\)?[[:space:].-]*[0-9]{3}[[:space:].-]*[0-9]{4}(?![0-9])',
    '[contact info hidden]', 'g') end;
$$;
revoke all on function public.hide_contact_details(text) from public, anon, authenticated;

-- When driver access ends. Null while the booking is active.
-- A dispute starts the same 24-hour clock and never restarts or extends it.
create function public.driver_details_expire_at(target_job uuid)
returns timestamptz language sql stable security definer set search_path = public as $$
  select case
    when j.status = 'completed' then coalesce(j.completed_at, public.job_completed_at(j.id)) + interval '24 hours'
    when j.status = 'disputed' then coalesce(
      least(
        j.completed_at,
        (select min(e.created_at) from public.job_events e
          where e.job_id = j.id and e.type = 'status' and e.data->>'to' in ('completed', 'disputed')),
        (select d.opened_at from public.job_disputes d where d.job_id = j.id)
      ) + interval '24 hours',
      '-infinity'::timestamptz)
  end
  from public.jobs j
  where j.id = target_job;
$$;
revoke all on function public.driver_details_expire_at(uuid) from public, anon, authenticated;

create function public.driver_job_details(target_job uuid)
returns table (
  customer_name text,
  pickup_address text,
  pickup_unit text,
  dropoff_address text,
  dropoff_unit text,
  access_notes text,
  delivery_notes text,
  pickup_lat double precision,
  pickup_lng double precision,
  dropoff_lat double precision,
  dropoff_lng double precision,
  visible_until timestamptz
)
language sql stable security definer set search_path = public as $$
  select
    public.hide_contact_details(p.customer_name),
    public.hide_contact_details(p.pickup_address),
    public.hide_contact_details(p.pickup_unit),
    public.hide_contact_details(p.dropoff_address),
    public.hide_contact_details(p.dropoff_unit),
    public.hide_contact_details(p.access_notes),
    public.hide_contact_details(p.delivery_notes),
    p.pickup_lat, p.pickup_lng, p.dropoff_lat, p.dropoff_lng,
    public.driver_details_expire_at(j.id)
  from public.jobs j
  join public.job_private p on p.job_id = j.id
  join public.profiles viewer on viewer.id = auth.uid()
  where j.id = target_job
    and public.is_assigned_driver(j.id)
    and viewer.is_test = j.is_test
    and not viewer.blocked
    and viewer.deleted_at is null
    and coalesce(public.driver_details_expire_at(j.id) > now(), true);
$$;
revoke all on function public.driver_job_details(uuid) from public, anon, authenticated;
grant execute on function public.driver_job_details(uuid) to authenticated;

-- Event payloads can hold payment ids, fees, and internal reasons. Drivers
-- keep direct access only to plain status history; the timeline below covers
-- the rest without payloads.
alter policy events_select_parties on public.job_events
  using (
    public.is_admin()
    or (type in ('status', 'driver_acknowledged')
        and coalesce(data, '{}'::jsonb) - array['from', 'to', 'source'] = '{}'::jsonb
        and public.is_assigned_driver(job_id))
    or exists (select 1 from public.jobs where jobs.id = job_events.job_id and jobs.customer_id = auth.uid())
  );

create function public.driver_job_timeline(target_job uuid)
returns table (type text, created_at timestamptz, to_status text)
language sql stable security definer set search_path = public as $$
  select e.type, e.created_at,
    case when e.data->>'to' = any (enum_range(null::public.job_status)::text[]) then e.data->>'to' end
  from public.job_events e
  where e.job_id = target_job and public.is_assigned_driver(target_job)
  order by e.created_at;
$$;
revoke all on function public.driver_job_timeline(uuid) from public, anon, authenticated;
grant execute on function public.driver_job_timeline(uuid) to authenticated;

-- A customer's written complaint stays with the customer and support.
alter policy job_reports_select_parties on public.job_reports
  using (
    public.is_admin()
    or reporter_id = auth.uid()
    or exists (select 1 from public.jobs where jobs.id = job_reports.job_id and jobs.customer_id = auth.uid())
  );

-- Reviews are read by the other party, so they get the same contact filter.
select pg_temp.patch('public.submit_job_review(uuid,integer,text)',
  'clean text := nullif(btrim(coalesce(note, '''')), '''');',
  'clean text := left(public.hide_contact_details(nullif(btrim(coalesce(note, '''')), '''')), 1000);');

-- The inbox label is shown to drivers, including after the job ends.
select pg_temp.patch('public.my_inbox()',
  'else '' · '' || left(btrim(jobs.description), 40)',
  'else coalesce('' · '' || left(case when threads.driver_id = uid then public.redact_listing_text(jobs.description) else btrim(jobs.description) end, 40), '''')');

-- Direct API writes may edit a name, but not the phone, account age, or
-- restriction fields. Runs as the caller so server functions are unaffected.
create function public.guard_profile_direct_update()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') and not public.is_admin()
    and (new.id, new.phone, new.blocked, new.created_at, new.deleted_at, new.reclaim_hold_at,
         new.phone_owner_confirmed_at, new.test_retired_at)
      is distinct from
        (old.id, old.phone, old.blocked, old.created_at, old.deleted_at, old.reclaim_hold_at,
         old.phone_owner_confirmed_at, old.test_retired_at) then
    raise exception 'these account details cannot be changed here' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_profile_direct_update() from public, anon, authenticated;
create trigger a_profiles_guard_direct_update before update on public.profiles
  for each row execute function public.guard_profile_direct_update();

-- One-off maintenance helper. No app code calls it.
revoke all on function public.backfill_profile_names() from public, anon, authenticated;

drop function pg_temp.patch(regprocedure, text, text);
