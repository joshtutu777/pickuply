-- Request submission can record booking-text consent without changing the
-- optional job-alert checkbox. A STOP already on the account stays in place.
-- Login, driver onboarding, and profile consent keep the existing preference update.

alter table public.sms_consents drop constraint if exists sms_consents_source;

alter table public.sms_consents
  add constraint sms_consents_source
  check (source in ('login', 'driver_onboarding', 'profile', 'request'));

create or replace function public.record_sms_consent(consent_source text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'sign in required';
  end if;
  if consent_source not in ('login', 'driver_onboarding', 'profile', 'request') then
    raise exception 'consent source is not valid';
  end if;

  insert into public.sms_consents (profile_id, disclosure_version, source, opted_out_at)
  values (
    auth.uid(),
    '2026-11-26',
    consent_source,
    (select max(opted_out_at) from public.sms_consents where profile_id = auth.uid())
  );

  if consent_source is distinct from 'request' then
    insert into public.notification_preferences (profile_id, sms_enabled)
    values (auth.uid(), true)
    on conflict (profile_id) do update
      set sms_enabled = true,
          updated_at = now();
  end if;
end;
$$;

revoke all on function public.record_sms_consent(text) from public, anon, service_role;
grant execute on function public.record_sms_consent(text) to authenticated;
