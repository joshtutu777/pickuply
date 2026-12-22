-- Lets the release guard confirm conversation-file registration no longer
-- treats a generated path as chat text, while the private bucket stays private.
-- Apply this file only after 0178 and after the owner approves it.
-- Rollback: supabase/rollbacks/0179_drop_message_file_path_ready.sql

create or replace function public.message_file_path_ready()
returns boolean
language sql
stable
security definer
set search_path = public, storage
as $$
  select
    pg_get_functiondef('public.register_message_file(uuid,text)'::regprocedure) not like '%contains_contact(clean_path)%'
    and pg_get_functiondef('public.register_message_file(uuid,text)'::regprocedure) like '%message_participant%'
    and exists (
      select 1
      from storage.buckets
      where id = 'message-files'
        and public = false
    );
$$;

revoke all on function public.message_file_path_ready() from public, anon, authenticated;
grant execute on function public.message_file_path_ready() to service_role;
