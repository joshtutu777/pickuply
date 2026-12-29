-- Additive multi-market foundation.
-- Georgia keeps every current ZIP code, Eastern Time, and open operating flags.
-- Dallas-Fort Worth is seeded with recruitment, requests, and paid bookings closed.
-- ga_zip_centroids stays Georgia-only so the current production app keeps working.

create table public.markets (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  state_code text not null,
  timezone text not null,
  timezone_label text not null,
  recruitment_open boolean not null default false,
  requests_open boolean not null default false,
  paid_bookings_open boolean not null default false,
  -- True only for the market that operated before multi-market support.
  legacy_operating boolean not null default false,
  -- Continuity for Georgia. This is not a legal or insurance approval.
  legacy_compliance_exempt boolean not null default false,
  legacy_transition_ended_at timestamptz,
  -- While locked, no switch can be turned on. Only the database owner can unlock.
  activation_locked boolean not null default true,
  -- A utm_campaign that starts with this tag and a separator belongs to this market.
  campaign_tag text unique,
  places_south double precision not null,
  places_west double precision not null,
  places_north double precision not null,
  places_east double precision not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint markets_slug check (slug ~ '^[a-z0-9-]+$'),
  constraint markets_state check (state_code ~ '^[A-Z]{2}$'),
  constraint markets_timezone check (timezone ~ '^[A-Za-z_]+/[A-Za-z0-9_+\-]+$'),
  constraint markets_legacy_only_georgia check (not legacy_operating or slug = 'georgia'),
  constraint markets_exempt_only_legacy check (not legacy_compliance_exempt or legacy_operating),
  constraint markets_activation_lock check (
    not activation_locked or not (recruitment_open or requests_open or paid_bookings_open)
  ),
  constraint markets_campaign_tag check (campaign_tag ~ '^[a-z0-9]{2,12}$'),
  constraint markets_places_box check (places_south < places_north and places_west < places_east)
);

comment on table public.markets is
  'Operating markets. Each activation flag is independent. New markets start closed.';

create table public.market_zips (
  zip text primary key,
  market_id uuid not null references public.markets (id),
  city text not null,
  lat double precision not null,
  lng double precision not null,
  constraint market_zips_zip check (zip ~ '^[0-9]{5}$')
);
create index market_zips_market_idx on public.market_zips (market_id);

comment on table public.market_zips is 'Service ZIP centroids. A ZIP belongs to one market.';

create table public.market_settings (
  market_id uuid primary key references public.markets (id),
  updated_at timestamptz not null default now()
);

comment on table public.market_settings is
  'Reserved for per-market overrides. Every market uses platform_settings today.';

create table public.driver_markets (
  driver_id uuid not null references public.drivers (profile_id) on delete cascade,
  market_id uuid not null references public.markets (id),
  status text not null,
  is_home boolean not null default false,
  approved_at timestamptz,
  approved_by uuid references public.profiles (id) on delete set null,
  review_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (driver_id, market_id),
  constraint driver_markets_status check (status in ('follows_account', 'pending', 'approved', 'paused', 'removed'))
);
create index driver_markets_market_idx on public.driver_markets (market_id, status);

comment on table public.driver_markets is
  'Market membership for one driver account. Membership never overrides account status. follows_account is Georgia only and leaves the existing account rules in charge.';

create table public.market_compliance_clearances (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity unique,
  market_id uuid not null references public.markets (id),
  legal_status text not null default 'pending',
  insurance_status text not null default 'pending',
  legal_document_ref text,
  insurance_document_ref text,
  reviewed_by uuid references public.profiles (id) on delete set null,
  approved_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references public.profiles (id) on delete set null,
  revocation_reason text,
  notes text,
  created_at timestamptz not null default now(),
  constraint market_compliance_legal check (legal_status in ('pending', 'approved', 'rejected')),
  constraint market_compliance_insurance check (insurance_status in ('pending', 'approved', 'rejected')),
  constraint market_compliance_legal_doc check (
    legal_status <> 'approved' or length(btrim(coalesce(legal_document_ref, ''))) >= 3
  ),
  constraint market_compliance_insurance_doc check (
    insurance_status <> 'approved' or length(btrim(coalesce(insurance_document_ref, ''))) >= 3
  ),
  constraint market_compliance_approval check (
    (legal_status = 'approved' and insurance_status = 'approved') = (approved_at is not null)
  )
);
create index market_compliance_market_idx on public.market_compliance_clearances (market_id, seq desc);

comment on table public.market_compliance_clearances is
  'Recorded legal and insurance clearance. Only the newest record for a market counts.';

create table public.market_document_requirements (
  market_id uuid not null references public.markets (id),
  requirement text not null,
  label text not null,
  required boolean not null default true,
  needs_expiration boolean not null default false,
  primary key (market_id, requirement),
  constraint market_document_requirement check (requirement ~ '^[a-z][a-z0-9_]{1,39}$')
);

create table public.driver_market_credentials (
  driver_id uuid not null references public.drivers (profile_id) on delete cascade,
  market_id uuid not null,
  requirement text not null,
  status text not null default 'pending',
  document_ref text,
  issuing_state text,
  covers_commercial_delivery boolean not null default false,
  covers_market_area boolean not null default false,
  expires_on date,
  reviewed_by uuid references public.profiles (id) on delete set null,
  reviewed_at timestamptz,
  notes text,
  primary key (driver_id, market_id, requirement),
  foreign key (market_id, requirement) references public.market_document_requirements (market_id, requirement),
  constraint driver_market_credentials_status check (status in ('pending', 'approved', 'rejected')),
  constraint driver_market_credentials_state check (issuing_state is null or issuing_state ~ '^[A-Z]{2}$'),
  constraint driver_market_credentials_insurance check (
    requirement <> 'insurance' or status <> 'approved' or (covers_commercial_delivery and covers_market_area)
  )
);

comment on table public.driver_market_credentials is
  'Market-specific review of a driver credential. document_ref points at the existing upload.';

create table public.driver_market_history (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  driver_id uuid not null references public.drivers (profile_id) on delete cascade,
  market_id uuid not null references public.markets (id),
  requirement text,
  decision text not null,
  expires_on date,
  actor_id uuid references public.profiles (id) on delete set null,
  note text,
  created_at timestamptz not null default now()
);
create index driver_market_history_idx on public.driver_market_history (driver_id, seq desc);

alter table public.jobs
  add column market_id uuid references public.markets (id),
  add column market_review_needed boolean not null default false;

alter table public.drivers
  add column home_market_id uuid references public.markets (id),
  add column location_review_needed boolean not null default false;

alter table public.lead_visits add column campaign_market_id uuid references public.markets (id);
alter table public.job_attribution add column campaign_market_id uuid references public.markets (id);

create index jobs_market_id_idx on public.jobs (market_id);
create index drivers_home_market_id_idx on public.drivers (home_market_id);

alter table public.markets enable row level security;
alter table public.market_zips enable row level security;
alter table public.market_settings enable row level security;
alter table public.driver_markets enable row level security;
alter table public.market_compliance_clearances enable row level security;
alter table public.market_document_requirements enable row level security;
alter table public.driver_market_credentials enable row level security;
alter table public.driver_market_history enable row level security;

revoke all on table
  public.markets, public.market_zips, public.market_settings, public.driver_markets,
  public.market_compliance_clearances, public.market_document_requirements,
  public.driver_market_credentials, public.driver_market_history
from public, anon, authenticated, service_role;

-- Writes happen only through the admin functions. The service role can read for server jobs.
grant select on table public.markets, public.market_zips to anon, authenticated, service_role;
grant select on table
  public.market_settings, public.driver_markets, public.market_compliance_clearances,
  public.market_document_requirements, public.driver_market_credentials, public.driver_market_history
to authenticated, service_role;

create policy markets_read on public.markets for select to anon, authenticated using (true);
create policy market_zips_read on public.market_zips for select to anon, authenticated using (true);
create policy market_settings_admin_read on public.market_settings
  for select to authenticated using (public.is_admin());
create policy market_compliance_admin_read on public.market_compliance_clearances
  for select to authenticated using (public.is_admin() and not public.actor_is_test());
create policy market_document_requirements_read on public.market_document_requirements
  for select to authenticated using (true);
create policy driver_markets_read on public.driver_markets
  for select to authenticated
  using (driver_id = auth.uid() or (public.is_admin() and public.test_lane_matches(public.profile_is_test(driver_id))));
create policy driver_market_credentials_read on public.driver_market_credentials
  for select to authenticated
  using (driver_id = auth.uid() or (public.is_admin() and public.test_lane_matches(public.profile_is_test(driver_id))));
create policy driver_market_history_admin_read on public.driver_market_history
  for select to authenticated
  using (public.is_admin() and public.test_lane_matches(public.profile_is_test(driver_id)));

insert into public.markets (
  slug, name, state_code, timezone, timezone_label,
  recruitment_open, requests_open, paid_bookings_open,
  legacy_operating, legacy_compliance_exempt, activation_locked, campaign_tag,
  places_south, places_west, places_north, places_east
) values
  ('georgia', 'Georgia', 'GA', 'America/New_York', 'ET', true, true, true, true, true, false, 'ga',
    30.3556, -85.6052, 35.0008, -80.8408),
  ('dallas-fort-worth', 'Dallas-Fort Worth', 'TX', 'America/Chicago', 'CT', false, false, false, false, false, true, 'dfw',
    32.50, -97.12, 33.12, -96.47);

insert into public.market_settings (market_id) select id from public.markets;

insert into public.market_document_requirements (market_id, requirement, label, required, needs_expiration)
select m.id, r.requirement, r.label, r.required, r.needs_expiration
from public.markets m
cross join (values
  ('license', 'Driver license', true, true),
  ('insurance', 'Insurance', true, true),
  ('vehicle', 'Vehicle', true, false),
  ('permit', 'Permit or other credential', false, false)
) as r(requirement, label, required, needs_expiration)
where not m.legacy_operating;

insert into public.market_zips (market_id, zip, city, lat, lng)
select m.id, c.zip, c.city, c.lat, c.lng
from public.markets m cross join public.ga_zip_centroids c
where m.slug = 'georgia';

-- Validated by scripts/validate-dallas-zips.mjs. Evidence is in docs/dallas-zip-validation.json.
insert into public.market_zips (market_id, zip, city, lat, lng)
select m.id, d.zip, d.city, d.lat, d.lng
from public.markets m
cross join (values
  ('75001', 'Addison', 32.96, -96.8385),
  ('75006', 'Carrollton', 32.9621, -96.8986),
  ('75007', 'Carrollton', 33.0053, -96.8967),
  ('75010', 'Carrollton', 33.05, -96.873),
  ('75019', 'Coppell', 32.9634, -96.9847),
  ('75038', 'Irving', 32.8748, -96.9969),
  ('75039', 'Irving', 32.8856, -96.9427),
  ('75040', 'Garland', 32.9289, -96.6198),
  ('75041', 'Garland', 32.8802, -96.6516),
  ('75042', 'Garland', 32.9117, -96.6748),
  ('75043', 'Garland', 32.8574, -96.5758),
  ('75044', 'Garland', 32.9646, -96.6497),
  ('75048', 'Sachse', 32.969, -96.5795),
  ('75050', 'Grand Prairie', 32.7731, -97.0052),
  ('75051', 'Grand Prairie', 32.7294, -96.9965),
  ('75052', 'Grand Prairie', 32.6647, -97.0295),
  ('75054', 'Grand Prairie', 32.5912, -97.0394),
  ('75060', 'Irving', 32.7965, -96.9548),
  ('75061', 'Irving', 32.8259, -96.9669),
  ('75062', 'Irving', 32.8474, -96.9579),
  ('75063', 'Irving', 32.92, -96.9842),
  ('75080', 'Richardson', 32.9761, -96.7421),
  ('75081', 'Richardson', 32.9489, -96.7097),
  ('75082', 'Richardson', 32.9916, -96.6629),
  ('75088', 'Rowlett', 32.8978, -96.5504),
  ('75089', 'Rowlett', 32.9366, -96.5516),
  ('75104', 'Cedar Hill', 32.5848, -96.9723),
  ('75115', 'Desoto', 32.5994, -96.8641),
  ('75116', 'Duncanville', 32.6607, -96.9119),
  ('75134', 'Lancaster', 32.6177, -96.7781),
  ('75137', 'Duncanville', 32.6432, -96.9165),
  ('75141', 'Hutchins', 32.6373, -96.6976),
  ('75146', 'Lancaster', 32.5663, -96.7486),
  ('75149', 'Mesquite', 32.7734, -96.6188),
  ('75150', 'Mesquite', 32.8174, -96.6304),
  ('75159', 'Seagoville', 32.6037, -96.5443),
  ('75172', 'Wilmer', 32.6052, -96.6743),
  ('75180', 'Balch Springs', 32.7166, -96.6201),
  ('75181', 'Mesquite', 32.7239, -96.5559),
  ('75182', 'Sunnyvale', 32.8005, -96.5476),
  ('75201', 'Dallas', 32.7878, -96.7994),
  ('75202', 'Dallas', 32.7793, -96.8048),
  ('75203', 'Dallas', 32.7468, -96.8027),
  ('75204', 'Dallas', 32.8021, -96.7889),
  ('75205', 'Dallas', 32.8359, -96.7955),
  ('75206', 'Dallas', 32.8313, -96.7712),
  ('75207', 'Dallas', 32.7868, -96.82),
  ('75208', 'Dallas', 32.7531, -96.8396),
  ('75209', 'Dallas', 32.8483, -96.8255),
  ('75210', 'Dallas', 32.7706, -96.7464),
  ('75211', 'Dallas', 32.7368, -96.9075),
  ('75212', 'Dallas', 32.7812, -96.8788),
  ('75214', 'Dallas', 32.8285, -96.746),
  ('75215', 'Dallas', 32.7506, -96.7568),
  ('75216', 'Dallas', 32.7113, -96.7812),
  ('75217', 'Dallas', 32.7103, -96.6785),
  ('75218', 'Dallas', 32.842, -96.7026),
  ('75219', 'Dallas', 32.8118, -96.8129),
  ('75220', 'Dallas', 32.8685, -96.8761),
  ('75223', 'Dallas', 32.7922, -96.744),
  ('75224', 'Dallas', 32.7114, -96.8386),
  ('75225', 'Dallas', 32.8649, -96.7904),
  ('75226', 'Dallas', 32.7828, -96.7764),
  ('75227', 'Dallas', 32.7668, -96.6869),
  ('75228', 'Dallas', 32.8249, -96.6794),
  ('75229', 'Dallas', 32.8933, -96.8643),
  ('75230', 'Dallas', 32.9027, -96.7934),
  ('75231', 'Dallas', 32.8735, -96.7476),
  ('75232', 'Dallas', 32.6609, -96.8409),
  ('75233', 'Dallas', 32.7039, -96.8719),
  ('75234', 'Dallas', 32.9232, -96.8917),
  ('75235', 'Dallas', 32.8326, -96.8491),
  ('75236', 'Dallas', 32.6764, -96.9368),
  ('75237', 'Dallas', 32.6656, -96.8731),
  ('75238', 'Dallas', 32.8785, -96.7078),
  ('75240', 'Dallas', 32.9303, -96.7875),
  ('75241', 'Dallas', 32.6654, -96.7595),
  ('75243', 'Dallas', 32.9126, -96.7366),
  ('75244', 'Dallas', 32.9254, -96.8363),
  ('75246', 'Dallas', 32.7925, -96.7728),
  ('75247', 'Dallas', 32.8137, -96.8837),
  ('75248', 'Dallas', 32.9697, -96.7973),
  ('75249', 'Dallas', 32.6361, -96.9646),
  ('75251', 'Dallas', 32.919, -96.7722),
  ('75252', 'Dallas', 32.9974, -96.7882),
  ('75253', 'Dallas', 32.6744, -96.6092),
  ('75254', 'Dallas', 32.9441, -96.8001),
  ('75270', 'Dallas', 32.7812, -96.8022),
  ('75287', 'Dallas', 32.9993, -96.8417),
  ('75390', 'Dallas', 32.8142, -96.8406)
) as d(zip, city, lat, lng)
where m.slug = 'dallas-fort-worth';

insert into public.audit_log (actor_id, action, target_type, target_id, data)
select null, 'legacy_market_transition', 'market', id, jsonb_build_object(
  'slug', slug,
  'note', 'Georgia continues operating as before. No legal or insurance approval was recorded by this migration. Existing obligations still apply.',
  'recruitment_open', recruitment_open,
  'requests_open', requests_open,
  'paid_bookings_open', paid_bookings_open
)
from public.markets where legacy_operating;

create function public.market_id_for_zip(zip_value text)
returns uuid language sql stable security definer set search_path = public as $$
  select market_id from public.market_zips where zip = zip_value;
$$;

create function public.legacy_market_id()
returns uuid language sql stable security definer set search_path = public as $$
  select id from public.markets where legacy_operating;
$$;

-- Unresolved historical jobs keep the access they had before markets existed.
-- The stored jobs.market_id stays null.
create function public.job_access_market(target_market uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(target_market, public.legacy_market_id());
$$;

create function public.market_timezone(target_market uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select timezone from public.markets where id = target_market), 'America/New_York');
$$;

create function public.market_today(target_market uuid)
returns date language sql stable security definer set search_path = public as $$
  select (timezone(public.market_timezone(target_market), now()))::date;
$$;

create function public.market_has_clearance(target_market uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select c.legal_status = 'approved'
      and c.insurance_status = 'approved'
      and c.approved_at is not null
      and c.revoked_at is null
      and (c.expires_at is null or c.expires_at > now())
    from public.market_compliance_clearances c
    where c.market_id = target_market
    order by c.seq desc
    limit 1
  ), false);
$$;

-- Checked on every new paid booking, so an expired clearance stops bookings at once.
create function public.market_accepts_paid_bookings(target_market uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select m.paid_bookings_open and (m.legacy_compliance_exempt or public.market_has_clearance(m.id))
    from public.markets m
    where m.id = public.job_access_market(target_market)
  ), false);
$$;

create function public.guard_market()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from pg_timezone_names where name = new.timezone) then
    raise exception 'unknown time zone';
  end if;
  if tg_op = 'INSERT' then
    if new.legacy_operating or new.legacy_compliance_exempt then
      raise exception 'legacy operating status is reserved for the existing Georgia market';
    end if;
  else
    if new.slug is distinct from old.slug or new.legacy_operating is distinct from old.legacy_operating then
      raise exception 'market identity cannot change';
    end if;
    if new.legacy_compliance_exempt and not old.legacy_compliance_exempt then
      raise exception 'the legacy transition cannot be turned back on';
    end if;
  end if;
  if new.paid_bookings_open
    and not new.legacy_compliance_exempt
    and not public.market_has_clearance(new.id)
    and (
      tg_op = 'INSERT'
      or not old.paid_bookings_open
      or old.legacy_compliance_exempt
    ) then
    raise exception 'paid bookings need recorded legal and insurance clearance';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger markets_guard before insert or update on public.markets
  for each row execute function public.guard_market();

-- Run by the database owner after the business owner approves opening a market.
-- Unlocking leaves every switch off. Locking turns them all off.
create function public.set_market_activation_lock(market_slug text, locked boolean, reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  target uuid;
begin
  if locked is null or length(btrim(coalesce(reason, ''))) < 10 then
    raise exception 'record who approved this change and why';
  end if;
  select id into target from public.markets where slug = market_slug and not legacy_operating for update;
  if target is null then
    raise exception 'market not found';
  end if;
  update public.markets set
    activation_locked = locked,
    recruitment_open = recruitment_open and not locked,
    requests_open = requests_open and not locked,
    paid_bookings_open = paid_bookings_open and not locked
  where id = target;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (null, 'set_market_activation_lock', 'market', target,
    jsonb_build_object('locked', locked, 'reason', btrim(reason), 'database_user', session_user));
end;
$$;

revoke all on function
  public.set_market_activation_lock(text, boolean, text),
  public.market_id_for_zip(text), public.legacy_market_id(), public.job_access_market(uuid),
  public.market_timezone(uuid), public.market_today(uuid), public.market_has_clearance(uuid),
  public.market_accepts_paid_bookings(uuid), public.guard_market()
from public, anon, authenticated, service_role;
grant execute on function public.market_id_for_zip(text) to anon, authenticated, service_role;
