-- Restores the 0172 payment reminder claim.
-- An expiration text can be skipped again if this rollback is applied.
-- Do not apply this file to the hosted project unless the owner asks to roll 0184 back.

do $$
declare
  src text := replace(pg_get_functiondef('public.claim_due_payment_reminder()'::regprocedure), chr(13), '');
  old_text text := replace(
    '    and reminders.status = ''pending''
    and reminders.reminder_type is distinct from ''expired''
    and (
      jobs.payment_status is distinct from ''awaiting_payment''',
    chr(13),
    ''
  );
  new_text text := replace(
    '    and reminders.status = ''pending''
    and (
      jobs.payment_status is distinct from ''awaiting_payment''',
    chr(13),
    ''
  );
  next text;
begin
  next := replace(src, old_text, new_text);
  if next = src then
    raise exception 'expired payment reminder guard was not found';
  end if;
  execute next;
end $$;

delete from supabase_migrations.schema_migrations where version = '0184';

notify pgrst, 'reload schema';
