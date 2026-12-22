-- Local Supabase only. Do not run this against the hosted project.

begin;

create extension if not exists pgtap with schema extensions;

set local search_path to public, extensions;

select plan(3);

select ok(
  public.contains_contact('2de4e680-59ef-4145-929c-d1e23b709df4/99afe0c5-6e72-4f93-9731-8266a9c05374.jpg'),
  'a generated photo path can look like a phone number'
);

select ok(
  pg_get_functiondef('public.register_message_file(uuid,text)'::regprocedure) not like '%contains_contact(clean_path)%',
  'file registration no longer treats a generated path as chat text'
);

select ok(
  pg_get_functiondef('public.register_message_file(uuid,text)'::regprocedure) like '%message_participant%',
  'file registration still requires a conversation participant'
);

select * from finish();
rollback;
