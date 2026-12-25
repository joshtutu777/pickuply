# Pickuply scheduler

Production is the DigitalOcean app `89598ad1-65d8-47cf-8ace-3950e4ba3434`. The live deployment is `2b0e6c5a-da9e-4fdd-a92a-5c40a85c8f89`, source commit `9c5e4efc8f308afefc81f68ecafba9e9bc3f1950`. `pickuplyapp.com` is the primary domain on that app. Vercel is retained only for rollback. This note does not change schedulers.

## DigitalOcean

DigitalOcean serves production. A release deploys the approved commit to that app after the owner approves it. The release guard reads the active deployment and source commit. It does not deploy.

Every route below stays in the app and requires `Authorization: Bearer <CRON_SECRET>`. A missing or wrong secret returns 401. The routes use the Supabase service role on the server. They do not change the price, the fee math, or who gets paid.

## Vercel

Vercel is retained only for rollback. The jobs below are the retained Vercel schedules. This note does not change them.

| Path | Schedule | Purpose | If it stops |
| --- | --- | --- | --- |
| `/api/cron/sms` | `* * * * *` | Sends due texts | Due texts wait for the next minute. |
| `/api/cron/replacement-authorization` | `*/5 * * * *` | Replaces an authorization when the accepted amount changes | A changed total can keep the old hold until the next run. |

## Hosted database

`pg_cron`, `pg_net`, and `supabase_vault` are enabled on the hosted project. The bearer token is the server secret `CRON_SECRET`. The same value is in Vault as `pickuply_cron_secret`. The site URL is in Vault as `pickuply_app_url` (`https://pickuplyapp.com`). Neither value is stored in `cron.job` or in a database setting. Each HTTP job reads Vault when it fires.

Do not put the secret in a migration file, and do not run `alter database ... set app.cron_secret`.

| Job name | Schedule | What it runs |
| --- | --- | --- |
| `pickuply-notifications` | `*/5 * * * *` | `/api/cron/notifications` |
| `pickuply-funnel-retention` | `0 4 * * *` | `/api/cron/funnel-retention` |
| `pickuply-payment-deadlines` | `*/5 * * * *` | `/api/cron/payment-deadlines` |
| `pickuply-auto-complete` | `*/15 * * * *` | `/api/cron/auto-complete` |
| `pickuply-transfers` | `*/15 * * * *` | `/api/cron/transfers` |
| `pickuply-payouts` | `*/15 * * * *` | `/api/cron/payouts` |
| `pickuply-payout-recovery` | `8,23,38,53 * * * *` | `/api/cron/payout-recovery` |
| `pickuply-payout-watchdog` | `3,18,33,48 * * * *` | `payout_watchdog()` in the database. It does not call the app. |
| `pickuply-cron-history` | `15 7 * * *` | Deletes `cron.job_run_details` rows whose end time is older than 30 days. A running row has no end time, so it stays. |

Notifications and funnel cleanup run from the database only. Payment deadlines, delivery capture, driver transfers, bank payouts, and payout recovery were already database jobs and were not changed. The history job does not run at the moment it is scheduled; its first delete is the next 7:15 UTC.

Capture, transfer, payout, replacement authorization, and payment-deadline cancellation keep their own idempotency keys.

To turn a database job off: `select cron.unschedule('pickuply-payment-deadlines');` and the same for the other names in the table.
