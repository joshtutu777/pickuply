# Deployment checklist

`https://pickuplyapp.com` is the live testing site. The Vercel project is `pickuply` under the `pickuply-app` team. Production is what that domain serves. Keep Stripe in test mode. Do not paste secret values into git.

When a feature needs a new variable, add the empty name to `.env.local.example`, give the owner a paste table (name, where the working value is, Production and Preview, server-only or public), and verify the feature on pickuplyapp.com after the owner saves it in Vercel. `vercel env ls` shows names only.

## Environment variables

Set these on the server. Do not put the values in git. `NEXT_PUBLIC_*` values are visible in the browser. Everything else must stay server-only.

| Name | Where |
| --- | --- |
| `NEXT_PUBLIC_APP_URL` | Public site URL, no trailing slash |
| `NEXT_PUBLIC_BETA_MODE` | Public. Set to `false` to hide the beta badge and Send Feedback. Any other value, including blank, stays on. Not the Stripe mode. |
| `NEXT_PUBLIC_APP_VERSION` | Public label stored with feedback. Defaults to `beta`. |
| `NEXT_PUBLIC_SUPABASE_URL` | Browser and server |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Browser and server |
| `SUPABASE_SERVICE_ROLE_KEY` | Server only. Required for checkout session recording, Stripe webhooks, captures, refunds, transfers, cron, and the STOP webhook. Checkout shows "Service role is not configured" when this is empty. |
| `STRIPE_SECRET_KEY` | Server only. Must be `sk_test_` until live mode is an explicit later decision. Live keys are refused. |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Browser. Use the test publishable key with the test secret. |
| `STRIPE_WEBHOOK_SECRET` | Server only. Stripe webhook signing secret. |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | Server only. |
| `STRIPE_CONNECT_CLIENT_ID` | Server only, if Connect onboarding needs it. |
| `CRON_SECRET` | Server only. Bearer token for `/api/cron/*`. |
| `TWILIO_ACCOUNT_SID` | Server only. |
| `TWILIO_AUTH_TOKEN` | Server only. Also verifies inbound STOP and HELP. |
| `TWILIO_FROM_NUMBER` | Server only. |
| `GOOGLE_PLACES_API_KEY` | Server only. |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | Browser map. Restrict it in Google Cloud to the Maps JavaScript API and to `pickuplyapp.com` and `www.pickuplyapp.com`. |
| `OPENROUTESERVICE_API_KEY` | Server only. Optional driving miles. |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | Browser push. |
| `VAPID_PRIVATE_KEY` | Server only. |
| `VAPID_SUBJECT` | Server only. |
| `DIGITALOCEAN_ACCESS_TOKEN` | Local release guard only. Read-only. Not a DigitalOcean app runtime key. |
| `DIGITALOCEAN_DEPLOY_TOKEN` | Local production deploy only. Separate from the read-only guard token. See `docs/DIGITALOCEAN_CREDENTIALS.md`. |
| `RESEND_API_KEY` | Server only, if email alerts are on. |
| `RESEND_FROM` | Server only, if email alerts are on. |

## Pricing release backup

The hosted SQL dump taken on 2026-10-25 was restored into the disposable local database `pickuply_backup_check` and checked there. It was not loaded back onto the hosted project.

That file is a schema and row dump. It does not contain storage file bytes, so photos and documents cannot be restored from it. It was taken with privileges omitted, so role grants and passwords are not in it. Restoring it onto the live database would also erase rows created after the dump. It is not the rollback for this release. Keep the file outside the git repo.

## Pricing release rollback

Redeploying the previous Vercel deployment restores the old application only. After migrations `0073` and `0074`, the database prices new offers as 15% taken out of the customer offer. The old application still treats the entered amount as driver earnings and adds a commission on top. Those two cannot run together.

If no offer or job price was written after `0073`, the database can be returned to the previous pricing functions and to `platform_bps` 1000 and `platform_min_cents` 1000, and the previous Vercel deployment can be restored. If any new price was stored, leave the new database in place and move the application forward to the matching commit. Do not restore the SQL dump onto the hosted database.

## Stripe

`lib/stripe.ts` throws unless `STRIPE_SECRET_KEY` starts with `sk_test_`. Do not switch to a live key for the first online test. Authorization is still manual capture. Capture, refunds, and transfers were not changed.

## Google Maps

This repo cannot see the Google Cloud console. Before launch, confirm the browser key allows `pickuplyapp.com` and `www.pickuplyapp.com`, and that Maps JavaScript and Places are enabled for the keys that need them. Keep `GOOGLE_PLACES_API_KEY` off the client.

## Phone protection secret

Restricted-phone records in `phone_restrictions` store an HMAC of the phone number, a category, an end date, and which secret produced the HMAC. They do not store the phone number. This section describes migration `0191`.

### What creates a restriction

A restriction is stored when an account is deleted, or when its phone is released through "No, start a new account", and one of these is active:

- An account suspension. Category `suspension`. It lasts until the suspension ends, or 3 years from deletion for an indefinite suspension.
- A disciplinary removal in `driver_disciplinary_removals`. Category `fraud`, `abuse`, `safety`, or `disciplinary`, with an end date at most 3 years away.

Declined applications, missing documents, unfinished onboarding, and voluntary deletion create no restriction. `drivers.status` is `removed` for both a decline and a removal, so the separate record is what counts.

- Admins use Disciplinary removal on the driver page (`remove_driver_for_cause`). The explanation is shown to the driver.
- The older `review_driver` call with `remove` still works. For a driver who was approved before, it records a `disciplinary` removal for 3 years. For a never-approved applicant it only closes the application.
- A never-approved applicant can get a restriction only when an admin explicitly chooses fraud, abuse, or safety.
- "Approved before" means an active status, a logged approval, having gone Online, or having had a job. A paused driver with no review history also counts.
- Reapplying, reopening, or a later decline does not clear a removal. Approving the driver again, or Lift restriction, ends it. Both are audited.
- Drivers removed before `0191` were classified from `audit_log`. Only a latest `remove` decision on a previously approved driver counts, for 3 years from that decision. Unknown history stays unrestricted.
- `admin_remove_customer` and `admin_release_account` refuse while a restriction is active. The admin has to lift it first.
- `0198` keeps an active restriction in force at booking. A disciplinary removal closes open offers, and `choose_offer`, admin assignment, reassignment, and replacement refuse restricted drivers. A driver cannot reopen a closed offer through the API.

### Where the secret lives

`phone_hmac_secret()` reads, in order:

1. The PostgreSQL setting `pickuply.phone_hmac_secret`, when present. An empty value means missing and does not fall through to Vault. SQL tests use this.
2. The Supabase Vault secret `phone_hmac_secret`. Production uses this. Leave the setting unset.

### First-time setup

This needs the owner's final production release authorization. No person sees or handles the secret.

1. Apply migrations `0190`–`0199` through the release procedure in `docs/MAINTENANCE_READINESS.md`. Confirm `select public.phone_protection_state();` returns `missing`.
2. Open `scripts/sql/configure-phone-hmac.sql` in the Supabase SQL editor as the database owner.
3. Replace the placeholder with who approved the setup and why, then run it.
4. Expect `configured = true`, `key_check_recorded = true`, `active_restrictions = 0`. 5. Run `select public.phone_protection_state();` and expect `ready`. `/admin/health` then shows "Phone protection: configured".

The database generates the secret and stores it in Vault. The script refuses the placeholder, a second run, and any active restriction. No Vercel or app environment variable is needed.

Check the state at any time without exposing the secret:

```sql
select public.phone_protection_state();
```

Local development uses the same Vault name. `scripts/set-local-phone-hmac.mjs` creates that row from the ignored `.local/phone-hmac-secret` file. `.env.local` and `.env.test.local` are not used for this secret.

### When the secret is missing or wrong

`phone_hmac_keys` holds a check value for each secret (an HMAC of a fixed string). Each restriction records which one made it. The state is `ready`, `missing`, or `mismatch`.

| Situation | Result |
| --- | --- |
| Secret missing, no active restrictions | Sign-up and ordinary deletion work. `/admin` shows "Phone protection secret is not configured". |
| Secret missing or wrong, active restrictions exist | Accounts created at or after the oldest unverifiable restriction cannot post requests or take jobs. Older accounts keep working. `/admin` shows a separate warning and `/admin/health` shows the counts. |
| A deletion must store a restriction and the state is not `ready` | That deletion stays pending with "Phone restriction is not ready". Other deletions in the batch continue. It finishes on a later run once the state is `ready`. |

Sign-in itself is never blocked. With no active restrictions, a new secret is accepted. `admin_phone_protection_ready()` still returns true or false for the older app.

### Backup

- Supabase physical backups and point-in-time recovery restored onto the same project keep Vault secrets.
- A logical `pg_dump` of `public` does not include Vault. It does include the restrictions and key checks, so restoring only that dump leaves the state `missing`. Encrypted Vault rows copied to another project cannot be read without the original project's root encryption key.
- Keep Supabase physical backups enabled and confirm they are current. Do not display, export, or copy the secret value. It never belongs in git, chat, tickets, screenshots, logs, or a file.
- Supabase documents a way to move the project's root encryption key for a migration to another project. Confirm that procedure with Supabase before relying on it, and treat that key like the secret itself.
- After any restore, run `select public.phone_protection_state();` before reopening sign-ups.

### Recovery

1. **Vault row lost, backup of the project available.** Restore a physical backup or point in time from before the loss. This also rolls back other data, so weigh that first.
2. **Moving to another project.** Follow Supabase's current procedure for transferring the root encryption key, then confirm the state is `ready`. A wrong value shows `mismatch`.
3. **Secret gone for good.** The phone numbers were never stored, so those restrictions cannot be rebuilt. Either wait for them to expire, which keeps newer accounts on hold, or have the owner decide in writing to give them up. In that case the database owner deletes only the rows returned by `public.unverifiable_phone_restrictions()`, writes an `audit_log` row with the count and the decision, and then runs first-time setup. Suspensions and removals on accounts that still exist are unaffected.

### Rotation

Rotate only when needed, because old restrictions depend on the old secret until they expire (up to 3 years). The previous secret is read from `pickuply.phone_hmac_secret_previous`, or from the Vault secret `phone_hmac_secret_previous` when the current secret comes from Vault. Use Vault in production. This block moves the old value and creates the new one inside the database:

```sql
do $$
declare
  current_id uuid;
  old_secret text;
begin
  if public.phone_protection_state() <> 'ready' then
    raise exception 'phone protection must be ready before rotation';
  end if;
  if exists (select 1 from vault.secrets where name = 'phone_hmac_secret_previous') then
    raise exception 'an earlier rotation is still in progress';
  end if;
  if exists (select 1 from public.phone_restrictions
             where key_check is null and (expires_at is null or expires_at > now())) then
    raise exception 'older restrictions have no key check; wait for them to expire';
  end if;
  select id, decrypted_secret into current_id, old_secret
  from vault.decrypted_secrets where name = 'phone_hmac_secret';
  perform vault.create_secret(old_secret, 'phone_hmac_secret_previous', 'previous phone hmac');
  perform vault.update_secret(current_id, encode(extensions.gen_random_bytes(32), 'hex'));
  perform public.record_phone_hmac_key(public.phone_hmac_secret());
  if public.phone_protection_state() <> 'ready' then
    raise exception 'rotation check failed';
  end if;
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (null, 'rotate_phone_hmac', 'phone_hmac_keys', null, '{"store": "vault"}');
end $$;
```

When every old restriction has expired, retire the previous secret:

```sql
do $$
declare
  old_check text := public.phone_hmac_key_check(public.phone_hmac_secret_previous());
begin
  if old_check is null then
    raise exception 'there is no previous secret';
  end if;
  if exists (select 1 from public.phone_restrictions
             where (key_check = old_check or key_check is null)
               and (expires_at is null or expires_at > now())) then
    raise exception 'active restrictions still need the previous secret';
  end if;
  delete from vault.secrets where name = 'phone_hmac_secret_previous';
  insert into public.audit_log (actor_id, action, target_type, target_id, data)
  values (null, 'retire_phone_hmac', 'phone_hmac_keys', null, '{"store": "vault"}');
end $$;
```

Removing it early turns the state into `mismatch`.

### Related retention

An expired restriction is deleted by the retention cleanup and does not become a permanent ban. Dispute photos and driver documents stay while a dispute is open and for 365 days after `resolved_at`. After that they follow the normal 90-day deletion rule.

## Admin recovery

Keep at least two active admin accounts. `/admin` warns when only one active admin remains. The last admin cannot be suspended, deleted, or demoted in the app.

If every admin sign-in is lost, open the Supabase SQL editor as the database owner and run `scripts/promote-admin.sql` after replacing the example phone with the confirmed phone of an existing profile. That script is not a migration and does not run by itself. Do not put a real phone number in git.

The notifications cron calls `process_due_deletions()` and `cleanup_account_retention()` after the existing suspension cleanup. Those functions are service-role only. This pass does not add a hosted cron job or change `vercel.json`. Production still needs the scheduler in `docs/SCHEDULER.md` before those cleanups run on a host.

## Announcements and the installed app

The notifications cron also calls `execute_due_announcements()`. That does not send a text or a push during this local pass. Push for an announcement is stored as accepted by the provider and `push_displayed` stays false. Real push still needs the VAPID keys. Real texting still needs Twilio, `sms_enabled`, and a checked hosted inbound STOP webhook. Do not turn those on from this pass. Quiet hours are 8:00 AM to 9:00 PM America/New_York. A text outside that window is deferred to the next 8:00 AM. Promotional text consent is stored on `notification_preferences.promotional_sms` and starts off.

The web app manifest uses `/app?source=pwa`. HTTPS is required for install and push on a phone. This local pass does not prove Android Chrome or iPhone Safari installation. Checkout already returns to `/jobs/{id}?paid=return` on this site. Connect onboarding returns to `/driver/earnings?connect=return`. If iPhone opens those in Safari, the person signs in again and the page is the job or earnings page.

## Scheduler

See `docs/SCHEDULER.md`. Paid bookings are not ready until pg_cron is activated or the project is on Vercel Pro.

## Legal

`/privacy` and `/terms` are the published policies. Effective date: December 29, 2026. Operator: Pickuply. Contact: info@pickuplyapp.com. A later legal review is optional and is not required before launch. `/terms/driver` is still a development placeholder and is not those policies.
