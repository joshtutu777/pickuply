-- Undoes 0192_driver_terms_versions. Run inside a transaction, newest rollback first.
-- Roll the app back first: the newer app calls current_driver_terms().
-- This drops the acceptance history. Export public.driver_terms_acceptances first
-- if it is needed. drivers.terms_version and terms_accepted_at are left as they are.
-- The changed functions are restored by reversing only the 0192 edits, so changes
-- from earlier migrations in the same functions survive.

do $$
begin
  if not exists (select 1 from public.driver_terms_versions where version = 'driver-terms-v2' and status = 'published') then
    raise exception 'a newer Driver Terms version is current; rolling back would lock out drivers who accepted it';
  end if;
end $$;

create function pg_temp.unpatch(fn regprocedure, find text, replacement text)
returns void language plpgsql as $$
declare
  src text := replace(pg_get_functiondef(fn), chr(13), '');
  needle text := replace(find, chr(13), '');
begin
  if position(needle in src) = 0 then
    raise exception 'rollback target not found in %: %', fn, needle;
  end if;
  execute replace(src, needle, replacement);
end;
$$;

select pg_temp.unpatch('public.accept_driver_terms()',
  'perform public.record_driver_terms_acceptance(uid, null, ''dashboard'');',
  'update public.drivers
  set
    terms_version = ''driver-terms-v2'',
    terms_accepted_at = now(),
    agreement_signed_at = coalesce(agreement_signed_at, now())
  where profile_id = uid;');

select pg_temp.unpatch('public.set_driver_online(boolean)',
  'if not public.driver_terms_sufficient(driver_row.terms_version) then',
  'if driver_row.terms_version is distinct from ''driver-terms-v2'' then');

select pg_temp.unpatch('public.submit_quick_application(jsonb)',
  '
  perform public.confirmed_driver_terms_version(payload->>''terms_version'');',
  '');
select pg_temp.unpatch('public.submit_quick_application(jsonb)',
  'true, now(), null, false, null, null, now()',
  'true, now(), null, false, ''driver-terms-v2'', now(), now()');
select pg_temp.unpatch('public.submit_quick_application(jsonb)',
  'agreement_signed_at = coalesce(agreement_signed_at, now())
    where profile_id = uid;
  end if;
  perform public.record_driver_terms_acceptance(uid, payload->>''terms_version'', ''application'');',
  'terms_version = ''driver-terms-v2'',
      terms_accepted_at = now(),
      agreement_signed_at = coalesce(agreement_signed_at, now())
    where profile_id = uid;
  end if;');

drop function pg_temp.unpatch(regprocedure, text, text);

drop trigger drivers_terms_guard on public.drivers;
drop table public.driver_terms_acceptances;
drop table public.driver_terms_versions;
drop function
  public.check_one_current_driver_terms(), public.guard_driver_terms_versions(),
  public.lock_driver_terms_acceptances(), public.guard_driver_terms_columns(),
  public.sufficient_driver_terms_versions(), public.driver_terms_sufficient(text),
  public.current_driver_terms(), public.confirmed_driver_terms_version(text),
  public.record_driver_terms_acceptance(uuid, text, text), public.accept_driver_terms(text),
  public.publish_driver_terms(text, text, text, boolean);
