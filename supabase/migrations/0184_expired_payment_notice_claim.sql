-- claim_due_payment_reminder marks every pending reminder skipped when the job
-- is no longer awaiting payment. That sweep ran before claim_expired_payment_notice,
-- so the expiration text scheduled by release_overdue_job was skipped and never sent.
-- Expired notices stay pending for the expiration claim. Other reminder rules stay.

do $$
declare
  src text := replace(pg_get_functiondef('public.claim_due_payment_reminder()'::regprocedure), chr(13), '');
  old_text text := replace(
    '    and reminders.status = ''pending''
    and (
      jobs.payment_status is distinct from ''awaiting_payment''',
    chr(13),
    ''
  );
  new_text text := replace(
    '    and reminders.status = ''pending''
    and reminders.reminder_type is distinct from ''expired''
    and (
      jobs.payment_status is distinct from ''awaiting_payment''',
    chr(13),
    ''
  );
  next text;
begin
  next := replace(src, old_text, new_text);
  if next = src then
    raise exception 'payment reminder skip sweep was not found';
  end if;
  execute next;
end $$;

insert into supabase_migrations.schema_migrations (version, name)
values ('0184', 'expired_payment_notice_claim');

notify pgrst, 'reload schema';
