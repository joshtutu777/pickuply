# Multi-market plan and checklist

Updated 2026-12-29. The multi-market infrastructure is in production at `215c847` on hosted schema `0189`. Georgia operates as before. Dallas is closed and locked. The seven amendments from the owner's approval are mandatory release acceptance criteria.

## Production release (2026-12-29)

| Item | Value |
| --- | --- |
| Approved candidate | `bdd0185983e6478ca3618cf9ccf7866eaf11dbab` |
| Final release | `215c847dd31d59fcb20648ae0332abebef8bd871`, the candidate plus the privacy policy update |
| Deployment | `d7c05aeb-a846-474a-9d87-3f68c16a9b69` on DigitalOcean app `89598ad1-65d8-47cf-8ace-3950e4ba3434`, active at `2026-12-29T05:39:11Z` |
| Hosted migrations | `0185_markets_foundation`, `0186_georgia_backfill`, `0187_job_market_and_isolation`, `0188_market_recruitment_and_admin`, `0189_market_time_zones`, applied once in one transaction at `2026-12-29T05:32:19Z`. History now has 187 rows |
| Rollback candidate | `a3d92a7c-afb8-4949-a942-90c5c1cc79ad` (`4f8fd279584d2efe22cff3cc6fed84c745dcea5a`), SUPERSEDED |
| Record commit | `0e0c43eedd4bcc448871397ee2371f4c830fd702`, accepted by `node scripts/release-guard.mjs --record` |
| Georgia | 952 ZIP codes, all three flags on, unlocked, 95 memberships, 109 jobs |
| Dallas | The approved 90 ZIP codes, all three flags off, activation lock on, no drivers or jobs |

`PAID_BOOKINGS_ENABLED` stayed `true` and all 29 environment settings are unchanged. Pricing, Stripe, DNS, Vercel, and scheduler settings were not changed. Automatic deploys stayed off.

### Preflight
Production matched the approved record at schema `0184`, and `0185`–`0189` were free. A fresh reconciliation matched the earlier counts exactly. No jobs, drivers, offers, payments, or audit entries had been added. The only recent writes were scheduler heartbeats, the 15-minute transfer job touching five waiting ledger rows, and one analytics visit. Credentials, the release lock, unit tests (747 passed, 1 skipped), typecheck, and the build all passed.

Managed Supabase backups could not be inspected because the Supabase CLI is not signed in. A logical backup of `public`, `auth`, and `supabase_migrations` was saved outside the repository at `%LOCALAPPDATA%\pickuply-backups\pickuply-prod-20261229T052709Z-pre-0185.dump` (SHA-256 `ca633fbb8a67442392dee27ae88e89ee882b0ceff92418da294f6e2d891afd3a`). A test restore into a disposable database matched all 97 public tables and 23,243 rows. It does not include storage files, Vault secrets, or cron definitions. Applying the migration to that copy first left every existing row and every driver's access unchanged.

### Migration result
Before and after fingerprints of all 97 existing public tables matched. The only differences were two expected `audit_log` rows (`legacy_market_transition`, `backfill_legacy_market`) and normal scheduler bookkeeping. Each of the 95 drivers kept the same browse results, feed, and eligibility: 431 browse pairs, 438 feed pairs, and 365 eligible pairs.

### Verification
- `/`, `/login`, `/request`, `/drive`, `/privacy`, and `/api/health` returned 200. The privacy page shows the new disclosure. In a mobile browser, a Georgia request advanced to pricing.
- ZIP lookup returned Georgia results and nothing for Dallas `75201`, for both requests and recruitment.
- Read-only database checks: the checkout gate allowed all 109 jobs, all 173 notification candidates for open jobs belonged to the job's market, and no driver could browse or work in Dallas. The admin summary functions returned the expected totals for an admin and refused a customer. Anonymous API calls could not read memberships, attribution, or clearances.
- Offers, payments, ledger, tips, refunds, payouts, consent, and SMS totals were unchanged, with no duplicate payments, transfers, tips, notifications, or texts. The two authorized payments and the one overdue payment are old test jobs with no Stripe payment.
- Both Twilio webhooks rejected unsigned, invalid, and localhost-signed requests. A correctly signed status callback with no message id returned 200 and wrote nothing. Both Stripe webhooks rejected unsigned requests.
- The three local browser tests passed again on the released code.

### Monitoring
Seven samples from `2026-12-29T05:39:26Z` to `06:09:37Z` were healthy. Business counts did not change, runtime logs had no errors, and every scheduled run succeeded: notifications and payment deadlines (7 each since the migration), payout recovery and watchdog (3 each), auto-complete, transfers, and payouts (2 each), plus the per-minute SMS job and the five-minute replacement authorization job.

### Limits
- No signed-in production session was available, so `/admin/markets`, the driver feed, and the application form were checked through the database and local browser tests.
- No real request, application, offer, payment, or text happened during monitoring. Flows that write data were proven by local tests and by inspecting the installed functions.
- Google street suggestions fell back to city and ZIP results. The request sent to Google is the same as before, and 79 searches between December 24 and this release led to no address selection, so this appears to predate the release.
- The daily `pickuply-funnel-retention` and `pickuply-cron-history` jobs did not fall inside the window.
- The browser check added nine anonymous `funnel_events` rows and a few page-load and rate-limit counts.

### Outstanding tasks
- **Database recovery and reproducibility.** `main` lacks 47 migration versions recorded in production: `0081`, `0089`–`0107`, `0109`–`0121`, `0124`–`0127`, and `0131`–`0140`. The earlier count of 46 left out `0127`, which has no name in the hosted history. Only 17 of these rows store their SQL. Recover and review the files, or adopt a reviewed baseline, so a database can be rebuilt from `main`. Until then, do not run `supabase db push` from `main`.
- **Security.** Replace `DIGITALOCEAN_DEPLOY_TOKEN` with a token limited to `app:read`, `app:update`, `regions:read`, `sizes:read`, and `actions:read`, then revoke the broader one. Steps are in `docs/DIGITALOCEAN_CREDENTIALS.md`.
- **Maintenance.** The malformed inbound webhook fix stays on `maintenance/inbound-webhook-validation` at `46a85658419113bf7ae7bf8a9f5f4f28236a09a3`.
- **Address search.** Investigate why production Google Places searches return no street suggestions.

## Milestones

Work moves forward on completed code and passing tests. The earlier 9–11 week estimate is not a schedule.

| Id | Milestone | Depends on | Needed for | Status |
| --- | --- | --- | --- | --- |
| M0 | Atlanta regression tests | None | Recruitment | Done. Written and passed before any behavior change |
| M1 | Additive schema, seeded flags, clearance gate (A1, A4) | M0 | Recruitment | Released |
| M2 | Reconciliation and Georgia backfill (A2) | M1, reconciliation | Recruitment | Done. Hosted counts reviewed |
| M3 | ZIP lookup, Places, mandatory `market_id` (A3) | M1, M2 | Recruitment | Released. Live Google Places verified |
| M4 | Isolation and per-market credentials (A2, A5) | M2, access check | Recruitment | Released |
| M5 | Market time zones and DST (A7) | M2 | Recruitment | Done for bookings, notices, and quiet hours |
| M6 | Shared website and market detection | M3 | Customer requests | Partly done. ZIP detection and closed-market messages exist. Landing copy is unchanged |
| M7 | Admin Markets section (A4, A5) | M1 | Recruitment | Released |
| M8 | Campaign market separate from delivery market | M1 | Paid advertising | Released for recruitment |
| M9 | Dallas seed and recruitment path | M3, M4, M5, M7 | Recruitment | Released. Flags off |
| M10 | Dallas customer requests | M6, M9, M11 readiness, driver coverage | Customer requests | Code path tested locally. Not opened |
| M11 | Paid Dallas bookings | M5, M9, recorded clearance | Paid bookings | Gate built and tested. Clearance and a Stripe test-mode run outstanding |
| M12 | DigitalOcean release, rollback, monitoring (A6) | Each release | Every release | Released 2026-12-29 |
| M13 | Wider boundary, more markets, extra reports | Stable paid Dallas | Later | Adding ZIPs by configuration works |

## Database design

All new tables have row level security. No API role, including `service_role`, can write them directly. Writes go through audited functions.

| Object | Purpose |
| --- | --- |
| `markets` | Time zone, three independent flags, activation lock, campaign tag, Places box, legacy transition state |
| `market_zips` | One market per ZIP, with centroid. 952 Georgia and 90 Dallas ZIPs |
| `market_settings` | Reserved. Every market uses `platform_settings` |
| `driver_markets` | Membership of one driver account in one market |
| `market_compliance_clearances` | Legal and insurance status, document references, reviewer, approval, expiry, revocation, notes. Newest row counts |
| `market_document_requirements` | Credentials a market requires |
| `driver_market_credentials` | Per-market review of a credential, pointing at the existing upload |
| `driver_market_history` | Approval and credential history |
| `jobs.market_id`, `jobs.market_review_needed` | Market from the pickup ZIP. Null only for unresolved history |
| `drivers.home_market_id`, `drivers.location_review_needed` | Home market and review flag |
| `campaign_market_id` on `lead_visits` and `job_attribution` | Market of a tagged campaign |
| `driver_attribution` | Campaign that led to a driver application |
| `ga_zip_centroids`, `zones` | Unchanged, for the current production app |

### Migrations

| File | Contents |
| --- | --- |
| `0185_markets_foundation.sql` | Tables, seed, clearance gate, audited Georgia transition |
| `0186_georgia_backfill.sql` | Fills only the new columns and adds Georgia memberships |
| `0187_job_market_and_isolation.sql` | Job market trigger, membership sync, access check, isolation |
| `0188_market_recruitment_and_admin.sql` | Recruitment by market, admin functions, and attribution |
| `0189_market_time_zones.sql` | Scheduling, date groups, and labels by market |

Production applies all five in one transaction, in order. `0187`–`0189` edit installed functions and stop if the expected text is missing. `0185` was free on every branch when checked. Check again before release.

## Acceptance criteria

### A1. Georgia activation flags
Georgia is seeded with all three flags on and Dallas with all three off. `newBookingChargeDecision` checks `PAID_BOOKINGS_ENABLED` first, and an unknown market answer blocks. Tests: `0185_markets_foundation`, `lib/markets/rules.test.ts`. After a hosted migration, run `scripts/sql/market-verify.sql` before deploying.

### A2. Existing driver access
`scripts/sql/market-reconciliation.sql` reports counts by status, ZIP quality, and eligibility. Every existing driver gets a Georgia membership with status `follows_account`, which adds no privileges. Account, document, payment, and coverage checks still run. Missing or unknown ZIPs stay as they are and are flagged. `0187` catches records created after `0186` and aborts before isolation if any existing driver would lose Georgia access. Tests: `0186_georgia_backfill`.

### A3. Mandatory market on new jobs
The `jobs_b_market` trigger derives `market_id` on every insert. `create_customer_request` is the only creation function in the database, and there is no separate admin creation path. The server action `checkRequestMarket` applies the same rules first. A saved market cannot change. Unresolved historical jobs keep their earlier access and can be paid and completed. Tests: `0185`, `0186`, `0187`, `rules.test.ts`, `e2e-local/markets.spec.ts`.

### A4. Legal and insurance clearance
A trigger on `markets` refuses to turn on paid bookings without current clearance. `market_accepts_paid_bookings` is checked again at each new assignment and checkout, so expiry takes effect immediately. Approval needs both document references and review notes. Only a real admin can record it, and each change goes to `audit_log`. The record documents an outside review. It does not perform one.

Georgia continues under `legacy_compliance_exempt`, recorded in `audit_log` as `legacy_market_transition`. No clearance was created for Georgia. `end_legacy_market_transition` works only after real clearance exists, is audited, and cannot be undone. No other market can hold the exemption. Tests: `0185`, `0187`.

### A5. Per-market driver credentials
Dallas requires reviewed license, insurance, and vehicle. Admins can add permits. Any issuing state is accepted. Insurance needs confirmation of commercial delivery and area coverage. A missing, expired, rejected, or replaced credential stops new work in that market only. Georgia keeps its existing document rules. Extra permits are recorded by reference, with no separate upload. Tests: `0187`, `markets.spec.ts`.

### A6. DigitalOcean release workflow
The branch includes the unchanged DigitalOcean credential workflow. The only release tooling change registers `0185`–`0189` in the release guard and deploy command. See the release procedure below.

### A7. Daylight saving time
The 2026 tests remain. Tests cover 2026-03-08, 2026-11-01, 2027-03-14, and 2027-11-07 in both zones: quiet hours, scheduling, Today/Tomorrow, booking dates, timestamps, payment deadlines, skipped and repeated times, UTC conversion, and fixed-length deadlines. Skipped times are refused and repeated times use the later occurrence. Tests: `lib/time/zone.test.ts`, `0189_market_time_zones`.

From `0197`, admin SMS campaigns follow recipients' time zones. Still on Eastern time: the announcement scheduler input, admin reports and reminder panels, earnings and payout dates, account restriction dates, and the account-level `document_is_current` check.

## Admin interface

- `/admin/markets`: totals per market, drivers waiting, recruitment totals, three activation switches or the locked notice, clearance status, recording, revocation, history, ending the Georgia transition, extra credentials, adding ZIPs, and locations to review.
- `/admin/drivers/[id]`: membership and credential review per market, with history.
- `/driver/profile`: memberships and requests to join another market. Hidden while only Georgia applies.

## Dallas boundary

`scripts/validate-dallas-zips.mjs` uses Census 2020 ZCTA county overlap and internal points with GeoNames place names. A ZIP qualifies when most of its land is in Dallas County, or when it is a named close-in city in a neighboring county within 30 miles of downtown. Evidence for all 90 ZIPs and the exclusions is in `docs/dallas-zip-validation.json`. Fort Worth, Arlington, Plano, and Frisco can be added later from `/admin/markets`.

## Recruitment attribution (M8)

The existing UTM and Meta fields had no link to a market or to a driver application. Hosted campaigns put a numeric Meta id in `utm_campaign`, so the id alone cannot say which market a campaign is for.

- Link Dallas ads to the same home page: `https://pickuplyapp.com/?utm_source=facebook&utm_medium=paid&utm_campaign=dfw_{{campaign.id}}&campaign_id={{campaign.id}}&adset_id={{adset.id}}&ad_id={{ad.id}}`. Use `ga_` for Georgia campaigns that should be counted. Keep `utm_campaign` to letters, digits, `_`, and `-`, at most 40 characters.
- `lead_visits.campaign_market_id` is set from that prefix, and `job_attribution` copies it. The stored UTM and Meta values are unchanged. Untagged campaigns have no campaign market.
- `driver_attribution` copies the campaign onto a new application when the visitor allowed optional cookies and applied in the same browser session. Only admins can read it.
- `/admin/markets` shows the last 30 days per market: tagged page loads and visits, and applications and approvals by the market the driver applied in. Total applications and approvals include people who declined cookies.
- `/drive` does not record visits. Adding it would mix driver traffic into the customer funnel, so ads should land on `/`.
- The privacy policy effective December 29, 2026 discloses this. `lib/legal/privacy.ts` lists the fields saved with an application, the purpose, and the consent controls. Rejecting cookies later does not delete a saved `driver_attribution` row, so deletion requests are handled by support. Tracking and consent defaults did not change.

## Activation lock

`markets.activation_locked` defaults to true, and a check constraint keeps all three flags off while it is set. Georgia is unlocked. No API role can remove the lock, and `/admin/markets` hides the switches for a locked market. Only the database owner can run `select public.set_market_activation_lock('dallas-fort-worth', false, '<who approved and why>');`, which is audited and leaves every flag off. Locking again turns all three off.

## Isolated local testing

The shared local database `supabase_db_pickuply` holds an early draft of `0185`–`0189` with no history rows, because development drafts were piped into `psql`. It was left untouched. Do not mark those versions applied there.

`main` lacks 47 of the migrations applied to production, so `scripts/isolated-db.mjs` starts a separate stack (`pickuply-markets`, API port 55321, app port 3011) from `supabase/baseline/0184_schema.sql`. Of 3,120 schema objects compared with the hosted database, the only differences were five functions whose one-off record ids were replaced and three equivalent constraint spellings. The Supabase CLI applies and records each later migration. The app started this way gets no hosted or paid credentials.

```
node scripts/isolated-db.mjs start --through 0184
node scripts/isolated-db.mjs rehearse
node scripts/isolated-db.mjs reset
node scripts/isolated-db.mjs test
node scripts/isolated-db.mjs seed
node scripts/isolated-db.mjs e2e market
node scripts/isolated-db.mjs e2e market-compat --app <checkout of the production commit>
node scripts/isolated-db.mjs destroy
```

## Hosted reconciliation (2026-12-28, read-only)

| Measure | Real | Test | Total |
| --- | --- | --- | --- |
| Jobs, all with a valid Georgia pickup ZIP | 63 | 46 | 109 |
| Drivers | 86 | 9 | 95 |
| Drivers with a valid home ZIP | 86 | 2 | 88 |
| Drivers with a missing home ZIP | 0 | 7 | 7 |
| Can browse jobs | 84 | 9 | 93 |
| Can offer and accept bookings | 82 | 6 | 88 |
| Of those, online now | 69 | 3 | 72 |
| Expected Georgia memberships | 86 | 9 | 95 |

Real drivers: 82 active in good standing, 1 active but deleted, 1 active and suspended, 2 pending review. Test drivers: 6 active, 1 applied, 1 paused, 1 pending review. There were no missing or unsupported pickup or drop-off ZIPs, no unsupported home ZIPs, and no Texas-range ZIPs. No driver's access is expected to change. The 7 test drivers without a ZIP keep their access and are flagged for review.

## Test results (2026-12-28)

- [x] Atlanta regression: 17 passed before and after the migrations.
- [x] New SQL tests: 286 passed (`0185` 79, `0186` 35, `0187` 79, `0188` 25, `0189` 68).
- [x] Existing SQL suite: 67 files, 981 assertions passed, identical results on `0184` and `0189`. This covers payments, capture, refunds, tips, transfers, payouts, messages, and support.
- [x] Rehearsal on a populated `0184` database: records and access unchanged, backfill repeatable, failed migration atomic, recovery works, repeated runs refused, rollback and reapply work, and the single hosted transaction works.
- [x] Unit tests: 747 passed, 1 skipped.
- [x] Typecheck and production build passed.
- [x] Browser tests: `e2e-local/markets.spec.ts` (2) and `e2e-local/market-compat.spec.ts` (1) passed. The compatibility test also passed with production commit `4f8fd27` against the migrated database.
- [x] Hosted reconciliation reviewed.
- [x] Live Google Places: 13 addresses across the Dallas area resolved to Dallas ZIPs. Dallas, Georgia resolved to `30132` in Georgia. Unsupported Texas ZIPs were refused. Manual ZIP entry still works.
- [ ] Stripe test-mode checkout for a Dallas booking.
- [ ] Independent Texas legal, regulatory, and insurance review.

The Dallas search box includes parts of Plano and Arlington. A Google match there now says the area is not served. While more than one market is searchable, a bare five-digit ZIP is answered from `market_zips`.

### Older SQL failures

21 files failed on the shared database. Five needed missing local setup and now pass: `0018` (proof rules), `0043` (zone centers), `0166` and `0167` (synthetic payouts), and `historical_allocation` (its local-only function). The other 16:

| Files | Area | Cause |
| --- | --- | --- |
| `0006`, `0029`, `0076`, `0081` | Discovery, offers | Expect quotes to wait for an admin price. `0149` opens quotes to driver offers |
| `0010` | Payments | Expects the old card-processing fee and direct claiming. The 5% service fee and customer-chosen offers replaced them |
| `0013` | Permissions | 40 checks pass once fixtures have an email. The last names old function signatures. The current functions keep the same checks |
| `0128` | Registration | Fixtures lack the required email. All 19 pass with one |
| `0014` | Notifications | Expects the October SMS disclosure version |
| `0046`, `0072` | Eligibility | Expect expired documents to block Online. The spec now says they do not |
| `0052` | Privacy | Expects no description in the feed. `0161` added redacted listing text |
| `0054` | Offers | Expects offers to expire. They no longer do |
| `0075` | Accounts | Emails are now stored in lowercase |
| `0082`, `0083` | Delivery | Expect the 10-minute pickup review removed in `0157`. A real problem report still marks the job disputed and stops it |
| `0080` | Notifications | Real gap: a test driver's application no longer notifies a test admin. Real admins are still protected and real applications are unaffected |

None involves market isolation. `0010`, `0029`, and `0076` also needed an email in their fixtures.

## Release procedure (M12)

This procedure was completed on 2026-12-29. The rollback steps below still apply.

Each step that touches production needs the owner's explicit approval. Choose a quiet time. The migration briefly locks `jobs`, `drivers`, `lead_visits`, and `job_attribution`.

### Before migrating
1. Fetch `origin/main` and merge it into `feat/multi-market` if it moved. Confirm `0185`–`0189` are free. Rerun the tests if anything changed.
2. With approval, fast-forward `main` to the candidate and push it. The guard and deploy command require `main`. Automatic deploys must be off.
3. From a clean `main` checkout, run `npm run preflight` and `node scripts/digitalocean-credentials.mjs`. Stop if either fails.
4. Run `node scripts/release-guard.mjs`. The only refusals should be the five unapplied migrations `0185`–`0189`. Stop on any other refusal.
5. Run `npm run test:unit`, `npm run typecheck`, and `npm run build`.
6. Run `node scripts/hosted-market-check.mjs reconciliation` and review changes. Run `node scripts/hosted-market-check.mjs monitor` and keep that baseline. Confirm a recent database backup exists.

### Migration sequence
7. `node scripts/apply-market-migrations.mjs` prints the plan. With approval, run `node scripts/apply-market-migrations.mjs --confirm-sha <commit>`. In one transaction it requires schema `0184`, applies `0185`, `0186`, `0187`, `0188`, and `0189` in order, records each in `supabase_migrations.schema_migrations`, runs the checks in `scripts/sql/market-verify.sql`, and confirms existing values are unchanged. Any error undoes all five. After a lock timeout, wait and run it again.
8. Run `node scripts/hosted-market-check.mjs verify`. Expect `georgia|t|t|t|f|952|...` and `dallas-fort-worth|f|f|f|t|90|0|0`.

### Deployment sequence
9. Run `node scripts/release-guard.mjs`. It must pass. The guard and the deploy command both require all five migrations and a passing `market-verify.sql`.
10. Run `node scripts/release-deploy.mjs --confirm-sha <commit> --confirm-deployment a3d92a7c-afb8-4949-a942-90c5c1cc79ad`.
11. Monitor for 30 minutes. Then update only `scripts/approved-release.json` and run `node scripts/release-guard.mjs --record`.
12. Dallas stays locked. Opening recruitment needs separate approval.

### 30-minute monitoring checklist
At 0, 5, 10, 15, 20, 25, and 30 minutes:
- [ ] `/api/health` and `/` return 200, and the deployment is ACTIVE.
- [ ] `node scripts/hosted-market-check.mjs verify` passes with Georgia all on and Dallas all off and locked.
- [ ] `node scripts/hosted-market-check.mjs monitor`: no failed cron job, no new failed texts, no stuck payout claims, and payment, transfer, and payout counts move only with real activity.
- [ ] DigitalOcean runtime logs show no new 5xx, database, or permission errors.

Once after the deploy:
- [ ] `/admin/markets` shows Georgia on and Dallas locked.
- [ ] `/admin/requests`, `/admin/drivers`, `/admin/payments`, `/admin/payouts`, `/admin/support`, and `/admin/health` load.
- [ ] `/request` suggests a Georgia address, and a test driver sees the Georgia feed.

### Rollback
Roll back if Georgia requests, the feed, offers, checkout, or scheduled jobs fail, or if `verify` fails.

1. **App.** In the DigitalOcean control panel, open app `89598ad1-65d8-47cf-8ace-3950e4ba3434`, go to Activity, choose Rollback on deployment `a3d92a7c-afb8-4949-a942-90c5c1cc79ad` (`4f8fd27`), and confirm it. Leave the schema in place. That app was tested against it.
2. Confirm health and rerun `monitor`. If `approved-release.json` was already updated, record the rolled-back deployment.
3. **Schema, only if the owner asks.** With the previous app serving, run `supabase/rollbacks/0185_remove_multi_market.sql` in one transaction (`psql -1 -v ON_ERROR_STOP=1`). It restores the 34 changed functions, removes the new objects and history rows, and keeps existing records. It refuses if any record outside Georgia or any clearance exists. It also removes saved `driver_attribution` rows.
4. Before any later redeploy, bring `main` in line with the rolled-back code through a reviewed revert.

If Dallas recruitment has opened by then, first run `select public.set_market_activation_lock('dallas-fort-worth', true, '<reason>');` and keep the schema. The older app cannot serve Dallas applicants, and the database keeps them out of Georgia jobs.

Once `0193` is live, follow `docs/MAINTENANCE_READINESS.md` for launch stages and Dallas recruitment.

## Before paid Dallas bookings
Independent review should cover Texas entity registration, sales tax, TxDMV household-goods and motor-carrier rules, any delivery-network rules, city permits, and commercial auto and cargo insurance. Also confirm enough approved drivers, run a Stripe test-mode Dallas booking, and decide whether admin SMS campaigns need market targeting and Central time.
