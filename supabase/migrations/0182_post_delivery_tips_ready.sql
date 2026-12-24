-- Lets the release guard confirm post-delivery tips are installed.
-- Apply this file only after 0180 and 0181 and after the owner approves it.
-- This does not charge a customer or change a booking payment.

create or replace function public.post_delivery_tips_ready()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    exists (
      select 1
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'job_tips'
        and column_name = 'checkout_session_id'
    )
    and exists (
      select 1
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'ledger_entries'
        and column_name = 'entry_kind'
    )
    and pg_get_functiondef('public.confirm_tip_payment(uuid,text,text,integer,boolean,timestamptz)'::regprocedure) like '%tip_receipt%';
$$;

revoke all on function public.post_delivery_tips_ready() from public, anon, authenticated;
grant execute on function public.post_delivery_tips_ready() to service_role;

notify pgrst, 'reload schema';
