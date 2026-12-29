# Privacy and recruitment readiness release

Prepared December 29, 2026 on `maintenance/privacy-and-recruitment-readiness`, from `main` at `b866b5c`. Released to production the same day at `ea271eb` on hosted schema `0199`, and accepted by the owner. Georgia operates as before. Dallas remains locked in production.

## Status at a glance

1. **Released and accepted:** migrations `0190`–`0199` and the app changes in sections 1–5. Results are below. Section 8 is kept as a record and must not be run again.
2. **Awaiting review and publication:** the Customer Terms and Driver Terms drafts and the service fee refund recommendation (section 3).
3. **Awaiting separate activation approval:** Dallas recruitment (section 11).
4. **Required before Dallas driver approval, customer requests, and paid bookings:** see section 12.

## Production release (2026-12-29)

| Item | Value |
| --- | --- |
| Previous production | `215c847` on deployment `fb1aaf95-945c-4305-9aac-769bc07e36ab`, schema `0189` |
| Approved candidate | `4f649417935a25e66950941c35a629134445213d` |
| Final release | `ea271ebe8e31a0ec3be78f3ddfaef24110ac468c`, the candidate with only the Customer Terms date changed to December 29, 2026 |
| Deployment | `f432295c-47d6-4433-891b-2d401975c1a6` on DigitalOcean app `89598ad1-65d8-47cf-8ace-3950e4ba3434`, active at `2026-12-29T19:16:58Z` |
| Hosted migrations | `0190`–`0199`, applied once in one transaction at `2026-12-29T18:54:03Z`. History now has 197 rows. Combined SHA-256 `36d76c6673ee9dcd9e34b66afc05e32a695ae93d807c06e7e6cc5148e6a209c3` |
| Assignment hold | `18:54:03Z` to `19:19:26Z` |
| Phone protection | `phone_hmac_secret` generated in Supabase Vault at `19:19:48Z`. State `ready`, no stored restrictions |
| Record commit | `78cf0454dad941896cc7ade14cfbb66545807059`, accepted by `node scripts/release-guard.mjs --record` |
| Recovery | Keep schema `0199` and follow section 9. No rollback to `fb1aaf95` |
| Georgia | All three flags on, unlocked |
| Dallas | All three flags off, activation lock on, no drivers or jobs |

`PAID_BOOKINGS_ENABLED` stayed `true` and all 29 environment settings are unchanged. Credentials, pricing, commission, and financial records were not changed. Automatic deploys stayed off. No draft terms were published and no test texts or payments were made.

### Preflight, backup, and evidence
Preflight, 886 unit tests (1 skipped), typecheck, and the production build passed. The release guard refused only the ten unapplied migrations beforehand and passed afterward. There were no active real bookings and the hold started off.

A logical backup was saved outside the repository at `%LOCALAPPDATA%\pickuply-backups\pickuply-prod-20261229T184629Z-pre-0190.dump` (SHA-256 `74bca177744e14723a30e1ec9821ef5ac12ec56805bf5d3c98dbbfab4d79b11c`). A test restore matched all 106 tables and 24,602 rows apart from scheduler timestamps, and the migration succeeded on that copy. The backup excludes storage files, Vault secrets, and cron definitions.

The incident assessment, fresh database evidence, and DigitalOcean deployment history and logs are in `C:\Users\Josh\pickuply-evidence\2026-12-29-pre-release-183824Z`, outside Git.

The migration locked every public table before checking for active bookings, added the hold in the same transaction, and confirmed that existing rows, driver access, Georgia coverage, and pricing were unchanged.

### Verification
Production checks were read-only queries run as each user. Checks that write data ran on a disposable restored copy.

- Customer contact, admin notes, and Stripe ids were hidden from drivers on all 30 assigned jobs checked. After 24 hours, drivers saw no addresses, photos, or conversations on 12 real and 11 test jobs. All 7 active test jobs returned delivery details.
- Customers and admins kept access. Drivers kept history, proof records, 22 earnings entries, 10 payouts, and 1 paid tip.
- Georgia signup and coverage work, and all 89 saved coverage preferences are unchanged. The checkout check allowed all 110 jobs. The service fee is 5% and commission is 15%.
- Google Places street suggestions worked. `driver-terms-v2` is live and v3 is a draft.
- Phone protection setup returned `true, true, 0`. On the copy, a decline created no restriction and a disciplinary restriction survived a status change and deletion.
- All six SMS opt-outs were carried over and are enforced. The dry run read 3,917 Twilio messages and 27 stored inbound texts and found no new opt-outs. The 354 older waiting messages were left untouched.
- All 13 browser tests passed on the candidate before the date change. A rerun during monitoring was cut short by low memory on the test computer. Two tests passed and no assertion showed a product defect.

### Monitoring
Seven samples from `19:20Z` to `19:50Z` were healthy, with no errors in the runtime logs. All 43 database scheduler runs succeeded. Two scheduler calls had timed out at `18:55Z` during the migration. Payment, transfer, payout, and refund totals did not change. 96 of 106 tables were unchanged, and the rest reflected expected audit entries, scheduler activity, analytics, and one routine offer reminder. One sample missed a deployment lookup on the monitoring computer while the site stayed healthy.

### Limits
- No signed-in production session was available, so signed-in screens were checked through the database and local tests.
- No real bookings, payments, or Stripe webhooks happened during monitoring.
- Supabase gateway logs and managed backups could not be checked because the stored access token was rejected. The owner was asked to export the logs and confirm the backups.
- A search for a Dallas street address can suggest a similarly named Georgia street.

## 1. Customer privacy

| Finding | Remediation | Migration |
| --- | --- | --- |
| An assigned driver could read the whole `job_private` row, including customer phone and email, with no time limit | Only the customer and admins read `job_private`. The assigned driver gets operational fields from `driver_job_details()` | `0190` |
| An assigned driver could read the whole `jobs` row: notes, admin note, store order number, listing link, description, Stripe id | Drivers cannot read `jobs`. `driver_jobs()` returns a fixed list of fields, so a column added later stays private | `0196` |
| Drivers could read the customer's Stripe ids on tips | Drivers cannot read `job_tips`. `driver_job_tips()` returns amount, status, date, and refunded amount | `0196` |
| `/jobs/[id]` loaded and could display contact data to the assigned driver | The server checks ownership or admin status before requesting private fields and sends drivers to `/driver/jobs/[id]`. Driver pages copy only approved fields (`lib/jobs/contact-access.ts`) | app |
| Driver access to addresses never ended | Access ends 24 hours after completion. A dispute starts the same clock and cannot extend or reopen it | `0190` |
| Job photos and their stored files stayed readable forever | Same 24-hour limit in the table and in storage. A driver sees only their own report photos | `0196` |
| Job conversations, which can hold addresses and photos, stayed readable forever | Same 24-hour limit for the driver, including attachments. Support conversations are unaffected | `0196` |
| Contact typed into addresses, names, or notes reached drivers | Common phone and email formats in those fields are hidden, as a second layer | `0190` |
| Drivers could read event payloads with payment ids and internal reasons | Drivers read plain status history. `driver_job_timeline()` returns type, time, and status only | `0190` |
| Drivers could read the customer's written complaint | Drivers read only their own reports | `0190` |
| Reviews and inbox labels could carry contact details | Reviews are filtered. Driver inbox labels use the redacted description | `0190` |
| Signed-in users could rewrite their own phone, account age, and hold fields through the API | A trigger refuses direct edits of those fields | `0190` |
| Anyone could call `backfill_profile_names()` | Access revoked | `0190` |
| Drivers could write their own terms acceptance through the API | Only the acceptance functions can write it | `0192` |
| Suspended accounts could still receive job texts and the older feed | Suspension is checked there too | `0194` |
| Admin release or removal of an account could clear a phone restriction | Refused until the restriction is lifted | `0191` |
| A restricted driver could still be booked through an earlier offer, admin assignment, or replacement | Those paths refuse restricted drivers | `0198` |
| SMS opt-outs were held in separate places. Replacement notices, admin replies after earlier opt-outs, and queued texts could bypass them, and Twilio's refusals were not recorded | One record per number, checked in the database and again before every send | `0199` |
| A replayed START webhook could undo a later STOP | Consent changes only when a new inbound message is saved | `0199` |
| `finish_sms_provider` always failed, so admin and campaign delivery results were never saved | The ambiguous column is qualified | `0199` |

After expiry the driver keeps job history, status, dates, earnings, tips, payouts, the type and time of each proof photo (`driver_job_evidence()`), their own reports and report photos, and support. The job page links to support for anything else. No stored record or financial transaction is changed.

### Historical exposure review (read-only)

A separate confidential assessment for counsel, `docs/legal/PRIVACY_INCIDENT_ASSESSMENT.md`, was left out of Git. The evidence and its hashes are in `C:\Users\Josh\pickuply-evidence\2026-12-29-contact-exposure`.

- 21 real jobs have had an assigned driver since November 12, involving 17 customers and 12 drivers across 24 assignment periods. Each record held a phone number and an email address.
- 12 jobs (11 completed, 1 disputed) still granted access at capture. They involve 11 customers and 7 drivers, counting one replaced driver.
- 8 jobs were cancelled after an assignment. They involve 8 customers and 7 drivers. Access lasted from 4 minutes to about 4 days. 3 had payment authorized.
- 1 more job was assigned and released unpaid on December 24 and is open again.
- The earlier summary said the access note containing contact details was on a job that was never assigned. That was wrong. The job was assigned for about 2 hours.

**Whether any driver obtained contact data cannot be determined from the records reviewed.** Reads are not logged, and query statistics since December 4 carry no user identity. No customer phone or email was found by automated screening of messages, texts, or alerts to drivers. This is neither evidence that access occurred nor evidence that it did not. Supabase gateway logs expire quickly and should be exported promptly.

### Remaining limits
- Before booking, eligible drivers still see the filtered description and notes in the feed.
- The tip alert includes the customer's first name.
- The contact filter catches common formats only.
- Address access starts at assignment, before payment.
- A photo link issued just before expiry works for up to 5 minutes.
- Reads are not logged.

### Authorization checks

Each row is checked in the database (`0190`, `0196`), through the REST and storage APIs with that person's own token, and through the app routes, including the server-rendered payload.

| Who | Phone, email, notes, admin note, order number, Stripe ids | Addresses, photos, conversation | History, earnings, tips, support |
| --- | --- | --- | --- |
| Unassigned driver | Denied | Denied | Denied |
| Assigned driver, active booking | Denied | Allowed | Allowed |
| Assigned driver, just after completion | Denied | Allowed, with expiry shown | Allowed |
| Assigned driver, over 24 hours after completion | Denied | Denied | Allowed, with proof record |
| Driver in a dispute | Denied | First 24 hours only | Allowed |
| Unrelated customer | Denied | Denied | Denied |
| Authorized customer | Allowed | Allowed | Allowed |
| Authorized administrator | Allowed | Allowed | Allowed |
| Signed-out visitor | Denied | Denied | Denied |

## 2. Phone protection

`0191` separates declined applications from disciplinary removal. Declines, missing documents, unfinished onboarding, and voluntary deletion create no restriction. Suspensions and disciplinary removals do, with a category, reason, end date, and audit record. Admins use the Disciplinary removal section on the driver page.

`0198` closes the remaining booking paths. A removal closes open offers. `choose_offer`, overdue release, admin assignment, reassignment, and replacement refuse restricted drivers, and a driver cannot reopen a closed offer through the API. Deletion, account release, and status changes keep the restriction.

Setup, backup, recovery, and rotation are in "Phone protection secret" in `docs/DEPLOYMENT.md`. `scripts/sql/configure-phone-hmac.sql` has the database generate 32 random bytes and store them in Vault. It returns only two booleans and a count. The secret was configured in production during the release. At that time there were no stored restrictions and one suspended account.

## 3. Service fee and terms

### Service fee
The 5% charge is called "Service fee" in checkout, offer and quote summaries, receipts, the Stripe Checkout line, customer history, admin screens, help, emails, and the current Customer Terms. `lib/payments/service-fee-wording.test.ts` guards this. Calculations, Stripe handling, commission, and earnings are unchanged. A $50 offer charges $52.50 and pays the driver $42.50.

- Sent emails and existing Stripe sessions keep their old text. In-app receipts are drawn from the job row, so they show the new label. All 17 priced real bookings use the 5% model.
- `/admin/settings` prefilled a retired 2.9% rate that saving would have written over the 5% rate. It now prefills the stored rate.
- At the owner's direction, the current terms carry a December 29, 2026 effective date for this wording correction. No acceptance records changed.
- The app cannot refund the service fee after capture. `docs/legal/SERVICE_FEE_REFUND_POLICY.md` recommends refunding it in full on full refunds and proportionally on partial ones. No refund behavior changed.

### Terms
Drafts for owner and legal review, unpublished. Each opens with a table of every provision needing legal review.
- `docs/legal/CUSTOMER_TERMS_DRAFT.md`
- `docs/legal/DRIVER_TERMS_DRAFT.md`

Both apply throughout the United States. Tax, cancellation, and fee statements describe current practice and allow legally required charges and future changes disclosed before commitment.

`0192` makes the single published row in `driver_terms_versions` authoritative. `driver-terms-v2` stays current and `driver-terms-v3` is a hidden draft. The page, onboarding, and dashboard show a document only when its version and content hash match. Acceptance must name the current version. History in `driver_terms_acceptances` is append-only and keeps original times. In production, 88 drivers have v2, including all 86 real drivers, and are not prompted. The 7 with v1 or no version are test accounts. While any bracketed item remains, the hash command stops and the app refuses the document.

**Standing rule.** Existing drivers are never required to accept or reaccept an agreement (see "Driver agreements" in `.cursor/rules/project.mdc`). The released code still enforces reacceptance in `set_driver_online` and on `/driver`. Before v3 or any later version is published, ship a change that removes both, keeps every acceptance record, and keeps acceptance required for new applicants. Do not work around this by marking a material version non-material.

To publish v3 after approval: finalize `lib/legal/driver-terms.ts`, deploy it, compute the hash with the command in `0192`, and run `select public.publish_driver_terms('driver-terms-v3', '<hash>', '<who approved and why>');`.

## 4. Google Places

- Production street suggestions work again. No key was changed and no configuration deployment was triggered.
- The server key has an API restriction: legacy Places, Geocoding, Time Zone, Static Maps, and Routes are all refused. Billing, quota, and the full list of allowed APIs are owner checks in the Google Cloud console.
- Failures log one line with operation, category, and status codes. Keys, queries, addresses, and error text are never logged.
- With several markets searchable, a ZIP, state, known city, or nearby ZIP narrows the search to one market. The drop-off search uses the pickup ZIP and driver signup uses the home ZIP. A search with no clue still calls Google once per market.
- Debounce (450 ms), the 3-character minimum, session tokens, and the quota pause were kept. A failed details lookup starts a new session and falls back to manual entry.

## 5. Markets, registration, coverage, and SMS

- Every market uses the same site, `/drive`, `/login?next=/driver/onboarding&intent=driver`, sign-in, and application.
- Applicants type a ZIP. City and state fill in and the database assigns the market. Campaign parameters and forged fields have no effect.
- Coverage offers the whole area, a radius, cities, and ZIP codes. Existing Georgia preferences stay in `driver_feed_filters`. Each additional market has its own row in `driver_market_coverage`.
- A driver approved in an additional market can browse its jobs and gets no matched jobs or alerts there until choosing coverage. `/driver`, `/driver/areas`, and `/driver/profile` explain this under "Finish setting up {market}" with a link to that market's settings.
- Customer accounts are not tied to a market. The pickup ZIP decides each request's market.

### Homepage wording
Wording comes from market configuration and refreshes within about 5 minutes. If markets cannot be read, the server logs `service_area_markets_unavailable` and shows today's wording. While Georgia is the only active market the page reads exactly as before.

| Stage | Condition | Wording |
| --- | --- | --- |
| Operational | Customer requests and paid bookings both open | "Serving {markets}" |
| Upcoming | Only one of those open | "Coming soon to {market}. Delivery service isn't available there yet." |
| Recruitment only | Recruitment open, both others closed | "Coming soon to {market}. We're recruiting drivers there now." |
| Closed | Nothing open | Not shown |

Georgia keeps its earlier rule. The Georgia outline becomes a neutral pin once another market is operational.

### Pre-launch recruitment and launch stages
A `dfw_` campaign on `/drive` shows "Pickuply is coming to Dallas. Apply to join our driver network ahead of our launch." and "Work and earnings are not guaranteed." Waiting drivers get no Online switch, feed, or job alerts.

Unlocking a market allows recruitment only. `driver_approval`, `customer_requests`, and `paid_bookings` each need `select public.set_market_stage_authorization('<slug>', '<stage>', true, '<reason>');` from the database owner. Each change is audited, and legal and insurance clearance still applies.

### SMS
- Driver campaigns require one or more markets, a status, a reviewed audience and count, and confirmation. The database enforces the filters and removes duplicates.
- Opt-out keywords: STOP, STOPALL, QUIT, END, REVOKE, OPT OUT, CANCEL, UNSUBSCRIBE. Common requests such as "stop texting me", "please remove me from your list", and "I revoke my consent" also count (`lib/sms/opt-out.ts`). Twilio's native handling stays on and its `OptOutType` is honored. Every opt-out uses the existing consent path and one confirmation.
- `0199` keeps one opt-out record per phone number, with no market column, so it applies to every market that shares the Twilio number. It covers automatic notifications, marketing campaigns, emergency dispatch, and manual admin replies. A text already waiting is cancelled, and one queued later is refused. Every send checks again immediately before Twilio is called, and a Twilio 21610 refusal is recorded. Eligibility returns only when a new inbound START, UNSTOP, or YES is saved. A replayed message cannot undo a later choice. Consent given in the app cannot lift an opt-out. START restores operational texts but never grants marketing consent, which still needs the separate promotional checkbox. Conversation history is kept, and the admin inbox shows an opt-out warning. In-app messages, active deliveries, email, and push continue.
- Existing opt-outs are copied into the new record from consent rows, conversation flags, stored keywords, and stored Twilio 21610 refusals. `scripts/reconcile-sms-opt-outs.ts` reads Twilio's message history and stored inbound texts, prints counts only, and writes nothing unless run with `--apply` after approval. It never sends and never restores anyone. On December 29 production held six opted-out accounts: four STOP replies and two Twilio blocks (77 refused sends). None of their conversations was flagged. The backfill carries over all six, including two deleted accounts. A read-only comparison with Twilio's history the same day covered 3,916 messages on the one sender in the messaging service. It found the same six numbers and no others. Five inbound texts in Twilio are not stored in Pickuply, and none of them is an unrecorded opt-out. Step 14 of the release procedure repeats the comparison.
- Promotional texts go out from 8:00 AM to 9:00 PM in the recipient's market time zone. A driver uses the home market and every other approved or pending market, and the window must be open in all of them. A customer uses the market of their latest job. With no known market, Eastern applies.
- A campaign has one send time, which must suit every recipient. Eastern and Central together allow 9:00 AM to 9:00 PM Eastern. At send time the database defers a campaign that falls outside the window.

## 6. Test plan for the final candidate

Results for the exact commit are in the release report. Run these from a clean checkout of `maintenance-candidate-2026-12-29-final`:

```powershell
node scripts/isolated-db.mjs reset --through 0184
node scripts/isolated-db.mjs rehearse-maintenance
node scripts/isolated-db.mjs reset
node scripts/isolated-db.mjs test
npm run test:unit
npm run typecheck
npm run build
node scripts/isolated-db.mjs seed
node scripts/isolated-db.mjs e2e maintenance.spec --only "admin SMS"
node scripts/isolated-db.mjs reset
node scripts/isolated-db.mjs seed
node scripts/isolated-db.mjs e2e maintenance.spec
node scripts/isolated-db.mjs e2e market
node scripts/isolated-db.mjs e2e market-compat --app <checkout of 215c847> --as before-privacy
node scripts/isolated-db.mjs e2e market-compat --app <recovery checkout> --as recovery
```

### Known baseline failures
These 16 older database test files fail identically on production schema `0189`. They describe behavior that changed before this release.

| Files | Cause |
| --- | --- |
| `0010`, `0013`, `0029`, `0076`, `0081`, `0128` | Fixtures omit the customer email that is now required |
| `0046`, `0072` | Fixtures have not accepted the Driver Terms |
| `0014` | Expects the October consent version |
| `0006` | Expects quote requests to wait for an admin price |
| `0052` | The feed now returns a filtered description |
| `0054` | Expects offers past `expires_at` to drop out of counts |
| `0075` | Email is now stored in lowercase |
| `0080` | Expects a test admin to get an application notice |
| `0082`, `0083` | Expect the earlier 10-minute pickup review |

### Coverage

| Scenario | Where |
| --- | --- |
| Contact, job, tip, photo, and conversation privacy | DB 0190, 0196, browser, unit |
| Shared registration and ZIP detection for Georgia and Dallas | DB 0194, browser |
| Coverage per market and the setup prompt | DB 0194, browser, unit |
| Market isolation and launch stages | DB 0185–0188, 0193, browser |
| Homepage stages | Unit, browser |
| Restrictions and Vault | DB 0191, 0198, browser, rehearsal |
| Terms acceptance and placeholder block | DB 0192, browser, unit |
| Service fee wording and amounts | Unit, browser, rehearsal |
| SMS filters, opt-outs, time zones, and cross-market enforcement | DB 0055, 0195, 0197, 0199, unit, browser |
| Payments, tips, payouts, refunds | DB 0025, 0073, 0165–0169, 0180, 0190, 0196 |
| Messaging and admin operations | DB 0017, 0047, 0057, 0060, 0129, browser |

### How to try it locally
Run `node scripts/isolated-db.mjs start`, `reset`, `seed`, and `dev`, then open http://127.0.0.1:3011. Sign in as admin `5555550126` (code `101126`), driver `5555550124` (`101124`), or a new applicant `5555550199` (`101199`). To see the opt-out warning, run `node scripts/isolated-db.mjs e2e maintenance.spec --only "opt-out"` with `PICKUPLY_SCREENSHOTS` set to a folder.

## 7. Migrations and compatibility

| Version | Purpose |
| --- | --- |
| `0190_customer_contact_privacy` | Contact privacy and 24-hour expiry |
| `0191_phone_restrictions` | Disciplinary removals and key checks |
| `0192_driver_terms_versions` | Terms versions and acceptance history |
| `0193_launch_stages` | Owner authorization per launch stage |
| `0194_driver_coverage` | Coverage per market |
| `0195_sms_market_filters` | SMS market filters |
| `0196_driver_job_privacy` | Job, tip, photo, and conversation privacy |
| `0197_sms_optout_and_time_zones` | Broader opt-outs and local sending hours |
| `0198_release_safeguards` | Restrictions enforced at booking |
| `0199_sms_opt_out_enforcement` | One opt-out record across every sending path |

Hosted history now ends at `0199`. In the table below, "Candidate" is the released app.

| App | Schema | Result |
| --- | --- | --- |
| Current `215c847` | `0189` | Works, with the exposure open |
| Candidate | `0189` | Does not work. The release guard prevents this order |
| Current `215c847` | `0199` | Customers, browsing, signup, and admin work. Drivers cannot open assigned jobs |
| Candidate | `0199` | Works |
| Recovery app | `0199` | Works, with privacy and the SMS opt-out check kept |

A split migration was evaluated and rejected. Keeping the current app working during the change would require leaving driver access open for that interval and splitting `0190` and `0196`. The release therefore runs in a verified quiet period:

- The migration transaction locks the tables and refuses to run while any real booking is assigned, in progress, awaiting confirmation, awaiting replacement, or disputed within 24 hours.
- The same transaction adds a temporary trigger, `jobs_release_assignment_hold`, that refuses new real assignments. New requests, browsing, and test bookings continue.
- The hold has no expiry. `--lift-hold` removes it only when production serves the confirmed commit and that commit reads jobs the new way. Both changes are audited.

## 8. Production release procedure

**Completed December 29, 2026. Kept as a record only.** The released commit was `ea271eb`, which adds the terms date to the tagged candidate.

Every step that touches production needs the owner's explicit approval. Use PowerShell. Approving step 8 approves the assignment hold.

1. Load the candidate and compare it with the approved id:
   ```powershell
   $sha = git rev-parse "maintenance-candidate-2026-12-29-final^{commit}"
   $sha
   git fetch origin main
   ```
   If `origin/main` moved past `b866b5c` or production was redeployed, stop. That needs a new candidate and a new test run.
2. With approval, fast-forward `main` and push. Automatic deploys must be off.
   ```powershell
   git push origin "${sha}:refs/heads/main"
   ```
3. In a clean `main` checkout at `$sha` with the release credentials, run `npx next typegen`, `npm run preflight`, and `node scripts/digitalocean-credentials.mjs`.
4. Run `node scripts/release-guard.mjs`. Only the ten unapplied migrations should be refused.
5. Run `npm run test:unit`, `npm run typecheck`, and `npm run build` now, before the hold starts.
6. Confirm a recent backup and preserve evidence as the assessment recommends. Run `node scripts/hosted-market-check.mjs verify` and `node scripts/hosted-market-check.mjs monitor`.
7. Run `node scripts/hosted-market-check.mjs quiet`. Continue only with `active_real_bookings|0`, `assignment_hold|off`, and `schema|0189`.
8. `node scripts/apply-maintenance-migrations.mjs` prints the plan. Then run `node scripts/apply-maintenance-migrations.mjs --confirm-sha $sha`. One transaction applies all ten, checks them, compares every existing row, and starts the hold. Any error undoes everything.
9. Run `node scripts/hosted-market-check.mjs maintenance`. Expect Georgia all on, Dallas all off and locked, and `sms_opt_outs` of 6 or more.
10. Run `node scripts/release-guard.mjs`. It must pass.
11. Run `node scripts/release-deploy.mjs --confirm-sha $sha --confirm-deployment fb1aaf95-945c-4305-9aac-769bc07e36ab`.
12. Check `/admin/health`, `/admin/markets`, `/admin/drivers`, `/admin/requests`, `/admin/payouts`, `/admin/sms` (the inbox lists the 50 newest conversations; expect "Opted out of texts" on opted-out ones and open one to see the warning), and `/admin/sms/compose` (do not send). Check `/terms/driver` shows v2, `/request` suggests a Georgia address, and a test driver sees the feed and can open an assigned test job.
13. Run `node scripts/apply-maintenance-migrations.mjs --lift-hold --confirm-sha $sha`. Then `quiet` must show `assignment_hold|off`.
14. With approval, configure the phone secret (section 10). Run the dry run `node --import tsx scripts/reconcile-sms-opt-outs.ts`, which needs `SUPABASE_DB_PASSWORD`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` in the environment and the local `supabase_db_pickuply` container running. If `new` is above 0, run it with `--apply` only after approval.
15. Monitor for 30 minutes with the checklist in `docs/MULTI_MARKET.md`, using `maintenance` in place of `verify`. Then record the new deployment in its own commit that changes only `scripts/approved-release.json` and run `node scripts/release-guard.mjs --record`.

Dallas stays locked and the revised terms stay unpublished.

## 9. Recovery

Keep schema `0199`. Do not run `0190_rollback.sql` or `0196_rollback.sql` in production; they reopen customer data. Do not use DigitalOcean's Rollback to `fb1aaf95`, which cannot open assigned jobs. The files in `supabase/rollbacks/` are for local rehearsal.

1. **The migration fails.** Nothing changed. Production continues on `0189`.
2. **The deployment fails.** `fb1aaf95` keeps serving and the hold stays on. Investigate, then deploy a fix or the recovery app. A failed commit cannot be deployed again.
3. **The new app is live with a problem.** Prefer fixing forward. Active deliveries continue throughout, because every option uses the same schema. If the live deployment is not yet recorded, record it in its own commit on `main`, run `node scripts/release-guard.mjs --record`, and push that commit.

To prepare the recovery app, which is the previous app plus the privacy changes:

```powershell
git worktree add -b recovery/maintenance ..\maintenance-recovery origin/main
cd ..\maintenance-recovery
node scripts/prepare-maintenance-recovery.mjs --prepare
git diff --cached --stat
npm ci
npx next typegen
npm run test:unit
npm run typecheck
npm run build
git commit -m "Recover the maintenance release with privacy protections kept."
$recovery = git rev-parse HEAD
```

With approval, run `git push origin "${recovery}:refs/heads/main"`, update the `main` checkout, and run `node scripts/release-deploy.mjs --confirm-sha $recovery --confirm-deployment <live deployment id>`. If the hold is still on, lift it with `node scripts/apply-maintenance-migrations.mjs --lift-hold --confirm-sha $recovery`.

The recovery app returns to the earlier screens, fee labels, and SMS keyword list. It keeps the check that runs before every text and the reconciliation command. Database protections, including opt-outs already recorded and local sending hours, remain.

The recovery app knows only `driver-terms-v2` and predates the pre-launch screens. Once v3 is published or Dallas recruitment is open, fix forward.

## 10. Phone protection configuration

**Completed December 29, 2026.** Do not run it again. For rotation or recovery, see `docs/DEPLOYMENT.md`.

1. In the Supabase SQL editor run `select public.phone_protection_state();` and expect `missing`.
2. Paste `scripts/sql/configure-phone-hmac.sql`, replace `REPLACE_THIS_WITH_YOUR_REASON` with who approved and why, and run it. Expect `true, true, 0`.
3. Run `select public.phone_protection_state();` again and expect `ready`. `/admin/health` shows "Phone protection: configured".

Never select the secret. No app environment variable is needed.

## 11. Dallas recruitment activation

A separate operation, only after the revised terms and recruitment-stage legal requirements (section 1 of `docs/legal/TEXAS_COMPLIANCE_CHECKLIST.md`) have been reviewed and the owner approves. Activation itself needs no deployment. On December 29, 2026 every condition the opening script checks was met in production.

### Before activating
Record the outcome of these items. Later stages in section 12 do not hold up recruitment.

| Item | Decision needed |
| --- | --- |
| Driver Terms | Legal review of what new Dallas applicants accept. The full v3 release is not a prerequisite unless legally necessary, but applicants must not be asked to accept text described as a development placeholder without legal review |
| Texas registration | Whether the operator must register in Texas before collecting applications |
| Recruiting claims | Approval of the pre-launch `/drive` wording and any ads |
| Age | Whether the 18+ statement in the terms is enough at application. Verification belongs before driver approval |
| License photos | Whether current access controls and deletion are adequate for Texas license images (ch. 521) |
| Texts | Only if Dallas applicants will be texted beyond the sign-in code and support replies. No automatic text is sent on application |

Keep the existing registration flow, including service-area selection. If v3 goes first, publish it as section 3 describes. Resolve all 40 bracketed items and the effective date, and update `lib/legal/drafts.test.ts` and `lib/legal/driver-terms-version.test.ts`, which expect an unfinished draft. The same release must remove reacceptance for existing drivers. New applicants in both markets then accept v3, and existing drivers keep their records and access. If notice of the change is required, send it through `/admin/communications`. The drivers audience there covers approved drivers only and leaves out drivers waiting on a launch, so reach those individually. Adding the Dallas annex later is another version.

### Activate
Use the scripts from `main`.

1. Run `node scripts/hosted-market-check.mjs maintenance`. If v3 has been published, that check stops because it expects v2, so run this in the Supabase SQL editor instead. Expect Georgia all on, Dallas all off and locked, and the intended terms version.
   ```sql
   select slug, recruitment_open, requests_open, paid_bookings_open, activation_locked,
     (select version from public.driver_terms_versions where status = 'published') as current_terms
   from public.markets order by legacy_operating desc;
   ```
2. Copy `scripts/sql/dallas-recruitment-open.sql` into the Supabase SQL editor and replace the placeholder on line 18 with `I confirm the revised terms and recruitment-stage legal requirements were reviewed. <who approved and why>`. Keep it on one line without apostrophes. Run the whole file. It unlocks Dallas, opens recruitment only, and writes audit rows. Any error changes nothing.
3. Run `scripts/sql/dallas-recruitment-verify.sql`. Expect Georgia on/on/on and Dallas on/off/off with no later stage authorized.
4. On `/admin/markets`, Dallas recruitment is on and the other two switches are disabled.
5. After about 5 minutes, reload `/` twice. Expect "Serving Georgia" and "Coming soon to Dallas. We're recruiting drivers there now." `/?utm_campaign=dfw_<name>` leads to the pre-launch `/drive` page.
6. Confirm `/request` refuses 75201. Rerun the verify script daily during the first week.

Send Dallas recruiting traffic to `https://pickuplyapp.com/drive?utm_campaign=dfw_<name>`. Without that tag `/drive` shows the general wording, and the applicant sees the Dallas notice after entering a ZIP. Applicants then choose their areas and submit. Applications appear under `/admin/drivers` and stay pending.

Driver approval, customer requests, and paid bookings stay unauthorized until screening, legal, and insurance requirements are established.

- Pause: turn off Driver recruitment open on `/admin/markets`. Applications are kept.
- Roll back: run `scripts/sql/dallas-recruitment-rollback.sql`. It relocks Dallas, revokes any stages, keeps applications, and is safe to repeat.

## 12. Outstanding requirements and limits

None of these blocks the security release.

- Counsel review of both drafts and of the incident assessment.
- A decision on service fee refunds.
- Before Dallas driver approval (checklist sections 2–4): background and driving record screening with FCRA compliance, driver and platform insurance, handling of sensitive documents, the TDLR delivery network permit, contractor status and required driver policies, TxDMV household goods and motor carrier rules, and Dallas waste rules.
- Before Dallas customer requests (section 5): local regulation, Texas consumer privacy, household goods advertising and claims, and customer-facing claims.
- Before Dallas paid bookings (section 6): sales tax and marketplace collection, franchise tax and driver tax forms, record retention, recorded legal and insurance clearance, and a Stripe test-mode Dallas booking.
- Each of those stages needs its own owner authorization. Counsel should also settle any stricter Texas SMS hours.
- Google billing, quota, and allowed APIs are owner checks.
- Browser tests use stand-in Google responses. Payments are tested in the database and unit tests, without Stripe.
- Reinstating a suspension takes no reason, and a deferral reason is not stored. An email-first account with no phone on its profile is outside phone protection.
- Opt-out matching is English and pattern-based. Unusual wording reaches an admin. The Twilio history check covers only messages still available from Twilio and the configured sender or its messaging service. A one-time confirmation still follows a newly saved opt-out, as 47 CFR 64.1200(a)(12) allows. YES is kept because Twilio treats it as opt-in. START never grants marketing consent, but a promotional checkbox the person ticked before opting out applies again after START, as before. Counsel should confirm whether that consent must be collected again. `reclaim_transactional_sms` still fails on an ambiguous column, so automatic retries do not run; fixing that is outside this release. The 354 older admin and campaign messages left as "Waiting to send" by the `finish_sms_provider` defect keep that label. Stricter state calling hours, including Texas, are not modeled.
- `/admin/communications` still takes Eastern input. In-app announcements have no market picker.
- A new state shows its two-letter code until added to `stateName`, and city-based Places routing needs a city list for each new market.

Separate tasks, unchanged: recover the 47 missing historical migration files; complete disaster recovery; replace the overly broad `DIGITALOCEAN_DEPLOY_TOKEN`.
