-- Restores the previous conversation-file registration check.
-- This does not delete stored files or message rows.

create or replace function public.register_message_file(target_thread uuid, storage_path text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  message_id uuid;
  clean_path text := btrim(coalesce(storage_path, ''));
  object_size bigint;
  object_type text;
  support_admin boolean;
begin
  if uid is null or not public.message_participant(target_thread) then
    raise exception 'you cannot add a file here';
  end if;
  select threads.kind = 'support' and public.is_admin()
    into support_admin
  from public.message_threads threads
  where threads.id = target_thread;
  if public.contains_contact(clean_path) and not coalesce(support_admin, false) then
    raise exception 'For your safety, contact details can''t be shared in chat';
  end if;
  if clean_path !~ ('^' || target_thread::text || '/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp|pdf)$') then
    raise exception 'choose a photo or PDF';
  end if;
  select
    nullif(objects.metadata->>'size', '')::bigint,
    lower(coalesce(objects.metadata->>'mimetype', ''))
  into object_size, object_type
  from storage.objects
  where objects.bucket_id = 'message-files'
    and objects.name = clean_path;
  if object_size is null or object_size < 1 or object_size > 5000000 then
    raise exception 'choose a photo or PDF under 5 MB';
  end if;
  if object_type <> '' and object_type not in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') then
    raise exception 'choose a photo or PDF';
  end if;
  perform public.post_message(target_thread, 'Sent a file.');
  select messages.id into message_id
  from public.messages
  where messages.thread_id = target_thread and messages.sender_id = uid
  order by messages.created_at desc
  limit 1;
  insert into public.message_attachments (thread_id, message_id, storage_path, created_by)
  values (target_thread, message_id, clean_path, uid);
end;
$$;

revoke all on function public.register_message_file(uuid, text) from public, anon, service_role;
grant execute on function public.register_message_file(uuid, text) to authenticated;
