-- Removes only the release-guard probe. Stored conversation files stay in place.

drop function if exists public.message_file_path_ready();
