-- The payment reminder claim named a local variable sms_enabled and then
-- read platform_settings.sms_enabled without a table name. Postgres treats
-- that as ambiguous and the claim stops, so a due reminder is never sent.
-- The column is read by its table name. The service role still cannot set prices.

do $$
declare
  src text := replace(pg_get_functiondef('public.claim_due_payment_reminder()'::regprocedure), chr(13), '');
  old_text text := replace(
    '  select sms_enabled into platform_sms from public.platform_settings where id = 1;',
    chr(13),
    ''
  );
  new_text text := replace(
    '  select settings.sms_enabled into platform_sms from public.platform_settings settings where settings.id = 1;',
    chr(13),
    ''
  );
  next text;
begin
  next := replace(src, old_text, new_text);
  if next = src then
    raise exception 'payment reminder claim was not found';
  end if;
  execute next;
end $$;

create or replace function public.booking_conversion_ready()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'platform_settings'
      and column_name = 'offer_price_alerts_enabled_at'
  )
  and position('pickuply.system_release' in pg_get_functiondef('public.guard_jobs()'::regprocedure)) > 0
  and position('new.price_cents is null' in pg_get_functiondef('public.guard_jobs()'::regprocedure)) > 0
  and position('settings.sms_enabled' in pg_get_functiondef('public.claim_due_payment_reminder()'::regprocedure)) > 0;
$$;

revoke all on function public.booking_conversion_ready() from public, anon, authenticated;
grant execute on function public.booking_conversion_ready() to service_role;

notify pgrst, 'reload schema';
