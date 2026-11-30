-- An offer card can show the driver's profile picture before the customer chooses.
-- The picture is the same profile file used after booking. No other driver document is exposed.

drop function public.offer_summaries(uuid);

create function public.offer_summaries(target_job uuid)
returns table (
  offer_id uuid,
  driver_first_name text,
  vehicle_label text,
  jobs_completed integer,
  reason text,
  outside_range boolean,
  customer_total_cents integer,
  driver_earnings_cents integer,
  platform_fee_cents integer,
  service_fee_cents integer,
  status public.offer_status,
  expires_at timestamptz,
  viewed boolean,
  rating_avg numeric,
  review_count integer,
  proposed_pickup_start timestamptz,
  proposed_pickup_end timestamptz,
  pickup_window_id uuid,
  needs_reconfirmation boolean,
  driver_photo_path text
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return;
  end if;
  if not exists (
    select 1 from public.jobs
    where id = target_job and (customer_id = auth.uid() or public.is_admin())
  ) then
    return;
  end if;

  return query
  select
    offers.id,
    split_part(coalesce(profiles.full_name, 'Driver'), ' ', 1),
    trim(both ' ' from coalesce(vehicles.type::text, '') || ' ' || coalesce(vehicles.make, '')),
    (
      select count(*)::integer
      from public.jobs finished
      where finished.assigned_driver_id = offers.driver_id
        and finished.status = 'completed'
    ),
    offers.reason,
    offers.outside_range,
    offers.customer_total_cents,
    offers.driver_amount_cents,
    offers.platform_fee_cents,
    offers.service_fee_cents,
    offers.status,
    offers.expires_at,
    exists (
      select 1 from public.offer_views
      where offer_views.offer_id = offers.id
    ),
    (
      select round(avg(reviews.stars)::numeric, 1)
      from public.job_reviews reviews
      where reviews.reviewee_id = offers.driver_id
        and reviews.reviewer_role = 'customer'
        and reviews.hidden_at is null
        and public.review_is_published(reviews.job_id, reviews.created_at)
    ),
    (
      select count(*)::integer
      from public.job_reviews reviews
      where reviews.reviewee_id = offers.driver_id
        and reviews.reviewer_role = 'customer'
        and reviews.hidden_at is null
        and public.review_is_published(reviews.job_id, reviews.created_at)
    ),
    offers.proposed_pickup_start,
    offers.proposed_pickup_end,
    offers.pickup_window_id,
    offers.needs_reconfirmation,
    case
      when profiles.photo_url ~ '^[0-9a-f-]{36}/profile\.(jpg|jpeg|png|webp)$'
        and split_part(profiles.photo_url, '/', 1) = offers.driver_id::text
      then profiles.photo_url
      else null
    end
  from public.job_offers offers
  join public.profiles on profiles.id = offers.driver_id
  join public.drivers on drivers.profile_id = offers.driver_id
  left join lateral (
    select type, make
    from public.vehicles
    where driver_id = offers.driver_id
    order by approved desc, created_at desc
    limit 1
  ) vehicles on true
  where offers.job_id = target_job
    and offers.status = 'active';
end;
$$;

revoke all on function public.offer_summaries(uuid) from public, anon, service_role;
grant execute on function public.offer_summaries(uuid) to authenticated;

drop policy if exists driver_docs_customer_profile_read on storage.objects;

create policy driver_docs_customer_profile_read on storage.objects
for select to authenticated
using (
  bucket_id = 'driver-docs'
  and name ~ '/profile\.(jpg|jpeg|png|webp)$'
  and (
    exists (
      select 1
      from public.jobs
      where jobs.customer_id = auth.uid()
        and jobs.assigned_driver_id::text = split_part(storage.objects.name, '/', 1)
    )
    or exists (
      select 1
      from public.job_offers offers
      join public.jobs on jobs.id = offers.job_id
      where jobs.customer_id = auth.uid()
        and offers.status = 'active'
        and offers.driver_id::text = split_part(storage.objects.name, '/', 1)
    )
  )
);

create or replace function public.offer_card_has_photo()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select position(
    'driver_photo_path' in pg_get_function_result('public.offer_summaries(uuid)'::regprocedure)
  ) > 0;
$$;

revoke all on function public.offer_card_has_photo() from public, anon, authenticated;
grant execute on function public.offer_card_has_photo() to service_role;
