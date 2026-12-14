-- A closed payment window clears the saved booking total.
-- The service role is still not allowed to set a new price.
-- Clearing is allowed only while the release function has marked this transaction,
-- and only when the booking price columns are being emptied.

do $$
declare
  src text := replace(pg_get_functiondef('public.guard_jobs()'::regprocedure), chr(13), '');
  old_text text := replace($old$  prices_allowed boolean := coalesce(public.can_set_quote_prices(), false)
    or coalesce(current_setting('pickuply.offer_chosen', true), '') = 'yes'
    or coalesce(current_setting('pickuply.job_claimed', true), '') = 'yes';$old$, chr(13), '');
  new_text text := replace($new$  prices_allowed boolean := coalesce(public.can_set_quote_prices(), false)
    or coalesce(current_setting('pickuply.offer_chosen', true), '') = 'yes'
    or coalesce(current_setting('pickuply.job_claimed', true), '') = 'yes'
    or (
      coalesce(current_setting('pickuply.system_release', true), '') = 'yes'
      and new.price_cents is null
      and new.driver_pay_cents is null
      and new.platform_fee_cents is null
      and new.service_fee_cents is null
    );$new$, chr(13), '');
  next text;
begin
  next := replace(src, old_text, new_text);
  if next = src then
    raise exception 'guard_jobs price check was not found';
  end if;
  execute next;
end $$;
