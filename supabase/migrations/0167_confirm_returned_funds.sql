-- An admin can record whether Stripe says a bank return is available.
-- This does not start a transfer or a bank payout, and it does not delete payout history.
-- Apply on the local database only until a hosted release is approved.

begin;

create function public.confirm_returned_funds(
  payout_id text,
  transaction_id text,
  funds_available boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  payout public.driver_bank_payouts%rowtype;
  recorded boolean;
begin
  if coalesce(auth.role(), '') is distinct from 'authenticated' or not public.is_admin() then
    raise exception 'only an admin can check returned funds';
  end if;
  if payout_id is null or transaction_id is null or transaction_id !~ '^txn_[A-Za-z0-9]+$' then
    raise exception 'the returned funds could not be checked';
  end if;

  select * into payout
  from public.driver_bank_payouts
  where stripe_payout_id = payout_id
  for update;

  if payout.stripe_payout_id is null
     or payout.status is distinct from 'failed'
     or payout.previous_status is distinct from 'paid'
     or payout.failure_balance_transaction is distinct from transaction_id then
    raise exception 'the returned funds could not be checked';
  end if;
  if public.actor_is_test() and payout.livemode is true then
    raise exception 'a test admin cannot check a live payout';
  end if;

  recorded := funds_available is true or payout.return_funds_available is true;
  update public.driver_bank_payouts
  set return_funds_available = recorded,
      updated_at = now()
  where stripe_payout_id = payout_id;

  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (
    auth.uid(),
    'confirm_returned_funds',
    'profile',
    payout.driver_id,
    jsonb_build_object(
      'stripe_payout_id', payout_id,
      'failure_balance_transaction', transaction_id,
      'stripe_available', funds_available is true,
      'recorded_available', recorded
    )
  );
end;
$$;

revoke all on function public.confirm_returned_funds(text, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.confirm_returned_funds(text, text, boolean) to authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('0167', 'confirm_returned_funds');

notify pgrst, 'reload schema';

commit;
