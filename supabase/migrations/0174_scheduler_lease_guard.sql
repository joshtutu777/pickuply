-- The service role received the table by default. It may claim a lease only through the
-- function, so two overlapping callers cannot update the row themselves.

revoke all on table public.scheduler_leases from public, anon, authenticated, service_role;
