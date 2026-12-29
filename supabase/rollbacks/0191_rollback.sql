-- Rolls back 0191_phone_restrictions.sql. Run inside one transaction.
-- Each patch is reversed, which restores the earlier function definitions and
-- keeps changes other migrations made to the same functions.
-- Disciplinary removal records and restriction categories are dropped. After
-- this, every removed driver gets a restriction at deletion again. Stored
-- phone restrictions, audit rows, and the Vault secret stay.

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

select pg_temp.patch('public.my_phone_restricted()',
$find$select public.profile_phone_restricted(id)$find$,
$repl$select coalesce(public.phone_is_restricted(phone), false)$repl$);
select pg_temp.patch('public.driver_is_eligible_for_job(uuid)',
$find$public.profile_phone_restricted(uid)$find$,
$repl$public.phone_is_restricted(profile_row.phone)$repl$);
select pg_temp.patch('public.assert_driver_can_take_job(uuid, text)',
$find$public.profile_phone_restricted(uid)$find$,
$repl$public.phone_is_restricted((select phone from public.profiles where id = uid))$repl$);
select pg_temp.patch('public.enforce_new_request_suspension()',
$find$public.profile_phone_restricted(new.customer_id)$find$,
$repl$public.phone_is_restricted((select phone from public.profiles where id = new.customer_id))$repl$);
select pg_temp.patch('public.admin_phone_protection_ready()',
$find$return public.phone_protection_state() = 'ready';$find$,
$repl$return public.phone_hmac_secret() is not null;$repl$);
select pg_temp.patch('public.phone_is_restricted(text)',
$find$public.phone_hmac_secret_previous()$find$,
$repl$nullif(current_setting('pickuply.phone_hmac_secret_previous', true), '')$repl$);
select pg_temp.patch('public.process_due_deletions()',
$find$        if sqlerrm = 'phone restriction cannot be recorded' then
          if not ('phone_restriction_unavailable' = any (row.blockers)) then
            insert into public.audit_log (actor_id, action, target_type, target_id, data)
            values (null, 'phone_protection_missing', 'profile', row.profile_id,
              jsonb_build_object('step', 'deletion', 'state', public.phone_protection_state(), 'blocked', true));
          end if;
$find$,
$repl$        if sqlerrm = 'phone restriction cannot be recorded' then
$repl$);
select pg_temp.patch('public.decline_phone_owner()',
$find$  perform public.store_phone_restriction(uid, uid);
  update public.profiles
  set reclaim_hold_at = now(), phone = null$find$,
$repl$  update public.profiles
  set reclaim_hold_at = now(), phone = null$repl$);
select pg_temp.patch('public.admin_remove_customer(uuid)',
$find$  if outcome = 'removed' and public.account_needs_phone_restriction(target) then
    raise exception 'lift the restriction on this account before releasing its phone';
  end if;
  if outcome = 'removed' then
$find$,
$repl$  if outcome = 'removed' then
$repl$);
select pg_temp.patch('public.admin_release_account(uuid)',
$find$  if public.account_needs_phone_restriction(target) then
    raise exception 'lift the restriction on this account before releasing its phone';
  end if;
  update public.account_suspensions
  set status = 'reinstated'$find$,
$repl$  update public.account_suspensions
  set status = 'reinstated'$repl$);
select pg_temp.patch('public.finish_account_deletion(uuid, uuid)',
$find$  -- Only suspensions and disciplinary removals carry over. A missing or wrong secret stops here.
  perform public.store_phone_restriction(target, actor);$find$,
$repl$  select profiles.phone into phone from public.profiles where id = target;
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
  end if;$repl$);
select pg_temp.patch('public.review_driver(uuid, text, text, boolean)',
$find$    update public.profiles set role = next_role where id = target_driver;
  end if;

  perform public.record_review_discipline(target_driver, decision, note, driver_row.status);$find$,
$repl$    update public.profiles set role = next_role where id = target_driver;
  end if;$repl$);

drop function pg_temp.patch(regprocedure, text, text);

drop function
  public.configure_phone_hmac(text),
  public.admin_phone_protection_status(),
  public.store_phone_restriction(uuid, uuid),
  public.backfill_disciplinary_removals(),
  public.lift_disciplinary_removal(uuid, text),
  public.remove_driver_for_cause(uuid, text, text, timestamptz),
  public.record_review_discipline(uuid, text, text, public.driver_status),
  public.end_disciplinary_removal(uuid, text),
  public.account_needs_phone_restriction(uuid),
  public.active_disciplinary_removal(uuid),
  public.driver_was_approved(uuid, public.driver_status),
  public.profile_phone_restricted(uuid),
  public.phone_protection_state(),
  public.unverifiable_phone_restrictions(),
  public.record_phone_hmac_key(text),
  public.phone_hmac_key_check(text),
  public.phone_hmac_secret_previous();

alter table public.phone_restrictions drop column key_check, drop column category;
drop table public.phone_hmac_keys;
drop table public.driver_disciplinary_removals;
