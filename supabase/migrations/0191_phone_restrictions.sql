-- Phone restrictions only for disciplinary removals and suspensions, and
-- detection of a lost or replaced phone protection secret.
--
-- drivers.status stays 'removed' for both a declined application and a
-- disciplinary removal. Only a row in driver_disciplinary_removals carries a
-- restriction past account deletion.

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

-- ---------------------------------------------------------------- tables

create table public.driver_disciplinary_removals (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.profiles (id) on delete cascade,
  category text not null check (category in ('fraud', 'abuse', 'safety', 'disciplinary')),
  reason text not null check (char_length(btrim(reason)) between 3 and 500),
  expires_at timestamptz not null,
  previously_approved boolean not null,
  -- admin: chosen category and end date. legacy_call: the older review_driver
  -- call. backfill: classified from audit_log by this migration.
  source text not null check (source in ('admin', 'legacy_call', 'backfill')),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  lifted_at timestamptz,
  lifted_by uuid references public.profiles (id) on delete set null,
  lift_reason text,
  check (expires_at > created_at),
  check ((lifted_at is null) = (lift_reason is null))
);
create index driver_disciplinary_removals_driver_idx on public.driver_disciplinary_removals (driver_id, created_at desc);
create unique index driver_disciplinary_removals_one_open on public.driver_disciplinary_removals (driver_id) where lifted_at is null;
create index driver_disciplinary_removals_created_by_idx on public.driver_disciplinary_removals (created_by);
create index driver_disciplinary_removals_lifted_by_idx on public.driver_disciplinary_removals (lifted_by);

-- One row per secret that has been configured or used. The check value is an
-- HMAC of a fixed string, so the secret cannot be read back from it.
create table public.phone_hmac_keys (
  id uuid primary key default gen_random_uuid(),
  key_check text not null unique,
  created_at timestamptz not null default now()
);

alter table public.phone_restrictions
  add column category text not null default 'legacy'
    check (category in ('fraud', 'abuse', 'safety', 'disciplinary', 'suspension', 'legacy')),
  -- Which secret produced phone_hmac. Null only for rows older than this migration.
  add column key_check text references public.phone_hmac_keys (key_check);
create index phone_restrictions_key_check_idx on public.phone_restrictions (key_check);

alter table public.driver_disciplinary_removals enable row level security;
alter table public.phone_hmac_keys enable row level security;
revoke all on table public.driver_disciplinary_removals, public.phone_hmac_keys
from public, anon, authenticated, service_role;
grant select on table public.driver_disciplinary_removals to authenticated;

-- Only an admin in the same account lane can read disciplinary removals.
-- Writes happen only through the functions below.
create policy driver_disciplinary_removals_admin_read on public.driver_disciplinary_removals
  for select to authenticated
  using (public.is_admin() and public.test_lane_matches(public.profile_is_test(driver_id)));
-- phone_hmac_keys has no policy: only the owner functions below use it.

-- ---------------------------------------------------------------- secret checks

-- Hosted Supabase cannot store a custom setting on the database, so the
-- previous secret may also live in Vault.
create function public.phone_hmac_secret_previous()
returns text language plpgsql stable security definer set search_path = public as $$
declare
  configured text := nullif(current_setting('pickuply.phone_hmac_secret_previous', true), '');
  secret text;
begin
  if configured is not null then
    return configured;
  end if;
  if current_setting('pickuply.phone_hmac_secret', true) is null
    and to_regclass('vault.decrypted_secrets') is not null then
    select decrypted_secret into secret
    from vault.decrypted_secrets
    where name = 'phone_hmac_secret_previous'
    limit 1;
  end if;
  return nullif(secret, '');
end;
$$;

create function public.phone_hmac_key_check(secret text)
returns text language sql immutable set search_path = public as $$
  select encode(extensions.hmac('pickuply-phone-hmac-key-check-v1', secret, 'sha256'), 'hex');
$$;

create function public.record_phone_hmac_key(secret text)
returns text language plpgsql security definer set search_path = public as $$
declare
  value text := public.phone_hmac_key_check(secret);
begin
  if value is not null then
    insert into public.phone_hmac_keys (key_check) values (value) on conflict (key_check) do nothing;
  end if;
  return value;
end;
$$;

-- Active restrictions that neither available secret can check.
create function public.unverifiable_phone_restrictions()
returns setof public.phone_restrictions language plpgsql stable security definer set search_path = public as $$
declare
  current_check text := public.phone_hmac_key_check(public.phone_hmac_secret());
  previous_check text := public.phone_hmac_key_check(public.phone_hmac_secret_previous());
begin
  return query
  select r.* from public.phone_restrictions r
  where (r.expires_at is null or r.expires_at > now())
    and case
      when r.key_check is null then current_check is null
      else r.key_check is distinct from current_check and r.key_check is distinct from previous_check
    end;
end;
$$;

-- ready, missing, or mismatch. With no active restrictions a new secret is accepted.
create function public.phone_protection_state()
returns text language sql stable security definer set search_path = public as $$
  select case
    when public.phone_hmac_secret() is null then 'missing'
    when exists (select 1 from public.unverifiable_phone_restrictions()) then 'mismatch'
    else 'ready'
  end;
$$;

-- The check used before an account acts in the marketplace. When a restriction
-- cannot be verified, accounts created at or after that restriction are held.
-- Older accounts keep working. The sign-in record is checked too, so editing
-- the profile phone or creation date does not get around it.
create function public.profile_phone_restricted(target uuid)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  profile_phone text;
  login_phone text;
  joined timestamptz;
begin
  if not exists (
    select 1 from public.phone_restrictions where expires_at is null or expires_at > now()
  ) then
    return false;
  end if;
  select p.phone, u.phone, greatest(p.created_at, u.created_at)
  into profile_phone, login_phone, joined
  from public.profiles p
  left join auth.users u on u.id = p.id
  where p.id = target;
  if not found then
    return false;
  end if;
  if public.phone_is_restricted(profile_phone) then
    return true;
  end if;
  if public.normalize_phone(login_phone) is distinct from public.normalize_phone(profile_phone)
    and public.phone_is_restricted(login_phone) then
    return true;
  end if;
  if public.normalize_phone(profile_phone) is null and public.normalize_phone(login_phone) is null then
    return false;
  end if;
  return exists (
    select 1 from public.unverifiable_phone_restrictions() r where r.created_at <= joined
  );
end;
$$;

-- ---------------------------------------------------------------- disciplinary removals

-- Whether this driver was ever approved.
create function public.driver_was_approved(target uuid, prior_status public.driver_status)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(prior_status in ('active', 'approved_new'), false)
    or exists (
      select 1 from public.audit_log a
      where a.action = 'review_driver' and a.target_id = target
        and a.data->>'decision' in ('approve_new', 'approve_active')
    )
    or exists (
      select 1 from public.drivers d
      where d.profile_id = target and (d.first_online_at is not null or d.new_driver_jobs_completed > 0)
    )
    or exists (select 1 from public.jobs j where j.assigned_driver_id = target)
    -- A paused driver with no review history was approved before reviews were logged.
    or (coalesce(prior_status = 'paused', false) and not exists (
      select 1 from public.audit_log a
      where a.action = 'review_driver' and a.target_id = target
    ));
$$;

create function public.active_disciplinary_removal(target uuid)
returns public.driver_disciplinary_removals language sql stable security definer set search_path = public as $$
  select r.* from public.driver_disciplinary_removals r
  where r.driver_id = target and r.lifted_at is null and r.expires_at > now();
$$;

create function public.account_needs_phone_restriction(target uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.account_is_suspended(target) or (public.active_disciplinary_removal(target)).id is not null;
$$;

create function public.end_disciplinary_removal(target uuid, why text)
returns void language plpgsql security definer set search_path = public as $$
declare
  ended uuid;
begin
  update public.driver_disciplinary_removals
  set lifted_at = now(), lifted_by = auth.uid(), lift_reason = why
  where driver_id = target and lifted_at is null
  returning id into ended;
  if ended is not null then
    insert into public.audit_log (actor_id, action, target_type, target_id, data)
    values (auth.uid(), 'lift_disciplinary_removal', 'driver', target,
      jsonb_build_object('removal_id', ended, 'reason', why));
  end if;
end;
$$;

-- Called by review_driver after every decision.
--   decline, pause, request_changes: no restriction is added or cleared.
--   approve_*: an admin approval ends an open removal.
--   remove with details from remove_driver_for_cause: records those details.
--   remove from the older call: disciplinary for 3 years when the driver was
--   approved before. For a never-approved applicant it only closes the application.
create function public.record_review_discipline(target uuid, decision text, note text, prior_status public.driver_status)
returns void language plpgsql security definer set search_path = public as $$
declare
  details jsonb := nullif(current_setting('pickuply.disciplinary_removal', true), '')::jsonb;
  approved boolean;
  clean text := left(btrim(coalesce(note, '')), 500);
  saved public.driver_disciplinary_removals%rowtype;
begin
  if decision in ('approve_new', 'approve_active') then
    perform public.end_disciplinary_removal(target, 'Driver approved again');
    return;
  end if;
  if decision is distinct from 'remove' then
    return;
  end if;

  approved := public.driver_was_approved(target, prior_status);
  if details is null then
    if (public.active_disciplinary_removal(target)).id is not null then
      return;
    end if;
    if not approved then
      insert into public.audit_log (actor_id, action, target_type, target_id, data)
      values (auth.uid(), 'driver_removal_not_disciplinary', 'driver', target,
        jsonb_build_object('prior_status', prior_status, 'cause', 'never_approved'));
      return;
    end if;
  end if;

  perform public.end_disciplinary_removal(target, 'Replaced by a new removal');
  insert into public.driver_disciplinary_removals
    (driver_id, category, reason, expires_at, previously_approved, source, created_by)
  values (
    target,
    coalesce(details->>'category', 'disciplinary'),
    clean,
    coalesce((details->>'expires_at')::timestamptz, now() + interval '3 years'),
    approved,
    case when details is null then 'legacy_call' else 'admin' end,
    auth.uid()
  )
  returning * into saved;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (auth.uid(), 'disciplinary_removal', 'driver', target, jsonb_build_object(
    'removal_id', saved.id, 'category', saved.category, 'expires_at', saved.expires_at,
    'previously_approved', saved.previously_approved, 'source', saved.source, 'prior_status', prior_status));
end;
$$;

-- Removes a driver and records why. A never-approved applicant can be removed
-- this way only for fraud, abuse, or safety. Ordinary rejections use decline.
create function public.remove_driver_for_cause(target_driver uuid, category text, reason text, expires_at timestamptz)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  clean text := btrim(coalesce(reason, ''));
  prior_status public.driver_status;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'only an admin can review drivers';
  end if;
  if not public.test_lane_matches(public.profile_is_test(target_driver)) then
    raise exception 'test accounts cannot change real account data';
  end if;
  if coalesce(category, '') not in ('fraud', 'abuse', 'safety', 'disciplinary') then
    raise exception 'choose a removal category';
  end if;
  if char_length(clean) < 3 or char_length(clean) > 500 then
    raise exception 'explain the removal in 3 to 500 characters';
  end if;
  if expires_at is null or expires_at <= now() or expires_at > now() + interval '3 years' then
    raise exception 'choose an end date within the next 3 years';
  end if;
  select d.status into prior_status
  from public.drivers d join public.profiles p on p.id = d.profile_id
  where d.profile_id = target_driver and p.deleted_at is null
  for update of d;
  if prior_status is null then
    raise exception 'driver application not found';
  end if;
  if category = 'disciplinary' and not public.driver_was_approved(target_driver, prior_status) then
    raise exception 'this applicant was never approved: use Decline, or choose fraud, abuse, or safety';
  end if;

  perform set_config('pickuply.disciplinary_removal',
    jsonb_build_object('category', category, 'expires_at', expires_at)::text, true);
  perform public.review_driver(target_driver, 'remove', clean, false);
  perform set_config('pickuply.disciplinary_removal', '', true);
  return (public.active_disciplinary_removal(target_driver)).id;
end;
$$;

create function public.lift_disciplinary_removal(target_driver uuid, reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  clean text := btrim(coalesce(reason, ''));
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'only an admin can lift a removal';
  end if;
  if not public.test_lane_matches(public.profile_is_test(target_driver)) then
    raise exception 'test accounts cannot change real account data';
  end if;
  if char_length(clean) < 3 or char_length(clean) > 500 then
    raise exception 'explain why in 3 to 500 characters';
  end if;
  if exists (select 1 from public.profiles where id = target_driver and deleted_at is not null) then
    raise exception 'this account is already deleted';
  end if;
  if (public.active_disciplinary_removal(target_driver)).id is null then
    raise exception 'there is no active removal to lift';
  end if;
  perform public.end_disciplinary_removal(target_driver, clean);
end;
$$;

-- Classifies drivers removed before this migration. The latest review decision
-- must be 'remove' and the driver must have been approved. Anything else stays
-- unrestricted. Safe to run again.
create function public.backfill_disciplinary_removals()
returns integer language plpgsql security definer set search_path = public as $$
declare
  item record;
  saved uuid;
  total integer := 0;
begin
  for item in
    select latest.*
    from (
      select distinct on (a.target_id) a.target_id, a.actor_id, a.created_at, a.data
      from public.audit_log a
      join public.drivers d on d.profile_id = a.target_id and d.status = 'removed'
      join public.profiles p on p.id = a.target_id and p.deleted_at is null
      where a.action = 'review_driver'
      order by a.target_id, a.created_at desc, (a.data->>'decision' = 'remove') asc
    ) latest
    where latest.data->>'decision' = 'remove'
      and latest.created_at + interval '3 years' > now()
      and not exists (select 1 from public.driver_disciplinary_removals r where r.driver_id = latest.target_id)
      and public.driver_was_approved(latest.target_id, null)
  loop
    insert into public.driver_disciplinary_removals
      (driver_id, category, reason, expires_at, previously_approved, source, created_by, created_at)
    values (
      item.target_id, 'disciplinary',
      case when char_length(btrim(coalesce(item.data->>'note', ''))) >= 3
        then left(btrim(item.data->>'note'), 500) else 'Removed before removal categories were recorded' end,
      item.created_at + interval '3 years', true, 'backfill', item.actor_id, item.created_at
    )
    returning id into saved;
    insert into public.audit_log (actor_id, action, target_type, target_id, data)
    values (null, 'disciplinary_removal', 'driver', item.target_id, jsonb_build_object(
      'removal_id', saved, 'category', 'disciplinary', 'expires_at', item.created_at + interval '3 years',
      'previously_approved', true, 'source', 'backfill'));
    total := total + 1;
  end loop;
  return total;
end;
$$;

-- ---------------------------------------------------------------- carrying a restriction over

-- Stores the phone restriction an account needs before its phone is released.
-- process_due_deletions matches the exact error text.
create function public.store_phone_restriction(target uuid, actor uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  suspension public.account_suspensions%rowtype;
  removal public.driver_disciplinary_removals%rowtype;
  until_at timestamptz;
  kind text;
  phones text[];
  raw_phone boolean;
  one_phone text;
  used_key text;
begin
  select * into suspension
  from public.account_suspensions
  where profile_id = target and status = 'active'
    and (expires_at is null or expires_at > now());
  removal := public.active_disciplinary_removal(target);
  if suspension.id is null and removal.id is null then
    return;
  end if;

  if suspension.id is not null then
    until_at := coalesce(suspension.expires_at, now() + interval '3 years');
    kind := 'suspension';
  end if;
  if removal.id is not null and (until_at is null or removal.expires_at > until_at) then
    until_at := removal.expires_at;
    kind := removal.category;
  end if;

  select array_agg(distinct public.normalize_phone(v)) filter (where public.normalize_phone(v) is not null),
         coalesce(bool_or(nullif(btrim(v), '') is not null), false)
  into phones, raw_phone
  from (
    select p.phone as v from public.profiles p where p.id = target
    union all
    select u.phone from auth.users u where u.id = target
  ) known;

  if phones is null then
    insert into public.audit_log (actor_id, action, target_type, target_id, data)
    values (actor, 'phone_restriction_skipped', 'profile', target, jsonb_build_object(
      'category', kind, 'cause', case when raw_phone then 'unsupported_phone' else 'no_phone' end));
    return;
  end if;

  if public.phone_protection_state() <> 'ready' then
    raise exception 'phone restriction cannot be recorded';
  end if;
  used_key := public.record_phone_hmac_key(public.phone_hmac_secret());

  foreach one_phone in array phones loop
    insert into public.phone_restrictions as existing (phone_hmac, expires_at, source_profile_id, category, key_check)
    values (public.phone_hmac(one_phone), until_at, target, kind, used_key)
    on conflict (phone_hmac) do update
      set expires_at = excluded.expires_at,
          source_profile_id = excluded.source_profile_id,
          category = excluded.category,
          key_check = excluded.key_check,
          created_at = case when existing.expires_at > now() then existing.created_at else excluded.created_at end
      where existing.expires_at is not null and existing.expires_at < excluded.expires_at;
  end loop;

  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (actor, 'phone_restriction_recorded', 'profile', target, jsonb_build_object(
    'category', kind, 'expires_at', until_at, 'suspension_id', suspension.id, 'removal_id', removal.id));
end;
$$;

-- ---------------------------------------------------------------- admin state and setup

create function public.admin_phone_protection_status()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not coalesce(public.is_admin(), false) then
    return null;
  end if;
  if public.actor_is_test() then
    return jsonb_build_object('state', public.phone_protection_state());
  end if;
  return jsonb_build_object(
    'state', public.phone_protection_state(),
    'active_restrictions', (select count(*) from public.phone_restrictions where expires_at is null or expires_at > now()),
    'unverifiable_restrictions', (select count(*) from public.unverifiable_phone_restrictions()),
    'blocked_deletions', (select count(*) from public.account_deletion_requests
      where status = 'pending' and 'phone_restriction_unavailable' = any (blockers))
  );
end;
$$;

-- One-time setup, run by the database owner through scripts/sql/configure-phone-hmac.sql.
-- The secret is generated here and never returned.
create function public.configure_phone_hmac(reason text)
returns table (configured boolean, key_check_recorded boolean, active_restrictions bigint)
language plpgsql security definer set search_path = public as $$
declare
  clean text := btrim(coalesce(reason, ''));
  active bigint;
  used_key text;
begin
  if clean ~* 'replace[_ ]?(this|me)' or char_length(clean) < 10 or char_length(clean) > 300 then
    raise exception 'replace the placeholder with a real reason of 10 to 300 characters';
  end if;
  if to_regclass('vault.secrets') is null then
    raise exception 'Supabase Vault is not available';
  end if;
  perform pg_advisory_xact_lock(hashtext('pickuply.configure_phone_hmac'));
  if current_setting('pickuply.phone_hmac_secret', true) is not null then
    raise exception 'pickuply.phone_hmac_secret is set in this session; unset it before using Vault';
  end if;
  if exists (select 1 from vault.secrets where name = 'phone_hmac_secret') then
    raise exception 'phone_hmac_secret is already configured';
  end if;
  select count(*) into active from public.phone_restrictions where expires_at is null or expires_at > now();
  if active > 0 then
    raise exception '% active phone restrictions exist; restore the original secret instead of creating a new one', active;
  end if;

  perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'phone_hmac_secret', 'phone hmac');
  used_key := public.record_phone_hmac_key(public.phone_hmac_secret());
  if used_key is null then
    raise exception 'the new secret could not be read back';
  end if;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (null, 'configure_phone_hmac', 'phone_hmac_keys',
    (select id from public.phone_hmac_keys where key_check = used_key),
    jsonb_build_object('reason', clean, 'store', 'vault'));
  return query select true, true, active;
end;
$$;

-- ---------------------------------------------------------------- existing data

select public.backfill_disciplinary_removals();

update public.phone_restrictions r
set category = 'suspension'
where exists (
  select 1 from public.account_suspensions s
  where s.profile_id = r.source_profile_id and s.status = 'active'
);

do $$
declare
  used_key text := public.record_phone_hmac_key(public.phone_hmac_secret());
begin
  -- Older rows are assumed to use the secret in place now, unless a rotation is under way.
  if used_key is not null and public.phone_hmac_secret_previous() is null then
    update public.phone_restrictions set key_check = used_key;
  end if;
end $$;

-- ---------------------------------------------------------------- patches

select pg_temp.patch('public.review_driver(uuid, text, text, boolean)',
$find$    update public.profiles set role = next_role where id = target_driver;
  end if;$find$,
$repl$    update public.profiles set role = next_role where id = target_driver;
  end if;

  perform public.record_review_discipline(target_driver, decision, note, driver_row.status);$repl$);
select pg_temp.patch('public.finish_account_deletion(uuid, uuid)',
$find$  select profiles.phone into phone from public.profiles where id = target;
  select * into suspension
  from public.account_suspensions
  where profile_id = target and status = 'active'
    and (expires_at is null or expires_at > now());
  select exists (
    select 1 from public.drivers where profile_id = target and status = 'removed'
  ) into removed;
  if not release_phone and (suspension.id is not null or removed) then
    if public.phone_hmac_secret() is null then
      insert into public.audit_log (actor_id, action, target_type, target_id, data)
      values (actor, 'phone_protection_missing', 'profile', target, jsonb_build_object('step', 'deletion'));
    else
      digest := public.phone_hmac(phone);
      restriction_until := coalesce(suspension.expires_at, now() + interval '3 years');
      if digest is not null and restriction_until > now() then
        insert into public.phone_restrictions (phone_hmac, expires_at, source_profile_id)
        values (digest, restriction_until, target)
        on conflict (phone_hmac) do update
          set expires_at = excluded.expires_at, source_profile_id = excluded.source_profile_id;
      end if;
    end if;
  end if;$find$,
$repl$  -- Only suspensions and disciplinary removals carry over. A missing or wrong secret stops here.
  perform public.store_phone_restriction(target, actor);$repl$);
select pg_temp.patch('public.admin_release_account(uuid)',
$find$  update public.account_suspensions
  set status = 'reinstated'$find$,
$repl$  if public.account_needs_phone_restriction(target) then
    raise exception 'lift the restriction on this account before releasing its phone';
  end if;
  update public.account_suspensions
  set status = 'reinstated'$repl$);
select pg_temp.patch('public.admin_remove_customer(uuid)',
$find$  if outcome = 'removed' then
$find$,
$repl$  if outcome = 'removed' and public.account_needs_phone_restriction(target) then
    raise exception 'lift the restriction on this account before releasing its phone';
  end if;
  if outcome = 'removed' then
$repl$);
select pg_temp.patch('public.decline_phone_owner()',
$find$  update public.profiles
  set reclaim_hold_at = now(), phone = null$find$,
$repl$  perform public.store_phone_restriction(uid, uid);
  update public.profiles
  set reclaim_hold_at = now(), phone = null$repl$);
select pg_temp.patch('public.process_due_deletions()',
$find$        if sqlerrm = 'phone restriction cannot be recorded' then
$find$,
$repl$        if sqlerrm = 'phone restriction cannot be recorded' then
          if not ('phone_restriction_unavailable' = any (row.blockers)) then
            insert into public.audit_log (actor_id, action, target_type, target_id, data)
            values (null, 'phone_protection_missing', 'profile', row.profile_id,
              jsonb_build_object('step', 'deletion', 'state', public.phone_protection_state(), 'blocked', true));
          end if;
$repl$);
select pg_temp.patch('public.phone_is_restricted(text)',
$find$nullif(current_setting('pickuply.phone_hmac_secret_previous', true), '')$find$,
$repl$public.phone_hmac_secret_previous()$repl$);
select pg_temp.patch('public.admin_phone_protection_ready()',
$find$return public.phone_hmac_secret() is not null;$find$,
$repl$return public.phone_protection_state() = 'ready';$repl$);
select pg_temp.patch('public.enforce_new_request_suspension()',
$find$public.phone_is_restricted((select phone from public.profiles where id = new.customer_id))$find$,
$repl$public.profile_phone_restricted(new.customer_id)$repl$);
select pg_temp.patch('public.assert_driver_can_take_job(uuid, text)',
$find$public.phone_is_restricted((select phone from public.profiles where id = uid))$find$,
$repl$public.profile_phone_restricted(uid)$repl$);
select pg_temp.patch('public.driver_is_eligible_for_job(uuid)',
$find$public.phone_is_restricted(profile_row.phone)$find$,
$repl$public.profile_phone_restricted(uid)$repl$);
select pg_temp.patch('public.my_phone_restricted()',
$find$select coalesce(public.phone_is_restricted(phone), false)$find$,
$repl$select public.profile_phone_restricted(id)$repl$);

revoke all on function
  public.phone_hmac_secret_previous(),
  public.phone_hmac_key_check(text),
  public.record_phone_hmac_key(text),
  public.unverifiable_phone_restrictions(),
  public.phone_protection_state(),
  public.profile_phone_restricted(uuid),
  public.driver_was_approved(uuid, public.driver_status),
  public.active_disciplinary_removal(uuid),
  public.account_needs_phone_restriction(uuid),
  public.end_disciplinary_removal(uuid, text),
  public.record_review_discipline(uuid, text, text, public.driver_status),
  public.remove_driver_for_cause(uuid, text, text, timestamptz),
  public.lift_disciplinary_removal(uuid, text),
  public.backfill_disciplinary_removals(),
  public.store_phone_restriction(uuid, uuid),
  public.admin_phone_protection_status(),
  public.configure_phone_hmac(text)
from public, anon, authenticated, service_role;
grant execute on function
  public.remove_driver_for_cause(uuid, text, text, timestamptz),
  public.lift_disciplinary_removal(uuid, text),
  public.admin_phone_protection_status()
to authenticated;

drop function pg_temp.patch(regprocedure, text, text);
