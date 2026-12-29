-- Driver recruitment by market and the admin controls for markets, clearance,
-- driver membership, and market credentials.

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

-- ---------------------------------------------------------------- recruitment

select pg_temp.patch('public.submit_quick_application(jsonb)',
  'applicant_email text;',
  'applicant_email text;
  home_market uuid;');
select pg_temp.patch('public.submit_quick_application(jsonb)',
  'if zip_value is null or not exists (select 1 from public.ga_zip_centroids where zip = zip_value) then
    raise exception ''Enter a Georgia home ZIP code.'';
  end if;
  if nullif(payload->>''zone_id'', '''') is not null then',
  'home_market := public.market_id_for_zip(zip_value);
  if zip_value is null or home_market is null then
    raise exception ''%'', public.unsupported_area_message(''Enter a Georgia home ZIP code.'', ''Enter a home ZIP code in an area where Pickuply is recruiting.'');
  end if;
  if not (select recruitment_open from public.markets where id = home_market) then
    raise exception ''%'', public.unsupported_area_message(''Enter a Georgia home ZIP code.'', ''Pickuply is not recruiting drivers in that area yet.'');
  end if;
  if home_market <> public.legacy_market_id() then
    -- Zones are Atlanta labels. Other markets do not use them.
    zone := null;
  elsif nullif(payload->>''zone_id'', '''') is not null then');
select pg_temp.patch('public.submit_quick_application(jsonb)',
  'if zone is null or not exists (select 1 from public.zones where id = zone and active) then',
  'if home_market = public.legacy_market_id()
    and (zone is null or not exists (select 1 from public.zones where id = zone and active)) then');
select pg_temp.patch('public.submit_quick_application(jsonb)',
  'public.georgia_today()', 'public.market_today(home_market)');

create function public.driver_home_market(driver uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(
    (select market_id from public.driver_markets where driver_id = driver and is_home limit 1),
    public.legacy_market_id()
  );
$$;

select pg_temp.patch(fn, 'public.georgia_today()', 'public.market_today(public.driver_home_market(uid))')
from unnest(array['public.save_driver_license(text, date)', 'public.save_driver_insurance(text, date)']::regprocedure[]) fn;

-- Approving the account of a driver whose home is a new market also approves
-- that one market, and only with current market credentials.
select pg_temp.patch('public.review_driver(uuid, text, text, boolean)',
  'if decision in (''approve_new'', ''approve_active'') then
    if driver_row.license_url is null then',
  'if decision in (''approve_new'', ''approve_active'')
    and public.driver_home_market(target_driver) <> public.legacy_market_id() then
    perform set_config(''pickuply.driver_review'', ''yes'', true);
    perform public.review_driver_market(target_driver, public.driver_home_market(target_driver), ''approved'', note);
  end if;

  if decision in (''approve_new'', ''approve_active'') then
    if driver_row.license_url is null then');

-- ---------------------------------------------------------------- admin guard

create function public.assert_market_admin(message text)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not coalesce(public.is_admin(), false) then
    raise exception '%', message;
  end if;
  if public.actor_is_test() then
    raise exception 'test accounts cannot change Pickuply settings';
  end if;
end;
$$;

-- ---------------------------------------------------------------- activation

create function public.set_market_activation(
  target_market uuid, recruitment boolean, requests boolean, paid_bookings boolean
)
returns void language plpgsql security definer set search_path = public as $$
declare
  before_row public.markets%rowtype;
begin
  perform public.assert_market_admin('only an admin can change market activation');
  if recruitment is null or requests is null or paid_bookings is null then
    raise exception 'choose on or off for each setting';
  end if;
  select * into before_row from public.markets where id = target_market for update;
  if not found then
    raise exception 'market not found';
  end if;
  if before_row.activation_locked and (recruitment or requests or paid_bookings) then
    raise exception 'this market is locked until the owner approves opening it';
  end if;
  update public.markets
  set recruitment_open = recruitment, requests_open = requests, paid_bookings_open = paid_bookings
  where id = target_market;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'set_market_activation', 'market', target_market, jsonb_build_object(
    'before', jsonb_build_object('recruitment_open', before_row.recruitment_open, 'requests_open', before_row.requests_open, 'paid_bookings_open', before_row.paid_bookings_open),
    'after', jsonb_build_object('recruitment_open', recruitment, 'requests_open', requests, 'paid_bookings_open', paid_bookings)
  ));
end;
$$;

-- ---------------------------------------------------------------- clearance

create function public.record_market_clearance(
  target_market uuid,
  legal text,
  insurance text,
  legal_ref text,
  insurance_ref text,
  expires timestamptz,
  review_notes text
)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  clearance uuid;
  approved boolean := legal = 'approved' and insurance = 'approved';
begin
  perform public.assert_market_admin('only an admin can record market clearance');
  perform 1 from public.markets where id = target_market for update;
  if not found then
    raise exception 'market not found';
  end if;
  if coalesce(legal, '') not in ('pending', 'approved', 'rejected')
    or coalesce(insurance, '') not in ('pending', 'approved', 'rejected') then
    raise exception 'choose a review status';
  end if;
  if legal = 'approved' and length(btrim(coalesce(legal_ref, ''))) < 3 then
    raise exception 'add the legal review document reference';
  end if;
  if insurance = 'approved' and length(btrim(coalesce(insurance_ref, ''))) < 3 then
    raise exception 'add the insurance document reference';
  end if;
  if length(btrim(coalesce(review_notes, ''))) < 10 then
    raise exception 'describe who reviewed this and what was confirmed';
  end if;
  if expires is not null and expires <= now() then
    raise exception 'the expiration date must be in the future';
  end if;

  insert into public.market_compliance_clearances (
    market_id, legal_status, insurance_status, legal_document_ref, insurance_document_ref,
    reviewed_by, approved_at, expires_at, notes
  ) values (
    target_market, legal, insurance, nullif(btrim(legal_ref), ''), nullif(btrim(insurance_ref), ''),
    auth.uid(), case when approved then now() end, expires, btrim(review_notes)
  ) returning id into clearance;

  if not approved then
    update public.markets set paid_bookings_open = false
    where id = target_market and paid_bookings_open and not legacy_compliance_exempt;
  end if;

  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'record_market_clearance', 'market', target_market, jsonb_build_object(
    'clearance_id', clearance, 'legal_status', legal, 'insurance_status', insurance,
    'legal_document_ref', legal_ref, 'insurance_document_ref', insurance_ref, 'expires_at', expires
  ));
  return clearance;
end;
$$;

create function public.revoke_market_clearance(target_market uuid, reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  clearance uuid;
begin
  perform public.assert_market_admin('only an admin can revoke market clearance');
  if length(btrim(coalesce(reason, ''))) < 3 then
    raise exception 'add a reason';
  end if;
  perform 1 from public.markets where id = target_market for update;
  select id into clearance from public.market_compliance_clearances
  where market_id = target_market and revoked_at is null
    and seq = (select max(seq) from public.market_compliance_clearances where market_id = target_market);
  if clearance is null then
    raise exception 'there is no clearance to revoke';
  end if;
  update public.market_compliance_clearances
  set revoked_at = now(), revoked_by = auth.uid(), revocation_reason = btrim(reason)
  where id = clearance;
  update public.markets set paid_bookings_open = false
  where id = target_market and paid_bookings_open and not legacy_compliance_exempt;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'revoke_market_clearance', 'market', target_market,
    jsonb_build_object('clearance_id', clearance, 'reason', btrim(reason)));
end;
$$;

-- Moves Georgia onto the same clearance gate. Refused until real clearance exists.
create function public.end_legacy_market_transition(target_market uuid, reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_market_admin('only an admin can end the legacy transition');
  if length(btrim(coalesce(reason, ''))) < 3 then
    raise exception 'add a reason';
  end if;
  perform 1 from public.markets where id = target_market and legacy_compliance_exempt for update;
  if not found then
    raise exception 'this market is not in a legacy transition';
  end if;
  if not public.market_has_clearance(target_market) then
    raise exception 'record legal and insurance clearance before ending the legacy transition';
  end if;
  update public.markets
  set legacy_compliance_exempt = false, legacy_transition_ended_at = now()
  where id = target_market;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'end_legacy_market_transition', 'market', target_market,
    jsonb_build_object('reason', btrim(reason)));
end;
$$;

-- ---------------------------------------------------------------- driver markets

create function public.request_driver_market(target_market uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'sign in required';
  end if;
  if public.account_is_suspended(uid) or not exists (
    select 1 from public.drivers d join public.profiles p on p.id = d.profile_id
    where d.profile_id = uid and d.status in ('active', 'approved_new')
      and d.driving_stopped_at is null and not p.blocked
  ) then
    raise exception 'only an approved driver can ask to join another area';
  end if;
  if not exists (select 1 from public.markets where id = target_market and recruitment_open) then
    raise exception 'Pickuply is not recruiting drivers in that area yet.';
  end if;
  if exists (select 1 from public.driver_markets where driver_id = uid and market_id = target_market) then
    raise exception 'you already have a request or membership for that area';
  end if;
  insert into public.driver_markets (driver_id, market_id, status) values (uid, target_market, 'pending');
  insert into public.driver_market_history (driver_id, market_id, decision, actor_id)
  values (uid, target_market, 'requested', uid);
end;
$$;

create function public.review_driver_market(target_driver uuid, target_market uuid, decision text, note text)
returns void language plpgsql security definer set search_path = public as $$
declare
  market_row public.markets%rowtype;
  driver_row public.drivers%rowtype;
  clean_note text := nullif(btrim(coalesce(note, '')), '');
  next_status text := decision;
  in_account_review boolean := coalesce(current_setting('pickuply.driver_review', true), '') = 'yes';
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'only an admin can review a driver for a market';
  end if;
  if not public.test_lane_matches(public.profile_is_test(target_driver)) then
    raise exception 'test accounts cannot change real account data';
  end if;
  if coalesce(decision, '') not in ('approved', 'paused', 'removed') then
    raise exception 'choose a market review decision';
  end if;
  if decision <> 'approved' and length(coalesce(clean_note, '')) < 3 then
    raise exception 'add a short note';
  end if;
  select * into market_row from public.markets where id = target_market;
  select * into driver_row from public.drivers where profile_id = target_driver for update;
  if market_row.id is null or driver_row.profile_id is null then
    raise exception 'driver or market not found';
  end if;

  if decision = 'approved' then
    if not in_account_review and (
      driver_row.status not in ('active', 'approved_new')
      or driver_row.driving_stopped_at is not null
      or public.account_is_suspended(target_driver)
    ) then
      raise exception 'approve the driver account first';
    end if;
    if not public.driver_market_credentials_ok(target_driver, target_market) then
      raise exception 'review and approve every required credential for this market first';
    end if;
    if market_row.legacy_operating then
      next_status := 'follows_account';
    end if;
  end if;

  insert into public.driver_markets (driver_id, market_id, status, approved_at, approved_by, review_note)
  values (target_driver, target_market, next_status,
    case when decision = 'approved' then now() end,
    case when decision = 'approved' then auth.uid() end,
    clean_note)
  on conflict (driver_id, market_id) do update
  set status = excluded.status,
      approved_at = coalesce(excluded.approved_at, driver_markets.approved_at),
      approved_by = coalesce(excluded.approved_by, driver_markets.approved_by),
      review_note = excluded.review_note;

  insert into public.driver_market_history (driver_id, market_id, decision, actor_id, note)
  values (target_driver, target_market, decision, auth.uid(), clean_note);
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'review_driver_market', 'driver', target_driver,
    jsonb_build_object('market_id', target_market, 'decision', decision, 'note', clean_note));
end;
$$;

create function public.review_driver_market_credential(
  target_driver uuid,
  target_market uuid,
  credential text,
  decision text,
  expires date,
  review_notes text,
  other_document_ref text default null,
  state_issued text default null,
  commercial_delivery boolean default false,
  market_area boolean default false
)
returns void language plpgsql security definer set search_path = public as $$
declare
  req public.market_document_requirements%rowtype;
  driver_row public.drivers%rowtype;
  doc text;
  doc_expires date;
  clean_note text := nullif(btrim(coalesce(review_notes, '')), '');
  issued text := nullif(upper(btrim(coalesce(state_issued, ''))), '');
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'only an admin can review market credentials';
  end if;
  if not public.test_lane_matches(public.profile_is_test(target_driver)) then
    raise exception 'test accounts cannot change real account data';
  end if;
  if coalesce(decision, '') not in ('pending', 'approved', 'rejected') then
    raise exception 'choose a credential review';
  end if;
  select * into req from public.market_document_requirements
  where market_id = target_market and requirement = credential;
  select * into driver_row from public.drivers where profile_id = target_driver for update;
  if req.requirement is null or driver_row.profile_id is null then
    raise exception 'driver or credential not found';
  end if;
  if issued is not null and issued !~ '^[A-Z]{2}$' then
    raise exception 'enter the two-letter issuing state';
  end if;

  if credential in ('license', 'insurance', 'vehicle') then
    doc := public.driver_document_ref(target_driver, credential);
  else
    doc := nullif(btrim(coalesce(other_document_ref, '')), '');
  end if;
  doc_expires := case credential
    when 'license' then driver_row.license_expires
    when 'insurance' then driver_row.insurance_expires
  end;

  if decision = 'approved' then
    if doc is null then
      raise exception 'there is no document on file for this credential';
    end if;
    if req.needs_expiration and expires is null then
      raise exception 'enter the expiration date';
    end if;
    if expires is not null and expires < public.market_today(target_market) then
      raise exception 'this credential has expired';
    end if;
    if doc_expires is not null and (expires is null or expires > doc_expires) then
      raise exception 'the expiration cannot be later than the document on file';
    end if;
    if credential = 'license' and issued is null then
      raise exception 'enter the two-letter issuing state';
    end if;
    if credential = 'insurance' and not (coalesce(commercial_delivery, false) and coalesce(market_area, false)) then
      raise exception 'confirm the insurance covers commercial delivery in this area';
    end if;
    if length(coalesce(clean_note, '')) < 3 then
      raise exception 'add a note about what you verified';
    end if;
  end if;

  insert into public.driver_market_credentials (
    driver_id, market_id, requirement, status, document_ref, issuing_state,
    covers_commercial_delivery, covers_market_area, expires_on, reviewed_by, reviewed_at, notes
  ) values (
    target_driver, target_market, credential, decision, doc, issued,
    coalesce(commercial_delivery, false), coalesce(market_area, false), expires, auth.uid(), now(), clean_note
  )
  on conflict (driver_id, market_id, requirement) do update
  set status = excluded.status, document_ref = excluded.document_ref, issuing_state = excluded.issuing_state,
      covers_commercial_delivery = excluded.covers_commercial_delivery,
      covers_market_area = excluded.covers_market_area, expires_on = excluded.expires_on,
      reviewed_by = excluded.reviewed_by, reviewed_at = excluded.reviewed_at, notes = excluded.notes;

  insert into public.driver_market_history (driver_id, market_id, requirement, decision, expires_on, actor_id, note)
  values (target_driver, target_market, credential, decision, expires, auth.uid(), clean_note);
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'review_driver_market_credential', 'driver', target_driver, jsonb_build_object(
    'market_id', target_market, 'requirement', credential, 'decision', decision, 'expires_on', expires
  ));
end;
$$;

-- ---------------------------------------------------------------- configuration and reporting

create function public.add_market_zip(target_market uuid, zip_value text, city_name text, latitude double precision, longitude double precision)
returns void language plpgsql security definer set search_path = public as $$
declare
  market_row public.markets%rowtype;
begin
  perform public.assert_market_admin('only an admin can change market ZIP codes');
  select * into market_row from public.markets where id = target_market for update;
  if not found then
    raise exception 'market not found';
  end if;
  if market_row.legacy_operating then
    raise exception 'Georgia ZIP codes are fixed';
  end if;
  if coalesce(zip_value, '') !~ '^[0-9]{5}$' or length(btrim(coalesce(city_name, ''))) < 2
    or latitude is null or longitude is null or latitude not between -90 and 90 or longitude not between -180 and 180 then
    raise exception 'enter a ZIP code, city, latitude, and longitude';
  end if;
  if exists (select 1 from public.market_zips where zip = zip_value) then
    raise exception 'that ZIP code already belongs to a market';
  end if;
  insert into public.market_zips (zip, market_id, city, lat, lng)
  values (zip_value, target_market, btrim(city_name), latitude, longitude);
  update public.markets set
    places_south = least(places_south, latitude - 0.05), places_north = greatest(places_north, latitude + 0.05),
    places_west = least(places_west, longitude - 0.05), places_east = greatest(places_east, longitude + 0.05)
  where id = target_market;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'add_market_zip', 'market', target_market, jsonb_build_object('zip', zip_value, 'city', btrim(city_name)));
end;
$$;

create function public.admin_market_summary()
returns table (
  market_id uuid, zip_count integer, approved_drivers integer, pending_drivers integer,
  open_jobs integer, active_jobs integer, completed_jobs integer, captured_cents bigint,
  clearance_ok boolean, accepts_paid_bookings boolean
)
language plpgsql stable security definer set search_path = public as $$
declare
  lane boolean := public.actor_is_test();
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'admin required';
  end if;
  return query
  select m.id,
    (select count(*)::integer from public.market_zips z where z.market_id = m.id),
    (select count(*)::integer from public.driver_markets dm
      join public.drivers d on d.profile_id = dm.driver_id
      join public.profiles p on p.id = d.profile_id
      where dm.market_id = m.id and dm.status in ('approved', 'follows_account')
        and d.status in ('active', 'approved_new') and p.is_test = lane),
    (select count(*)::integer from public.driver_markets dm
      join public.drivers d on d.profile_id = dm.driver_id
      join public.profiles p on p.id = d.profile_id
      where dm.market_id = m.id and p.is_test = lane and d.status <> 'removed'
        and (dm.status = 'pending' or (dm.status = 'follows_account' and d.status in ('applied', 'pending_review')))),
    (select count(*)::integer from public.jobs j where j.market_id = m.id and j.is_test = lane and j.status = 'open'),
    (select count(*)::integer from public.jobs j where j.market_id = m.id and j.is_test = lane
      and j.status in ('assigned', 'en_route', 'arrived', 'item_check', 'in_transit', 'delivered')),
    (select count(*)::integer from public.jobs j where j.market_id = m.id and j.is_test = lane and j.status = 'completed'),
    (select coalesce(sum(j.captured_cents), 0)::bigint from public.jobs j where j.market_id = m.id and j.is_test = lane),
    public.market_has_clearance(m.id),
    public.market_accepts_paid_bookings(m.id)
  from public.markets m;
end;
$$;

-- Lets checkout ask whether this customer's job may start a new payment.
create function public.job_accepts_new_payment(target_job uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select public.market_accepts_paid_bookings(j.market_id)
    from public.jobs j where j.id = target_job and j.customer_id = auth.uid()
  ), false);
$$;

-- Whether each membership's credentials are current. For the driver or an admin.
create function public.driver_market_readiness(target_driver uuid)
returns table (market_id uuid, credentials_ok boolean)
language sql stable security definer set search_path = public as $$
  select dm.market_id, public.driver_market_credentials_ok(dm.driver_id, dm.market_id)
  from public.driver_markets dm
  where dm.driver_id = target_driver
    and (dm.driver_id = auth.uid()
      or (public.is_admin() and public.test_lane_matches(public.profile_is_test(dm.driver_id))));
$$;

-- Adds or changes an extra permit for one market. License, insurance, and vehicle stay required.
create function public.set_market_requirement(target_market uuid, credential text, title text, is_required boolean, has_expiration boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_market_admin('only an admin can change market requirements');
  if not exists (select 1 from public.markets where id = target_market and not legacy_operating) then
    raise exception 'Georgia keeps its existing document rules';
  end if;
  if coalesce(credential, '') !~ '^[a-z][a-z0-9_]{1,39}$' or credential in ('license', 'insurance', 'vehicle')
    or length(btrim(coalesce(title, ''))) < 3 or is_required is null or has_expiration is null then
    raise exception 'enter a name for the permit or credential';
  end if;
  insert into public.market_document_requirements (market_id, requirement, label, required, needs_expiration)
  values (target_market, credential, btrim(title), is_required, has_expiration)
  on conflict (market_id, requirement) do update
  set label = excluded.label, required = excluded.required, needs_expiration = excluded.needs_expiration;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'set_market_requirement', 'market', target_market, jsonb_build_object(
    'requirement', credential, 'label', btrim(title), 'required', is_required, 'needs_expiration', has_expiration));
end;
$$;

-- ---------------------------------------------------------------- recruitment attribution

-- utm_campaign=dfw_1202... belongs to Dallas. The stored UTM and Meta values are not changed.
create function public.campaign_market(campaign text)
returns uuid language sql stable security definer set search_path = public as $$
  select id from public.markets
  where campaign_tag = lower(substring(campaign from '^([A-Za-z0-9]+)(?:[_ .-]|$)'));
$$;

-- The first tagged campaign in a visit decides its campaign market.
create function public.stamp_campaign_market()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.campaign_market_id := coalesce(
    new.campaign_market_id,
    public.campaign_market(new.first_utm_campaign),
    public.campaign_market(new.utm_campaign)
  );
  return new;
end;
$$;

create trigger lead_visits_campaign_market before insert or update on public.lead_visits
  for each row execute function public.stamp_campaign_market();

select pg_temp.patch('public.attach_job_attribution(uuid, uuid)',
  'first_seen_at, last_seen_at
  ) values (',
  'first_seen_at, last_seen_at, campaign_market_id
  ) values (');
select pg_temp.patch('public.attach_job_attribution(uuid, uuid)',
  'visit.started_at, visit.last_seen_at
  );',
  'visit.started_at, visit.last_seen_at, visit.campaign_market_id
  );');

create table public.driver_attribution (
  driver_id uuid primary key references public.drivers (profile_id) on delete cascade,
  campaign_market_id uuid references public.markets (id),
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  meta_campaign_id text,
  meta_adset_id text,
  meta_ad_id text,
  referrer_host text,
  landing_path text,
  created_at timestamptz not null default now()
);
comment on table public.driver_attribution is
  'Campaign that led to a driver application, copied from a consented visit. The driver''s own market is in driver_markets.';

alter table public.driver_attribution enable row level security;
revoke all on table public.driver_attribution from public, anon, authenticated, service_role;
grant select on table public.driver_attribution to authenticated, service_role;
create policy driver_attribution_admin_read on public.driver_attribution
  for select to authenticated
  using (public.is_admin() and public.test_lane_matches(public.profile_is_test(driver_id)));

-- Copies the visit's campaign onto the caller's new application. The first copy stays.
create function public.attach_driver_attribution(browser_session uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  visit public.lead_visits;
begin
  if uid is null or browser_session is null then
    raise exception 'lead event rejected';
  end if;
  if not exists (
    select 1 from public.drivers
    where profile_id = uid and status = 'pending_review' and contact_consent_at > now() - interval '1 day'
  ) then
    return;
  end if;
  select * into visit from public.lead_visits where session_id = browser_session;
  if not found or visit.consent is distinct from 'granted' then
    return;
  end if;
  -- Keep the campaign fields that match the tagged market.
  if visit.campaign_market_id is not null
    and public.campaign_market(visit.first_utm_campaign) is distinct from visit.campaign_market_id
    and public.campaign_market(visit.utm_campaign) = visit.campaign_market_id then
    visit.first_utm_source := visit.utm_source;
    visit.first_utm_medium := visit.utm_medium;
    visit.first_utm_campaign := visit.utm_campaign;
    visit.first_utm_content := visit.utm_content;
    visit.first_meta_campaign_id := visit.meta_campaign_id;
    visit.first_meta_adset_id := visit.meta_adset_id;
    visit.first_meta_ad_id := visit.meta_ad_id;
  end if;
  insert into public.driver_attribution (
    driver_id, campaign_market_id, utm_source, utm_medium, utm_campaign, utm_content,
    meta_campaign_id, meta_adset_id, meta_ad_id, referrer_host, landing_path
  ) values (
    uid, visit.campaign_market_id, visit.first_utm_source, visit.first_utm_medium,
    visit.first_utm_campaign, visit.first_utm_content,
    visit.first_meta_campaign_id, visit.first_meta_adset_id, visit.first_meta_ad_id,
    visit.first_referrer_host, visit.first_landing_path
  ) on conflict (driver_id) do nothing;
end;
$$;

-- Totals per market. Traffic counts tagged campaigns. Applications and approvals
-- count by the market the driver applied in, with or without a campaign.
create function public.admin_recruitment_summary(since timestamptz default now() - interval '30 days')
returns table (
  market_id uuid, campaign_loads integer, campaign_visits integer,
  applications integer, campaign_applications integer, approved integer, campaign_approved integer
)
language plpgsql stable security definer set search_path = public as $$
declare
  lane boolean := public.actor_is_test();
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'admin required';
  end if;
  return query
  with applied as (
    select dm.market_id as home,
      a.campaign_market_id is not null as from_campaign,
      (d.status in ('active', 'approved_new') and dm.status in ('approved', 'follows_account')) as is_approved
    from public.drivers d
    join public.profiles p on p.id = d.profile_id
    join public.driver_markets dm on dm.driver_id = d.profile_id and dm.is_home
    left join public.driver_attribution a on a.driver_id = d.profile_id
    where p.is_test = lane and d.created_at >= since
  )
  select m.id,
    (select coalesce(sum(l.load_count), 0)::integer from public.landing_load_counts l
      where not lane and l.counted_on >= (since at time zone 'America/New_York')::date
        and public.campaign_market(l.campaign_label) = m.id),
    (select count(*)::integer from public.lead_visits v
      where not lane and v.campaign_market_id = m.id and v.started_at >= since),
    (select count(*)::integer from applied where home = m.id),
    (select count(*)::integer from applied where home = m.id and from_campaign),
    (select count(*)::integer from applied where home = m.id and is_approved),
    (select count(*)::integer from applied where home = m.id and is_approved and from_campaign)
  from public.markets m;
end;
$$;

revoke all on function
  public.campaign_market(text), public.stamp_campaign_market(),
  public.attach_driver_attribution(uuid), public.admin_recruitment_summary(timestamptz),
  public.driver_market_readiness(uuid), public.set_market_requirement(uuid, text, text, boolean, boolean),
  public.driver_home_market(uuid), public.assert_market_admin(text),
  public.set_market_activation(uuid, boolean, boolean, boolean),
  public.record_market_clearance(uuid, text, text, text, text, timestamptz, text),
  public.revoke_market_clearance(uuid, text), public.end_legacy_market_transition(uuid, text),
  public.request_driver_market(uuid), public.review_driver_market(uuid, uuid, text, text),
  public.review_driver_market_credential(uuid, uuid, text, text, date, text, text, text, boolean, boolean),
  public.add_market_zip(uuid, text, text, double precision, double precision),
  public.admin_market_summary(), public.job_accepts_new_payment(uuid)
from public, anon, authenticated, service_role;

grant execute on function
  public.attach_driver_attribution(uuid), public.admin_recruitment_summary(timestamptz),
  public.driver_market_readiness(uuid), public.set_market_requirement(uuid, text, text, boolean, boolean),
  public.set_market_activation(uuid, boolean, boolean, boolean),
  public.record_market_clearance(uuid, text, text, text, text, timestamptz, text),
  public.revoke_market_clearance(uuid, text), public.end_legacy_market_transition(uuid, text),
  public.request_driver_market(uuid), public.review_driver_market(uuid, uuid, text, text),
  public.review_driver_market_credential(uuid, uuid, text, text, date, text, text, text, boolean, boolean),
  public.add_market_zip(uuid, text, text, double precision, double precision),
  public.admin_market_summary(), public.job_accepts_new_payment(uuid)
to authenticated;

drop function pg_temp.patch(regprocedure, text, text);
