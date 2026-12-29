-- One SMS opt-out record per phone number, enforced on every sending path.
--
-- sms_opt_outs has no market column on purpose. Every market sends through the
-- same Twilio number, so an opt-out applies everywhere. A row stays after the
-- person opts back in (restored_at is filled), which keeps the history.
--
-- sms_opt_out_since() is the single answer to "is this recipient opted out?".
-- It reads sms_opt_outs together with the older places an opt-out was kept:
-- sms_consents.opted_out_at and sms_threads.opted_out.
--
-- Only a newly saved inbound opt-in (START, UNSTOP, YES, or Twilio's
-- OptOutType=START) restores eligibility. In-app consent cannot. Restoring
-- never turns on promotional_sms; marketing texts still need that separate
-- consent.
--
-- The backfill writes only to the new table. Existing rows are not changed.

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

-- ---------------------------------------------------------------- record

create table public.sms_opt_outs (
  id uuid primary key default gen_random_uuid(),
  phone text not null check (phone ~ '^\+1[0-9]{10}$'),
  profile_id uuid references public.profiles (id) on delete set null,
  source text not null check (source in ('inbound', 'twilio_block', 'consent_record', 'conversation', 'reconciliation')),
  provider_sid text check (provider_sid is null or char_length(provider_sid) <= 64),
  opted_out_at timestamptz not null default now(),
  restored_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index sms_opt_outs_active_phone on public.sms_opt_outs (phone) where restored_at is null;
create index sms_opt_outs_active_profile on public.sms_opt_outs (profile_id) where restored_at is null;
create index sms_opt_outs_phone_history on public.sms_opt_outs (phone, restored_at);
alter table public.sms_opt_outs enable row level security;
revoke all on public.sms_opt_outs from public, anon, authenticated, service_role;
grant select on public.sms_opt_outs to authenticated;
create policy sms_opt_outs_admin_read on public.sms_opt_outs
  for select to authenticated using (public.is_admin());

-- The account that signs in with this number.
create function public.sms_phone_owner(target_phone text)
returns uuid language sql stable security definer set search_path = public as $$
  select users.id
  from auth.users
  join public.profiles on profiles.id = users.id
  where target_phone is not null
    and users.phone is not null
    and public.sms_e164(users.phone) = target_phone
  limit 1;
$$;

-- When this recipient opted out, or null when texts are allowed.
-- Either argument may be null; the other is looked up.
create function public.sms_opt_out_since(target uuid, target_phone text default null)
returns timestamptz language plpgsql stable security definer set search_path = public as $$
declare
  e164 text := public.sms_e164(target_phone);
  person uuid := target;
begin
  if e164 is null and person is not null then
    select public.sms_e164(users.phone) into e164 from auth.users where users.id = person;
  end if;
  -- Callers that pass both already paired the account with its number.
  if person is null then
    person := public.sms_phone_owner(e164);
  end if;
  return (
    select min(found.at) from (
      select o.opted_out_at as at from public.sms_opt_outs o
      where o.restored_at is null and (o.phone = e164 or o.profile_id = person)
      union all
      select c.opted_out_at from public.sms_consents c
      where c.profile_id = person and c.opted_out_at is not null
      union all
      select coalesce(t.last_at, t.created_at) from public.sms_threads t
      where t.opted_out and (t.phone = e164 or t.profile_id = person)
    ) found
  );
end;
$$;

create or replace function public.sms_thread_opted_out(target uuid, target_phone text default null)
returns boolean language sql stable security definer set search_path = public as $$
  select public.sms_opt_out_since(target, target_phone) is not null;
$$;

-- ---------------------------------------------------------------- opt out

create function public.apply_sms_opt_out(target_phone text, origin text, happened_at timestamptz default now(), sid text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  e164 text := public.sms_e164(target_phone);
  owner uuid := public.sms_phone_owner(public.sms_e164(target_phone));
begin
  if e164 is null then
    return;
  end if;
  insert into public.sms_opt_outs (phone, profile_id, source, provider_sid, opted_out_at)
  values (e164, owner, origin, left(sid, 64), coalesce(public.sms_opt_out_since(owner, e164), happened_at, now()))
  on conflict (phone) where restored_at is null do update
    set profile_id = coalesce(sms_opt_outs.profile_id, excluded.profile_id);

  update public.sms_threads set opted_out = true where phone = e164 and not opted_out;
  if owner is not null then
    update public.sms_consents
    set opted_out_at = coalesce(happened_at, now())
    where profile_id = owner and opted_out_at is null;
    insert into public.notification_preferences (profile_id, sms_enabled)
    values (owner, false)
    on conflict (profile_id) do update
      set sms_enabled = false, updated_at = now();
    update public.payment_sms_reminders reminders
    set status = 'skipped', failure_reason = 'opted_out', updated_at = now()
    from public.jobs
    where jobs.id = reminders.job_id and jobs.customer_id = owner and reminders.status = 'pending';
  end if;
  -- Texts still waiting are cancelled, so a later START does not release them.
  update public.transactional_sms
  set status = 'skipped', skip_reason = 'opted_out', retryable = false, updated_at = now()
  where status = 'queued' and provider_sid is null and send_started_at is null
    and (to_phone = e164 or profile_id = owner);
end;
$$;

create or replace function public.record_sms_opt_out(target_phone text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  perform public.apply_sms_opt_out(target_phone, 'inbound');
end;
$$;

select pg_temp.patch('public.record_inbound_sms(text, text, text, text)',
$f$    perform public.record_sms_opt_out(e164);
    update public.sms_threads set opted_out = true where id = thread;$f$,
$r$    perform public.apply_sms_opt_out(e164, 'inbound', now(), incoming_sid);$r$);

-- Twilio answered 21610: the recipient blocked this sender at Twilio.
create function public.record_twilio_opt_out(target_phone text, sid text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  -- A late callback about a text sent before the person opted back in is ignored.
  if sid is not null and public.sms_opted_in_after(public.sms_e164(target_phone), coalesce(
    (select s.created_at from public.transactional_sms s where s.provider_sid = sid limit 1),
    (select m.created_at from public.sms_messages m where m.provider_sid = sid),
    (select r.claimed_at from public.payment_sms_reminders r where r.provider_sid = sid limit 1),
    now())) then
    return;
  end if;
  perform public.apply_sms_opt_out(target_phone, 'twilio_block', now(), sid);
end;
$$;

-- ---------------------------------------------------------------- opt in

-- The earlier app called this before the duplicate check, so a replayed START
-- could undo a later STOP. record_inbound_sms applies the opt-in itself.
create or replace function public.record_sms_opt_in(target_phone text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
end;
$$;

create or replace function public.record_sms_resubscribe(target_phone text)
returns void language plpgsql security definer set search_path = public as $$
declare
  e164 text := public.sms_e164(target_phone);
  owner uuid := public.sms_phone_owner(public.sms_e164(target_phone));
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  if e164 is null then
    return;
  end if;
  update public.sms_opt_outs set restored_at = now()
  where restored_at is null and (phone = e164 or profile_id = owner);
  -- Keep a closed row even when the opt-out lived only in older records, so a
  -- later reconciliation knows this opt-in happened.
  if not found then
    insert into public.sms_opt_outs (phone, profile_id, source, opted_out_at, restored_at)
    select e164, owner, 'consent_record', public.sms_opt_out_since(owner, e164), now()
    where public.sms_opt_out_since(owner, e164) is not null;
  end if;
  if owner is not null then
    update public.sms_consents set opted_out_at = null where profile_id = owner and opted_out_at is not null;
    insert into public.notification_preferences (profile_id, sms_enabled)
    values (owner, true)
    on conflict (profile_id) do update
      set sms_enabled = true, updated_at = now();
  end if;
  update public.sms_threads set opted_out = false
  where opted_out and (phone = e164 or profile_id = owner);
end;
$$;
revoke all on function public.record_sms_resubscribe(text) from public, anon, authenticated, service_role;

-- Consent given in the app while opted out is saved but stays blocked until START.
create function public.keep_sms_opt_out_on_consent()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.opted_out_at := coalesce(new.opted_out_at, public.sms_opt_out_since(new.profile_id));
  return new;
end;
$$;
create trigger sms_consents_keep_opt_out before insert on public.sms_consents
  for each row execute function public.keep_sms_opt_out_on_consent();

-- ---------------------------------------------------------------- queues

-- A text cannot enter or move through the queue for an opted-out recipient.
create function public.skip_opted_out_text()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if public.sms_opt_out_since(new.profile_id, new.to_phone) is not null then
    new.status := 'skipped';
    new.skip_reason := 'opted_out';
    new.retryable := false;
    new.claimed_at := coalesce(new.claimed_at, now());
  end if;
  return new;
end;
$$;
create trigger transactional_sms_skip_opted_out
  before insert or update of status, claimed_at, retryable on public.transactional_sms
  for each row when (new.status = 'queued' and new.provider_sid is null)
  execute function public.skip_opted_out_text();

select pg_temp.patch('public.enqueue_message_alert(uuid, uuid, uuid, uuid, text, text, text, text)',
$f$  if stored_status = 'queued' then
    select created_at into anchor$f$,
$r$  if stored_status = 'queued' and public.sms_thread_opted_out(target_profile, stored_phone) then
    stored_status := 'skipped';
    stored_reason := 'opted_out';
    stored_phone := null;
  end if;
  if stored_status = 'queued' then
    select created_at into anchor$r$);

select pg_temp.patch('public.claim_due_payment_reminder()',
$f$    exists (
      select 1 from public.sms_consents consents
      where consents.profile_id = job_row.customer_id
        and consents.opted_out_at is not null
    )
    or exists (
      select 1 from public.sms_threads threads
      where threads.phone = public.sms_e164(users.phone)
        and threads.opted_out
    ),$f$,
$r$    public.sms_thread_opted_out(job_row.customer_id, public.sms_e164(users.phone)),$r$);

select pg_temp.patch('public.claim_expired_payment_notice()',
$f$    exists (
      select 1 from public.sms_consents consents
      where consents.profile_id = job_row.customer_id
        and consents.opted_out_at is not null
    )
    or exists (
      select 1 from public.sms_threads threads
      where threads.profile_id = job_row.customer_id
        and threads.opted_out
    )$f$,
$r$    public.sms_thread_opted_out(job_row.customer_id)$r$);

-- ---------------------------------------------------------------- admin and campaigns

select pg_temp.patch('public.admin_prepare_sms_reply(uuid, text)',
$f$  if thread.opted_out then$f$,
$r$  if thread.opted_out or public.sms_thread_opted_out(thread.profile_id, thread.phone)
    or public.sms_thread_opted_out(null, thread.phone) then$r$);

select pg_temp.patch('public.admin_start_dispatch(uuid, uuid[], text)',
$f$    select exists (
      select 1 from public.sms_consents where profile_id = candidate and opted_out_at is not null
    ) into opted_out;$f$,
$r$    opted_out := public.sms_thread_opted_out(candidate) or public.sms_thread_opted_out(candidate, profile_row.phone);$r$);

select pg_temp.patch('public.sms_audience_rows(boolean, text, jsonb)',
$f$      exists (
        select 1 from public.sms_consents consents
        where consents.profile_id = profiles.id and consents.opted_out_at is not null
      ) or exists (
        select 1 from public.sms_threads threads
        where threads.phone = public.sms_e164(users.phone) and threads.opted_out
      ) as opted_out,$f$,
$r$      public.sms_thread_opted_out(profiles.id, public.sms_e164(users.phone)) as opted_out,$r$);
select pg_temp.patch('public.sms_audience_rows(boolean, text, jsonb)',
$f$      and not exists (
        select 1 from public.sms_threads threads
        where threads.phone = public.sms_e164(audience ->> 'phone')
          and threads.opted_out
      )$f$,
$r$      and not public.sms_thread_opted_out(null, audience ->> 'phone')$r$);

select pg_temp.patch('public.sms_campaign_recipients(uuid)',
$f$    case
      when profiles.id is null then coalesce(threads.opted_out, false)
      else coalesce(threads.opted_out, false) or exists (
        select 1 from public.sms_consents consents
        where consents.profile_id = profiles.id and consents.opted_out_at is not null
      )
    end,$f$,
$r$    public.sms_thread_opted_out(chosen.profile_id, chosen.phone),$r$);

select pg_temp.patch('public.admin_sms_search(text)',
$f$    exists (
      select 1 from public.sms_consents consents
      where consents.profile_id = profiles.id and consents.opted_out_at is not null
    ) or exists (
      select 1 from public.sms_threads threads
      where threads.phone = public.sms_e164(users.phone) and threads.opted_out
    ),$f$,
$r$    public.sms_thread_opted_out(profiles.id, public.sms_e164(users.phone)),$r$);

-- Marketing consent withdrawn during a send also stops that text.
select pg_temp.patch('public.reserve_sms_message(uuid, uuid, text, text, integer)',
$f$  if public.sms_thread_opted_out(target_profile, e164) or exists (
    select 1 from public.sms_consents consents
    where consents.profile_id = target_profile and consents.opted_out_at is not null
  ) then
    return null;
  end if;$f$,
$r$  if public.sms_thread_opted_out(target_profile, e164) then
    return null;
  end if;
  if exists (select 1 from public.sms_campaigns where id = target_campaign and purpose = 'promotional')
    and not exists (select 1 from public.notification_preferences where profile_id = target_profile and promotional_sms) then
    return null;
  end if;$r$);

-- The unqualified failure_reason was ambiguous, so no result was ever saved.
select pg_temp.patch('public.finish_sms_provider(uuid, text, text, text)',
$f$  if next_status not in ('accepted', 'failed', 'unknown') then$f$,
$r$  if next_status not in ('accepted', 'failed', 'unknown', 'skipped') then$r$);
select pg_temp.patch('public.finish_sms_provider(uuid, text, text, text)',
$f$      failure_reason = left(failure_reason, 80),$f$,
$r$      failure_reason = left(finish_sms_provider.failure_reason, 80),$r$);

-- ---------------------------------------------------------------- checks for the app

-- Asked immediately before every text is handed to Twilio.
create function public.sms_send_blocked(target_phone text)
returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  if public.sms_e164(target_phone) is null then
    return true;
  end if;
  return public.sms_thread_opted_out(null, target_phone);
end;
$$;

create function public.sms_opted_out_profiles(targets uuid[])
returns setof uuid language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'service role required';
  end if;
  return query select person from unnest(targets) person where public.sms_thread_opted_out(person);
end;
$$;

create function public.my_sms_opted_out()
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and public.sms_thread_opted_out(auth.uid());
$$;

create function public.admin_sms_opt_outs(threads uuid[])
returns table (thread_id uuid, opted_out_at timestamptz, source text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'only an admin can read texts';
  end if;
  return query
  select t.id, s.at, coalesce((
    select o.source from public.sms_opt_outs o
    where o.restored_at is null and (o.phone = t.phone or o.profile_id = t.profile_id)
    order by o.opted_out_at limit 1), 'consent_record')
  from public.sms_threads t
  cross join lateral (select coalesce(public.sms_opt_out_since(t.profile_id, t.phone), public.sms_opt_out_since(null, t.phone)) as at) s
  where t.id = any (threads) and s.at is not null;
end;
$$;

-- ---------------------------------------------------------------- reconciliation

-- Whole-message keywords and a few unmistakable requests. The reconciliation
-- command applies the full matcher in lib/sms/opt-out.ts.
create function public.sms_history_keyword(body text)
returns text language sql immutable set search_path = public as $$
  select case
    when upper(btrim(coalesce(body, ''))) in ('START', 'UNSTOP', 'YES') then 'start'
    when w in ('stop', 'stopall', 'stop all', 'quit', 'end', 'revoke', 'opt out', 'optout', 'cancel', 'unsubscribe', 'wrong number')
      or w ~ '^((please|pls|plz|kindly|just) )*(stop( stop)*( it| this| that| all)?|stopall|stop all|unsubscribe( me)?|revoke|opt ?out)( (please|pls|plz|now|right now|immediately|asap|thanks|thank you|thx|ty))*$'
      or w ~ '^((please|pls|plz) )?((stop|quit) (texting|messaging|contacting) me|(dont|do not) (text|message|contact) me( again| anymore)?|remove me( from (your|this|the) list)?)( (please|pls|plz|now))?$'
      then 'stop'
  end
  from (select btrim(regexp_replace(regexp_replace(lower(coalesce(body, '')), '[' || chr(39) || chr(8217) || ']', '', 'g'), '[^a-z0-9]+', ' ', 'g')) as w) words;
$$;

-- True when the recipient opted back in after this moment.
create function public.sms_opted_in_after(target_phone text, moment timestamptz)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.sms_opt_outs o where o.phone = target_phone and o.restored_at >= moment
  ) or exists (
    select 1 from public.sms_threads t join public.sms_messages m on m.thread_id = t.id
    where t.phone = target_phone and m.direction = 'in' and m.created_at > moment
      and public.sms_history_keyword(m.body) = 'start'
  );
$$;

-- Copies opt-outs already held in Pickuply into sms_opt_outs. Safe to repeat.
create function public.backfill_sms_opt_outs()
returns integer language plpgsql security definer set search_path = public as $$
declare
  added integer;
begin
  with evidence as (
    -- Internal consent records. A deleted account has no sign-in number, so
    -- its conversation or last text supplies it.
    select coalesce(
        public.sms_e164(users.phone),
        (select t.phone from public.sms_threads t where t.profile_id = c.profile_id order by t.last_at desc nulls last limit 1),
        (select s.to_phone from public.transactional_sms s where s.profile_id = c.profile_id and s.to_phone is not null order by s.created_at desc limit 1)
      ) as phone,
      c.profile_id, 'consent_record'::text as source, min(c.opted_out_at) as at, 1 as rank
    from public.sms_consents c
    left join auth.users on users.id = c.profile_id
    where c.opted_out_at is not null
    group by c.profile_id, users.phone
    union all
    select t.phone, t.profile_id, 'conversation', coalesce(t.last_at, t.created_at), 2
    from public.sms_threads t where t.opted_out
    union all
    select t.phone, t.profile_id, 'inbound', m.created_at, 3
    from public.sms_messages m join public.sms_threads t on t.id = m.thread_id
    where m.direction = 'in' and public.sms_history_keyword(m.body) = 'stop'
      and not public.sms_opted_in_after(t.phone, m.created_at)
    union all
    -- Twilio's own refusals, as stored by Pickuply. A Pickuply text delivered
    -- afterwards shows that Twilio's block had ended.
    select b.phone, b.profile_id, 'twilio_block', b.at, 4
    from (
      select s.to_phone as phone, s.profile_id, s.created_at as at
      from public.transactional_sms s where s.error_code = '21610'
      union all
      select t.phone, m.profile_id, m.created_at
      from public.sms_messages m join public.sms_threads t on t.id = m.thread_id
      where m.direction = 'out' and m.failure_reason = '21610'
      union all
      select public.sms_e164(users.phone), j.customer_id, r.updated_at
      from public.payment_sms_reminders r
      join public.jobs j on j.id = r.job_id
      join auth.users on users.id = j.customer_id
      where r.failure_reason = '21610'
    ) b
    where b.phone is not null
      and not public.sms_opted_in_after(b.phone, b.at)
      and not exists (
        select 1 from public.transactional_sms later
        where later.to_phone = b.phone and later.status = 'delivered' and later.created_at > b.at
      )
  ),
  chosen as (
    select distinct on (e.phone) e.phone, e.profile_id, e.source, min(e.at) over (partition by e.phone) as at
    from evidence e
    where e.phone is not null
    order by e.phone, e.rank, e.at
  )
  insert into public.sms_opt_outs (phone, profile_id, source, opted_out_at)
  select phone, profile_id, source, at from chosen
  on conflict (phone) where restored_at is null do nothing;
  get diagnostics added = row_count;
  return added;
end;
$$;

-- Used by scripts/reconcile-sms-opt-outs.ts. Each item is the latest opt-out
-- found for one number: {phone, at, sid}. It never restores anyone and never
-- sends. Returns counts only.
create function public.reconcile_sms_opt_outs(evidence jsonb, apply boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  item record;
  known integer := 0;
  superseded integer := 0;
  missing integer := 0;
begin
  for item in
    select public.sms_e164(f.phone) as phone, max(f.at) as at, (array_agg(f.sid order by f.at desc))[1] as sid
    from jsonb_to_recordset(coalesce(evidence, '[]'::jsonb)) as f(phone text, at timestamptz, sid text)
    where public.sms_e164(f.phone) is not null and f.at is not null
    group by 1
  loop
    if public.sms_thread_opted_out(null, item.phone) then
      known := known + 1;
      if apply then
        insert into public.sms_opt_outs (phone, profile_id, source, provider_sid, opted_out_at)
        values (item.phone, public.sms_phone_owner(item.phone), 'reconciliation', left(item.sid, 64), public.sms_opt_out_since(null, item.phone))
        on conflict (phone) where restored_at is null do nothing;
      end if;
    elsif public.sms_opted_in_after(item.phone, item.at) then
      superseded := superseded + 1;
    else
      missing := missing + 1;
      if apply then
        perform public.apply_sms_opt_out(item.phone, 'reconciliation', item.at, item.sid);
      end if;
    end if;
  end loop;
  if apply and missing > 0 then
    insert into public.audit_log (action, target_type, data)
    values ('sms_opt_outs_reconciled', 'sms_opt_outs', jsonb_build_object('added', missing, 'already_recorded', known, 'superseded', superseded));
  end if;
  return jsonb_build_object('applied', apply, 'new', missing, 'already_recorded', known, 'superseded', superseded);
end;
$$;

-- A recovered opt-out keyword still counts when nothing later undid it.
select pg_temp.patch('public.recover_inbound_sms(text, text, text, timestamptz)',
$f$  update public.sms_threads
  set unread_count = unread_count + 1
  where id = thread;
  return true;$f$,
$r$  update public.sms_threads
  set unread_count = unread_count + 1
  where id = thread;
  if public.sms_history_keyword(incoming_body) = 'stop' and not public.sms_opted_in_after(e164, received_at) then
    perform public.apply_sms_opt_out(e164, 'inbound', received_at, incoming_sid);
  end if;
  return true;$r$);

select public.backfill_sms_opt_outs();

-- ---------------------------------------------------------------- grants

revoke all on function
  public.sms_phone_owner(text), public.sms_opt_out_since(uuid, text),
  public.apply_sms_opt_out(text, text, timestamptz, text), public.record_twilio_opt_out(text, text),
  public.keep_sms_opt_out_on_consent(), public.skip_opted_out_text(),
  public.sms_send_blocked(text), public.sms_opted_out_profiles(uuid[]), public.my_sms_opted_out(),
  public.admin_sms_opt_outs(uuid[]), public.sms_history_keyword(text), public.sms_opted_in_after(text, timestamptz),
  public.backfill_sms_opt_outs(), public.reconcile_sms_opt_outs(jsonb, boolean)
from public, anon, authenticated, service_role;
grant execute on function public.record_twilio_opt_out(text, text), public.sms_send_blocked(text),
  public.sms_opted_out_profiles(uuid[]) to service_role;
grant execute on function public.my_sms_opted_out(), public.admin_sms_opt_outs(uuid[]) to authenticated;

drop function pg_temp.patch(regprocedure, text, text);

notify pgrst, 'reload schema';
