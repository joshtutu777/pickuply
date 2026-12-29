-- One-time setup of the phone protection secret. This is not a migration.
-- Run as the database owner in the Supabase SQL editor after migration 0191.
-- See "Phone protection secret" in docs/DEPLOYMENT.md.
--
-- Replace the placeholder with who approved this and why (10 to 300 characters).
-- The reason is saved in audit_log. Do not put a secret in it.
--
-- public.configure_phone_hmac (migration 0191, owner only) does the work in this
-- one statement, so any error changes nothing. It:
--   refuses the placeholder, an existing phone_hmac_secret, a session setting
--     pickuply.phone_hmac_secret, and any active phone restriction;
--   generates 32 random bytes with extensions.gen_random_bytes;
--   stores them with vault.create_secret under the name phone_hmac_secret;
--   records a non-reversible key check and an audit row.
-- The output is two booleans and a count. The secret is never returned.

select configured, key_check_recorded, active_restrictions
from public.configure_phone_hmac('REPLACE_THIS_WITH_YOUR_REASON');
