-- One authoritative Driver Terms version, plus a permanent acceptance history.
--
-- driver-terms-v2 stays current. driver-terms-v3 is only a draft here; this
-- migration does not publish it and does not change any drivers row.
--
-- Non-material updates: when a version is published with is_material = false,
-- an acceptance of the previous version (or of any version back to the latest
-- material one) remains sufficient. Those drivers are not prompted again, their
-- stored version and time stay as they were, and no acceptance of the new
-- version is recorded for them. A material update requires a new acceptance.
-- Versions are material unless the owner says otherwise.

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

-- ---------------------------------------------------------------- versions

create table public.driver_terms_versions (
  id uuid primary key default gen_random_uuid(),
  version text not null unique check (version ~ '^driver-terms-[a-z0-9][a-z0-9.-]{0,39}$'),
  status text not null default 'draft' check (status in ('draft', 'published', 'retired')),
  is_material boolean not null default true,
  content_hash text check (content_hash ~ '^[0-9a-f]{64}$'),
  published_at timestamptz,
  effective_at timestamptz,
  release_order integer unique,
  created_at timestamptz not null default now(),
  constraint driver_terms_versions_release check (
    (status = 'draft' and release_order is null and published_at is null)
    or (
      status <> 'draft' and release_order is not null and content_hash is not null
      -- v1 and v2 were in use before this table existed. Their dates were never recorded.
      and (version in ('driver-terms-v1', 'driver-terms-v2')
        or (published_at is not null and effective_at is not null))
    )
  )
);
comment on table public.driver_terms_versions is
  'Driver Terms versions. The single published row is the current version. content_hash is the SHA-256 from driverTermsContentHash in lib/legal/driver-terms-version.ts.';

-- At most one current version.
create unique index driver_terms_versions_one_current
  on public.driver_terms_versions ((true)) where status = 'published';

insert into public.driver_terms_versions (version, status, is_material, content_hash, release_order) values
  ('driver-terms-v1', 'retired', true, '88c1643ed1e2181285848dbadb0e4ba47780474b36001811fa77369bbd6c8657', 1),
  ('driver-terms-v2', 'published', true, '08eb9a8c826e9e8775b598bb3a687ab7e0d8112caab95867f7f2d6fa2f6434dd', 2),
  ('driver-terms-v3', 'draft', true, null, null);

-- Exactly one current version at the end of every transaction.
create function public.check_one_current_driver_terms()
returns trigger language plpgsql set search_path = public as $$
begin
  if (select count(*) from public.driver_terms_versions where status = 'published') <> 1 then
    raise exception 'exactly one Driver Terms version must be published';
  end if;
  return null;
end;
$$;
create constraint trigger driver_terms_versions_exactly_one
  after insert or update or delete on public.driver_terms_versions
  deferrable initially deferred
  for each row execute function public.check_one_current_driver_terms();

-- Released versions are frozen. Publishing goes through publish_driver_terms.
create function public.guard_driver_terms_versions()
returns trigger language plpgsql set search_path = public as $$
declare
  publishing boolean := coalesce(current_setting('pickuply.publish_driver_terms', true), '') = 'yes';
begin
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'add Driver Terms as a draft, then publish them';
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'released Driver Terms cannot be deleted';
    end if;
    return old;
  end if;
  if new.id <> old.id or new.version <> old.version then
    raise exception 'a Driver Terms version name cannot change';
  end if;
  if old.status = 'draft' then
    if new.status <> 'draft' and not (publishing and new.status = 'published') then
      raise exception 'use publish_driver_terms to publish Driver Terms';
    end if;
    return new;
  end if;
  if publishing and old.status = 'published' and new.status = 'retired'
    and (to_jsonb(new) - 'status') = (to_jsonb(old) - 'status') then
    return new;
  end if;
  raise exception 'released Driver Terms cannot be changed';
end;
$$;
create trigger driver_terms_versions_guard
  before insert or update or delete on public.driver_terms_versions
  for each row execute function public.guard_driver_terms_versions();

-- ---------------------------------------------------------------- history

create table public.driver_terms_acceptances (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.drivers (profile_id) on delete cascade,
  -- No foreign key, so an unexpected legacy value is preserved as it was.
  -- New rows are written only by record_driver_terms_acceptance.
  version text not null,
  accepted_at timestamptz,
  content_hash text,
  source text not null check (source in ('backfill', 'dashboard', 'application')),
  version_confirmed boolean not null,
  recorded_at timestamptz not null default now(),
  unique (driver_id, version),
  check (source = 'backfill' or (accepted_at is not null and content_hash is not null))
);
comment on table public.driver_terms_acceptances is
  'Append-only Driver Terms acceptances. Backfilled rows copy drivers.terms_version and terms_accepted_at. version_confirmed is true when the app sent the version the driver saw.';
create index driver_terms_acceptances_version_idx on public.driver_terms_acceptances (version);

insert into public.driver_terms_acceptances (driver_id, version, accepted_at, source, version_confirmed)
select profile_id, terms_version, terms_accepted_at, 'backfill', false
from public.drivers
where terms_version is not null;

-- Rows go away only when the driver account itself is deleted.
create function public.lock_driver_terms_acceptances()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.drivers where profile_id = old.driver_id) then
    return old;
  end if;
  raise exception 'Driver Terms acceptance records cannot be changed or deleted';
end;
$$;
create trigger driver_terms_acceptances_lock
  before update or delete on public.driver_terms_acceptances
  for each row execute function public.lock_driver_terms_acceptances();
create trigger driver_terms_acceptances_no_truncate
  before truncate on public.driver_terms_acceptances
  for each statement execute function public.lock_driver_terms_acceptances();

-- Signed-in users cannot write acceptance onto drivers directly. The acceptance
-- functions run as the owner, so they pass. Runs as the caller on purpose.
create function public.guard_driver_terms_columns()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('anon', 'authenticated') and (
    (tg_op = 'INSERT' and (new.terms_version is not null or new.terms_accepted_at is not null))
    or (tg_op = 'UPDATE' and (new.terms_version is distinct from old.terms_version
      or new.terms_accepted_at is distinct from old.terms_accepted_at))
  ) then
    raise exception 'use accept_driver_terms to accept the Driver Terms';
  end if;
  return new;
end;
$$;
create trigger drivers_terms_guard
  before insert or update of terms_version, terms_accepted_at on public.drivers
  for each row execute function public.guard_driver_terms_columns();

-- ---------------------------------------------------------------- access

alter table public.driver_terms_versions enable row level security;
alter table public.driver_terms_acceptances enable row level security;
revoke all on table public.driver_terms_versions, public.driver_terms_acceptances
  from public, anon, authenticated, service_role;
grant select on table public.driver_terms_versions to anon, authenticated, service_role;
grant select on table public.driver_terms_acceptances to authenticated, service_role;

-- Anyone can see released versions. Drafts stay hidden.
create policy driver_terms_versions_read on public.driver_terms_versions
  for select to anon, authenticated using (status <> 'draft');
-- A driver sees their own acceptances. An admin sees acceptances in their own lane.
create policy driver_terms_acceptances_read on public.driver_terms_acceptances
  for select to authenticated
  using (driver_id = auth.uid() or (public.is_admin() and public.test_lane_matches(public.profile_is_test(driver_id))));

-- ---------------------------------------------------------------- reading

-- Every released version from the latest material one up to the current one.
create function public.sufficient_driver_terms_versions()
returns text[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(v.version order by v.release_order desc), '{}')
  from public.driver_terms_versions v
  where v.status <> 'draft'
    and exists (select 1 from public.driver_terms_versions c where c.status = 'published')
    and v.release_order >= coalesce((
      select max(m.release_order) from public.driver_terms_versions m
      where m.status <> 'draft' and m.is_material
    ), 0);
$$;

create function public.driver_terms_sufficient(accepted_version text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(accepted_version = any (public.sufficient_driver_terms_versions()), false);
$$;

-- The current version for the app. Never returns a draft.
create function public.current_driver_terms()
returns table (version text, content_hash text, effective_at timestamptz, sufficient_versions text[])
language sql stable security definer set search_path = public as $$
  select v.version, v.content_hash, v.effective_at, public.sufficient_driver_terms_versions()
  from public.driver_terms_versions v
  where v.status = 'published';
$$;

-- ---------------------------------------------------------------- accepting

-- Checks the version the driver saw. A missing version comes from the app that
-- predates this migration and is allowed only while driver-terms-v2 is current.
create function public.confirmed_driver_terms_version(shown_version text)
returns text language plpgsql security definer set search_path = public as $$
declare
  current_version text;
begin
  -- Waits for a publish in progress and holds off a new one until this commits.
  perform pg_advisory_xact_lock_shared(hashtext('public.driver_terms_versions'));
  select v.version into current_version from public.driver_terms_versions v where v.status = 'published';
  if current_version is null then
    raise exception 'The Driver Terms are unavailable right now. Try again later.';
  end if;
  if shown_version is null and current_version = 'driver-terms-v2' then
    return current_version;
  end if;
  if shown_version is distinct from current_version then
    raise exception 'The Driver Terms have changed. Reload the page and review them again.';
  end if;
  return current_version;
end;
$$;

create function public.record_driver_terms_acceptance(target_driver uuid, shown_version text, accepted_via text)
returns void language plpgsql security definer set search_path = public as $$
declare
  accepted text := public.confirmed_driver_terms_version(shown_version);
  stored text;
  first_accepted timestamptz;
begin
  select d.terms_version into stored from public.drivers d where d.profile_id = target_driver for update;
  if not found then
    raise exception 'driver profile not found';
  end if;
  -- Accepting the same version again keeps the original time.
  if stored = accepted then
    return;
  end if;
  insert into public.driver_terms_acceptances (driver_id, version, accepted_at, content_hash, source, version_confirmed)
  select target_driver, v.version, now(), v.content_hash, accepted_via, shown_version is not null
  from public.driver_terms_versions v where v.version = accepted
  on conflict (driver_id, version) do nothing;
  select a.accepted_at into first_accepted from public.driver_terms_acceptances a
  where a.driver_id = target_driver and a.version = accepted;
  update public.drivers
  set terms_version = accepted,
      terms_accepted_at = first_accepted,
      agreement_signed_at = coalesce(agreement_signed_at, now())
  where profile_id = target_driver;
end;
$$;

-- No default on shown_version, so this never collides with accept_driver_terms().
create function public.accept_driver_terms(shown_version text)
returns void language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'sign in required';
  end if;
  if not exists (select 1 from public.drivers where profile_id = uid) then
    raise exception 'driver profile not found';
  end if;
  perform public.record_driver_terms_acceptance(uid, coalesce(shown_version, ''), 'dashboard');
end;
$$;

select pg_temp.patch('public.accept_driver_terms()',
  'update public.drivers
  set
    terms_version = ''driver-terms-v2'',
    terms_accepted_at = now(),
    agreement_signed_at = coalesce(agreement_signed_at, now())
  where profile_id = uid;',
  'perform public.record_driver_terms_acceptance(uid, null, ''dashboard'');');

select pg_temp.patch('public.set_driver_online(boolean)',
  'if driver_row.terms_version is distinct from ''driver-terms-v2'' then',
  'if not public.driver_terms_sufficient(driver_row.terms_version) then');

select pg_temp.patch('public.submit_quick_application(jsonb)',
  'raise exception ''agree to the driver terms'';
  end if;',
  'raise exception ''agree to the driver terms'';
  end if;
  perform public.confirmed_driver_terms_version(payload->>''terms_version'');');
select pg_temp.patch('public.submit_quick_application(jsonb)',
  'true, now(), null, false, ''driver-terms-v2'', now(), now()',
  'true, now(), null, false, null, null, now()');
select pg_temp.patch('public.submit_quick_application(jsonb)',
  'terms_version = ''driver-terms-v2'',
      terms_accepted_at = now(),
      agreement_signed_at = coalesce(agreement_signed_at, now())
    where profile_id = uid;
  end if;',
  'agreement_signed_at = coalesce(agreement_signed_at, now())
    where profile_id = uid;
  end if;
  perform public.record_driver_terms_acceptance(uid, payload->>''terms_version'', ''application'');');

-- ---------------------------------------------------------------- publishing

-- Database owner only. Deploy the app that carries this document first.
-- approved_hash must equal the hash the deployed app computes, or the app
-- refuses to show the document. The version takes effect immediately.
-- Get the hash from the deployed commit with:
--   npx tsx -e "import * as d from './lib/legal/driver-terms'; import { driverTermsContentHash } from './lib/legal/driver-terms-version'; console.log(driverTermsContentHash({ kind: 'full', version: d.driverTermsVersion, title: d.driverTermsTitle, effective: d.driverTermsEffective, sections: d.driverTermsSections }))"
-- Then: select public.publish_driver_terms('driver-terms-v3', '<hash>', '<who approved and why>');
create function public.publish_driver_terms(
  target_version text,
  approved_hash text,
  reason text,
  material boolean default null
)
returns void language plpgsql set search_path = public as $$
declare
  draft public.driver_terms_versions%rowtype;
  previous public.driver_terms_versions%rowtype;
  clean_hash text := lower(btrim(coalesce(approved_hash, '')));
begin
  if auth.uid() is not null or coalesce(auth.role(), '') in ('anon', 'authenticated', 'service_role') then
    raise exception 'only the database owner can publish Driver Terms';
  end if;
  if length(btrim(coalesce(reason, ''))) < 10 then
    raise exception 'record who approved these Driver Terms and why';
  end if;
  if clean_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'enter the SHA-256 content hash of the approved document';
  end if;
  perform pg_advisory_xact_lock(hashtext('public.driver_terms_versions'));
  select * into draft from public.driver_terms_versions where version = target_version for update;
  if not found or draft.status <> 'draft' then
    raise exception 'only a draft Driver Terms version can be published';
  end if;
  if draft.content_hash is not null and draft.content_hash <> clean_hash then
    raise exception 'the content hash does not match this draft';
  end if;
  if draft.effective_at is not null and draft.effective_at > now() then
    raise exception 'publish these Driver Terms on or after their effective date';
  end if;
  select * into previous from public.driver_terms_versions where status = 'published' for update;

  perform set_config('pickuply.publish_driver_terms', 'yes', true);
  update public.driver_terms_versions set status = 'retired' where id = previous.id;
  update public.driver_terms_versions
  set status = 'published',
      is_material = coalesce(material, draft.is_material),
      content_hash = clean_hash,
      published_at = now(),
      effective_at = coalesce(draft.effective_at, now()),
      release_order = previous.release_order + 1
  where id = draft.id
  returning * into draft;
  perform set_config('pickuply.publish_driver_terms', '', true);

  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (null, 'publish_driver_terms', 'driver_terms_version', draft.id, jsonb_build_object(
    'version', draft.version, 'previous_version', previous.version,
    'is_material', draft.is_material, 'content_hash', draft.content_hash,
    'effective_at', draft.effective_at, 'reason', btrim(reason), 'database_user', session_user
  ));
end;
$$;

revoke all on function
  public.check_one_current_driver_terms(), public.guard_driver_terms_versions(),
  public.lock_driver_terms_acceptances(), public.guard_driver_terms_columns(),
  public.sufficient_driver_terms_versions(), public.driver_terms_sufficient(text),
  public.current_driver_terms(), public.confirmed_driver_terms_version(text),
  public.record_driver_terms_acceptance(uuid, text, text), public.accept_driver_terms(text),
  public.publish_driver_terms(text, text, text, boolean)
from public, anon, authenticated, service_role;

grant execute on function public.current_driver_terms() to anon, authenticated, service_role;
grant execute on function public.accept_driver_terms(text) to authenticated;

drop function pg_temp.patch(regprocedure, text, text);
