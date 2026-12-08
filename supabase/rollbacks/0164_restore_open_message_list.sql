-- Removes the admin conversation history list.
-- The open-message list and deleted-message audit stay as they are.
-- Do not apply this file to the hosted project unless the owner asks to roll 0164 back.

drop function if exists public.admin_conversation_history(boolean, text, text, text, integer, integer);
drop function if exists public.admin_conversation_history(boolean, text, text, text);
