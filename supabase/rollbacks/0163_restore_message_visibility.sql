-- Rollback for 0163 only. Restores conversation visibility from before message hiding.
-- It does not edit earlier migrations, send a text, or delete a message row.
-- Run this only after 0163_admin_message_controls.sql has been applied.

begin;

drop function if exists public.admin_delete_message(uuid);
drop function if exists public.message_controls_ready();

create or replace function public.message_file_allowed(object_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  folder text;
begin
  folder := (storage.foldername(object_name))[1];
  if folder is null or folder !~ '^[0-9a-f-]{36}$' then
    return false;
  end if;
  return public.message_participant(folder::uuid);
exception
  when invalid_text_representation then
    return false;
end;
$$;

revoke all on function public.message_file_allowed(text) from public, anon, service_role;
grant execute on function public.message_file_allowed(text) to authenticated;

create or replace function public.thread_messages(target_thread uuid)
returns table (
  id uuid,
  body text,
  created_at timestamptz,
  mine boolean,
  sender_name text,
  seen boolean,
  action_href text
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.message_participant(target_thread) then
    return;
  end if;

  return query
  select
    messages.id,
    case
      when public.is_admin() then coalesce(messages.body_original, messages.body)
      else messages.body
    end,
    messages.created_at,
    messages.sender_id = auth.uid(),
    case
      when messages.sender_id = auth.uid() then 'You'
      when profiles.role = 'admin' then 'Pickuply'
      else split_part(coalesce(profiles.full_name, 'Pickuply'), ' ', 1)
    end,
    messages.sender_id = auth.uid()
      and exists (
        select 1
        from public.message_reads
        where message_reads.thread_id = target_thread
          and message_reads.profile_id is distinct from auth.uid()
          and message_reads.last_read_at >= messages.created_at
      ),
    messages.action_href
  from public.messages
  join public.profiles on profiles.id = messages.sender_id
  where messages.thread_id = target_thread
  order by messages.created_at;
end;
$$;

revoke all on function public.thread_messages(uuid) from public, anon, service_role;
grant execute on function public.thread_messages(uuid) to authenticated;

create or replace function public.admin_open_threads(include_test boolean)
returns table (
  thread_id uuid,
  kind text,
  label text,
  unread integer,
  last_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  lane boolean := public.actor_is_test();
  show_all boolean := coalesce(include_test, false) and public.is_admin() and not lane;
begin
  if not public.is_admin() then
    return;
  end if;

  return query
  select
    threads.id,
    threads.kind,
    case
      when threads.kind = 'support' then 'Support · ' || split_part(coalesce(profiles.full_name, 'Pickuply'), ' ', 1)
      else 'Job in ' || left(coalesce(jobs.pickup_area, 'the service area'), 80)
    end,
    (
      select count(*)::integer
      from public.messages
      where messages.thread_id = threads.id
        and messages.sender_id is distinct from auth.uid()
        and messages.created_at > coalesce(
          (
            select message_reads.last_read_at
            from public.message_reads
            where message_reads.thread_id = threads.id
              and message_reads.profile_id = auth.uid()
          ),
          '-infinity'::timestamptz
        )
    ),
    (
      select max(messages.created_at)
      from public.messages
      where messages.thread_id = threads.id
    )
  from public.message_threads threads
  left join public.jobs on jobs.id = threads.job_id
  left join public.profiles on profiles.id = threads.requester_id
  where (threads.closes_at is null or threads.closes_at > now())
    and (
      show_all
      or coalesce(jobs.is_test, profiles.is_test, false) = lane
    )
  order by 5 desc nulls last;
end;
$$;

revoke all on function public.admin_open_threads(boolean) from public, anon, service_role;
grant execute on function public.admin_open_threads(boolean) to authenticated;

do $$
declare
  fn regprocedure;
  src text;
  next text;
begin
  foreach fn in array array[
    'public.my_inbox()'::regprocedure,
    'public.job_message_summary(uuid)'::regprocedure
  ]
  loop
    src := pg_get_functiondef(fn);
    next := replace(
      src,
      'where messages.thread_id = threads.id and messages.deleted_at is null',
      'where messages.thread_id = threads.id'
    );
    if next = src then
      raise exception 'hidden-message filter was not found on %', fn::text;
    end if;
    execute next;
  end loop;
end $$;

revoke all on function public.my_inbox() from public, anon, service_role;
grant execute on function public.my_inbox() to authenticated;
revoke all on function public.job_message_summary(uuid) from public, anon, service_role;
grant execute on function public.job_message_summary(uuid) to authenticated;

drop policy if exists messages_select_participant on public.messages;
create policy messages_select_participant on public.messages
  for select to authenticated
  using (public.message_participant(thread_id));

drop policy if exists message_attachments_select on public.message_attachments;
create policy message_attachments_select on public.message_attachments
  for select to authenticated
  using (public.message_participant(thread_id));

drop function if exists public.message_is_visible(uuid);

drop index if exists public.messages_visible_thread_idx;
alter table public.messages drop constraint if exists messages_deleted_pair;
alter table public.messages drop column if exists deleted_at, drop column if exists deleted_by;

delete from supabase_migrations.schema_migrations where version = '0163';

notify pgrst, 'reload schema';
commit;
