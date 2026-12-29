# Pickuply progress

## No reacceptance for existing drivers (2026-12-29)

The owner made it a standing requirement that existing drivers are never asked to accept or reaccept an agreement because of platform changes or revised Driver Terms. Recorded in `.cursor/rules/project.mdc`, `docs/SPEC.md`, and `docs/MAINTENANCE_READINESS.md`. Section 28 of the unpublished Driver Agreement draft (`lib/legal/driver-terms.ts`, `docs/legal/DRIVER_TERMS_DRAFT.md`) now provides for notice and leaves to counsel which changes can apply without new acceptance.

No code or production data changed. `set_driver_online` is the only database check on the accepted version, and `/driver` shows the matching prompt. Offers, assignment, and payouts do not check it. All 86 real drivers have v2, so none is affected while v2 is live.

Left to do before v3 is published: remove that check and prompt, and confirm that new applicants can apply only through `submit_quick_application`, since the unused `submit_driver_application` function is still callable.

## Privacy and maintenance release closeout (2026-12-29)

The owner accepted the release. Commit `ea271ebe8e31a0ec3be78f3ddfaef24110ac468c` is live on DigitalOcean deployment `f432295c-47d6-4433-891b-2d401975c1a6`. It is approved candidate `4f64941` with only the Customer Terms date changed to December 29, 2026. Migrations `0190`–`0199` were applied once in one transaction, so the hosted schema is `0199`. `scripts/approved-release.json` was updated in `78cf0454dad941896cc7ade14cfbb66545807059` and accepted by `node scripts/release-guard.mjs --record`. Full results are in `docs/MAINTENANCE_READINESS.md`. This closeout changes documentation only.

The assignment hold ran from 18:54 to 19:19 UTC with no active real bookings. `phone_hmac_secret` was configured in Supabase Vault. All six SMS opt-outs are enforced and the reconciliation dry run found no others. Existing records, pricing, and environment settings were unchanged. Georgia stayed fully open and Dallas stayed closed and locked. Thirty minutes of monitoring were healthy. Recovery keeps schema `0199` and fixes forward or uses the recovery app in section 9.

Section 11 of `docs/MAINTENANCE_READINESS.md` now lists the decisions needed before Dallas recruitment and a pre-check that still works after `driver-terms-v3` is published. The activation scripts are unchanged and have not been run in production.

Limits: signed-in screens were verified through read-only database checks and local tests, no real bookings happened during monitoring, and Supabase logs and managed backups could not be checked.

Left to do, as separate tasks:
- Publish the revised Customer Terms and Driver Terms after review.
- Dallas legal and insurance clearance, and Dallas recruitment activation.
- Service fee refund policy.
- Repair automatic SMS retries and reconcile the 354 historical queued texts.
- Recover the 47 missing historical migrations and complete disaster recovery.
- Replace the overly broad `DIGITALOCEAN_DEPLOY_TOKEN`.

## SMS opt-out enforcement (2026-12-29)

`0199_sms_opt_out_enforcement` adds one opt-out record per phone number and applies it to automatic notifications, marketing campaigns, emergency dispatch, and manual admin replies in every market. Waiting texts are cancelled, and every send checks again immediately before Twilio is called. A Twilio 21610 refusal is recorded. Eligibility returns only when a newly saved inbound START, UNSTOP, or YES arrives. In-app consent cannot restore it, and START does not grant promotional consent. Conversation history stays, and the admin inbox shows an opt-out warning. In-app messages, active deliveries, email, and push continue. The backfill copies existing consent rows, conversation flags, stored keywords, and stored 21610 refusals. `scripts/reconcile-sms-opt-outs.ts` reads Twilio history and writes nothing unless run with `--apply` after approval. Files: `lib/sms.ts`, `lib/sms/gateway.ts`, `lib/sms/reconcile.ts`, `lib/sms/opt-out-status.ts`, `lib/sms/enforcement.test.ts`, both Twilio webhooks, the admin SMS inbox, and the release scripts. `finish_sms_provider` was repaired. Tagged locally as `maintenance-candidate-2026-12-29-final`. No text was sent. Nothing was merged, deployed, or applied to the hosted database.

## Final maintenance candidate (2026-12-29)

Tagged locally as `maintenance-candidate-2026-12-29`. Procedures are in `docs/MAINTENANCE_READINESS.md`. Nothing was merged, deployed, applied to the hosted database, configured, published, or unlocked.

Built: `0196` (drivers read jobs and tips through fixed-field functions; photos and job conversations follow the 24-hour limit), `0197` (broader SMS opt-outs and local sending hours), `0198` (restrictions enforced on every booking path); "Service fee" wording across the app; a coverage prompt for a newly approved market; homepage stages that require paid bookings; an enforced quiet period and assignment hold in `scripts/apply-maintenance-migrations.mjs`; `scripts/prepare-maintenance-recovery.mjs`; revised terms drafts and `docs/legal/SERVICE_FEE_REFUND_POLICY.md`.

Decisions: the release waits for a verified period with no active real bookings, because a split migration would have left the exposure open. Recovery keeps the schema and every privacy protection. The admin settings form now prefills the stored 5% rate. Payment calculations and refund behavior are unchanged.

## Privacy and recruitment readiness candidate (2026-12-29)

Prepared locally on `maintenance/privacy-and-recruitment-readiness`. Results, procedures, and open items are in `docs/MAINTENANCE_READINESS.md`. Nothing was merged, deployed, applied to the hosted database, published, or unlocked.

Built: migrations `0190`–`0195` with rollbacks and tests (contact privacy, disciplinary removals, terms versions, launch stages, coverage per market, SMS market filters); ZIP-first driver signup and searchable coverage; dynamic homepage and pre-launch wording; Places diagnostics and routing; a scrolling mobile admin header; unpublished terms drafts and a Texas checklist in `docs/legal/`; `scripts/apply-maintenance-migrations.mjs`; and `e2e-local/maintenance.spec.ts`. The inbound webhook fix `46a8565` is included.

Decisions: a dispute starts the same 24-hour clock as completion. `driver-terms-v2` stays current until v3 is approved. The homepage reads as before while Georgia is the only active market. Outdated fee labels in payment screens were left for a separate change.

## Multi-market infrastructure released (2026-12-29)

Commit `215c847dd31d59fcb20648ae0332abebef8bd871` is live on DigitalOcean deployment `d7c05aeb-a846-474a-9d87-3f68c16a9b69`. Hosted migrations `0185_markets_foundation`, `0186_georgia_backfill`, `0187_job_market_and_isolation`, `0188_market_recruitment_and_admin`, and `0189_market_time_zones` were applied once in one transaction, so the hosted schema is `0189`. The rollback candidate is `a3d92a7c-afb8-4949-a942-90c5c1cc79ad` (`4f8fd27`), keeping the new schema. `scripts/approved-release.json` was updated in `0e0c43eedd4bcc448871397ee2371f4c830fd702` and accepted by `node scripts/release-guard.mjs --record`. Full results are in `docs/MULTI_MARKET.md`.

Georgia has 952 ZIP codes and all three flags on. Dallas has its 90 approved ZIP codes, all three flags off, and the activation lock on. Existing records and every driver's access were unchanged. `PAID_BOOKINGS_ENABLED`, pricing, Stripe, DNS, Vercel, and scheduler settings were not changed. A restore-tested logical backup was taken first. Thirty minutes of monitoring were healthy.

Limits: signed-in pages were verified through read-only database checks and local browser tests, and no real customer or driver activity happened during monitoring.

Left to do:
- Database recovery and reproducibility: recover the 47 historical migration files missing from `main` (earlier reported as 46; the unnamed `0127` was left out) or adopt a reviewed baseline.
- Security: replace the overly broad `DIGITALOCEAN_DEPLOY_TOKEN` with a correctly scoped token, following `docs/DIGITALOCEAN_CREDENTIALS.md`.
- The malformed inbound webhook fix remains on `maintenance/inbound-webhook-validation` at `46a8565`.
- Investigate production Google Places street suggestions, which appear to have stopped working before this release.
- Dallas activation needs separate approval.

## Privacy policy: driver application attribution (2026-12-29)

The owner approved an update to `lib/legal/privacy.ts`, effective December 29, 2026. It discloses the campaign and referral fields saved in `driver_attribution` when an applicant allowed optional cookies, explains that they are used to measure which sources lead to applications and approved drivers, and describes the existing cookie controls. Later rejection stops collection and does not erase a saved row. No tracking was added and consent defaults are unchanged.

## Multi-market pre-production preparation (2026-12-28)

The candidate on `feat/multi-market` is prepared for release. Counts, test results, and the exact release, rollback, and monitoring steps are in `docs/MULTI_MARKET.md`. Nothing was applied to the hosted database, merged, pushed, or deployed.

Built: an isolated local database and rehearsal (`scripts/isolated-db.mjs`, `supabase/baseline/0184_schema.sql`), read-only hosted checks (`scripts/hosted-market-check.mjs`), a one-transaction hosted apply command (`scripts/apply-market-migrations.mjs`), a schema rollback (`supabase/rollbacks/0185_remove_multi_market.sql`), registration of `0185`–`0189` in the release guard, an owner-only activation lock, and recruitment attribution shown on `/admin/markets`.

Decisions: the additions went into the unreleased `0185` and `0188`. Dallas ships locked. Campaigns are matched by a `dfw_` or `ga_` prefix on `utm_campaign`. The shared local database keeps its unrecorded draft and was not changed.

Tests: 286 new SQL tests, 747 unit tests, and the browser tests passed. Existing SQL results were identical before and after. Production commit `4f8fd27` and this candidate both worked on the migrated database. Live Google Places searches resolved Dallas addresses correctly.

Left to do: owner approval for the release, review of the privacy wording for driver attribution, a Stripe test-mode Dallas booking, and independent Texas legal and insurance review.

## Multi-market foundation, local only (2026-12-28)

Branch `feat/multi-market` adds Georgia and a closed Dallas–Fort Worth market. The plan, checklist, test results, and release procedure are in `docs/MULTI_MARKET.md`. Nothing was applied to the hosted database, merged, or deployed. Dallas is not active.

Built: migrations `0185`–`0189` (market tables, Georgia backfill, mandatory market on new jobs, isolation, clearance gate, per-market driver credentials, admin functions, time zones), `lib/markets.ts`, `lib/markets/`, `lib/time/zone.ts`, `/admin/markets`, market review on the admin driver page, memberships on the driver profile, and market-aware address search, checkout gating, reminders, and time display.

Decisions: existing drivers get a `follows_account` Georgia membership that grants nothing by itself. Unresolved historical jobs keep a null market and their earlier access. Georgia continues under an audited transition with no invented clearance. Dallas starts with 90 ZIPs validated against Census data (`docs/dallas-zip-validation.json`). Approving the account of a Dallas-home applicant also approves that market once its credentials pass.

Tests: 249 new SQL tests, 17 Atlanta regression tests, 66 new unit tests, and 2 browser tests passed. The existing SQL suite matched its baseline. The production app code worked against the migrated local database.

Left to do: hosted reconciliation counts, registering the migrations in the release guard, a live Google Places check, a Stripe test-mode Dallas booking, campaign attribution, and independent Texas legal and insurance review.
## Malformed inbound webhook validation (2026-12-29)

The owner approved a local fix for signed inbound Twilio payloads that previously returned HTTP 500. Signature validation still runs first against the public webhook URL. After a valid signature, a missing or invalid `From`, a missing or invalid `MessageSid`, an invalid `NumMedia`, or an empty `Body` with no media now returns HTTP 400 and does not call the consent or save functions. Phone numbers use the same US normalization as inbound SMS storage. `MessageSid` must be a Twilio `SM` or `MM` SID. `NumMedia`, when present, must be a nonnegative integer. A media-only MMS with `NumMedia` greater than 0 and an empty `Body` is accepted and stored as `Media message received. Attachment was not stored.` Pickuply does not download or keep the media file. STOP, START, UNSTOP, HELP, valid inbound saves, and duplicate protection are unchanged. Regression tests cover malformed payloads, valid messages, media-only messages, and consent keywords. This fix is ready for the next appropriate maintenance release. It was not merged to `main` and was not deployed. Production remains deployment `a3d92a7c-afb8-4949-a942-90c5c1cc79ad` at commit `4f8fd279584d2efe22cff3cc6fed84c745dcea5a`. Hosted schema remains `0184`. The broader deploy-token permission correction stays a separate security task. Dallas development was not changed.

## DigitalOcean deploy credential workflow (2026-12-28)

The read-only release guard token `DIGITALOCEAN_ACCESS_TOKEN` is unchanged. A separate reusable `DIGITALOCEAN_DEPLOY_TOKEN` is stored in the shared gitignored main-checkout `.env.local`. Worktrees resolve both tokens from that shared file without copying secrets. `doctl` still holds a different expired token and is not used for deploys.

`node scripts/digitalocean-credentials.mjs` verified both tokens, confirmed the read token cannot create a deployment, confirmed the deploy token can create an App Platform deployment, and confirmed automatic deploys are disabled. The permission probe posts to nonexistent app `00000000-0000-4000-8000-000000000000`, so it cannot start a production deployment. Token values were not printed.

Creating a deployment requires DigitalOcean scope `app:update`, plus the required companion scopes `app:read`, `regions:read`, `sizes:read`, and `actions:read`. Setup, expiration, and rotation are in `docs/DIGITALOCEAN_CREDENTIALS.md`. The saved deploy token can create a deployment. Live scope probes also showed broader access than those custom scopes, including account, droplet, and domain reads. Future rotation should use the custom scopes only.

The Twilio webhook repair deploy later completed. See the 2026-12-29 deploy and closeout notes below. Hosted schema remains `0184`. Dallas development was not changed.

## Twilio webhook repair and credential workflow deployed (2026-12-29)

The owner approved the credential workflow commit and the previously approved Twilio webhook repair deploy. Commit `4f8fd279584d2efe22cff3cc6fed84c745dcea5a` is on `main`. DigitalOcean app `89598ad1-65d8-47cf-8ace-3950e4ba3434` is on deployment `a3d92a7c-afb8-4949-a942-90c5c1cc79ad` at that commit. The immediate rollback candidate is the previous production deployment `2b0e6c5a-da9e-4fdd-a92a-5c40a85c8f89` at `9c5e4efc8f308afefc81f68ecafba9e9bc3f1950`, which remains SUPERSEDED. Automatic deploys stayed off. Vercel was not deployed. DNS, Stripe keys, and scheduler settings were not changed. Hosted schema remains `0184`. Migration `0184` was not applied again. Dallas development was not changed.

Local checks before the deploy: credential, deploy, and release-guard tests passed. Unit tests ran 675: 674 passed, 1 skipped, 0 failed. Typecheck passed. The production build passed. `node scripts/digitalocean-credentials.mjs` and `node scripts/release-guard.mjs` passed on the clean `4f8fd27` checkout.

Live webhooks after the deploy, and again after monitoring: `/api/twilio/status` unsigned, invalid, and localhost-signed requests returned 401; a public URL signature returned 200. `/api/twilio/sms` unsigned, invalid, and localhost-signed requests returned 401. A public URL signature with no From field returned 500 after the signature was accepted, and the probe SID was not saved.

Reconciliation: 3 stale `accepted` transactional rows that Twilio already showed as delivered were updated through `record_transactional_delivery`. Remaining `accepted` rows: 0. One historical queued transactional row from 2026-12-17 with no SID was left unsent. Both inbound messages since December 28 were already stored. No missed inbound messages remained. Historical messages were not resent. Rayquan Gibson and ERIC AYERS remain opted out. Six profiles remain opted out. Two opt-outs were recorded since December 28. Twilio native opt-out was left enabled.

Monitoring ran from `2026-12-29T02:09:26Z` through `2026-12-29T02:39:47Z` in seven samples. Health and home stayed 200. The deployment stayed ACTIVE. Failed cron jobs stayed 0. Accepted transactional SMS stayed 0. SMS scheduling and payment deadlines succeeded on each five-minute run. Transfers and payouts succeeded on the 15-minute runs. Captured jobs stayed 21. Authorized jobs stayed 2. Transfers stayed 17. Open payout claims stayed 0. Paid payouts moved from 9 to 10 when the scheduled 02:30 UTC payout job marked existing payout `po_1Uro4CDGm0M28Q4cTQ8zskAB` paid. That payout was created at `2026-12-29T00:15:05Z`, before this deploy.

`scripts/approved-release.json` now records commit `4f8fd279584d2efe22cff3cc6fed84c745dcea5a` and deployment `a3d92a7c-afb8-4949-a942-90c5c1cc79ad`. The record commit is `da7976bc20f122a324bf72b9830283a977ceeae5`. `node scripts/release-guard.mjs --record` accepted that record. A normal release guard then refused the record-only commit because the approved production baseline changed, which is the expected closed state until the next release.

Security follow-up: the saved `DIGITALOCEAN_DEPLOY_TOKEN` can create a deployment, and live probes also showed broader access than the custom scopes `app:read`, `app:update`, `regions:read`, `sizes:read`, and `actions:read`. After this release is stable, replace it with a correctly scoped reusable token. Token values were not printed.

## Twilio webhook closeout (2026-12-29)

The owner accepted the production release and 30-minute monitoring. Production remains DigitalOcean deployment `a3d92a7c-afb8-4949-a942-90c5c1cc79ad` at commit `4f8fd279584d2efe22cff3cc6fed84c745dcea5a`. The approved record still names that deployment. Hosted schema remains `0184`. Automatic deploys remain off. The immediate rollback candidate remains `2b0e6c5a-da9e-4fdd-a92a-5c40a85c8f89`. No migration was applied. DNS, Stripe settings, and scheduler ownership were not changed. Dallas development was not changed. No application release was deployed for this closeout.

The earlier inbound 500 came from a signed probe that omitted `From`. After the public URL signature was accepted, `record_inbound_sms` rejected the empty phone with `message is not valid`, and the route returned 500. The probe SID was not saved.

Malformed signed inbound requests are not handled gracefully. Missing `From`, empty `From`, invalid `From`, missing `MessageSid`, and empty `Body` each returned 500 with an empty body. None of those probes were saved, and consent counts stayed unchanged. A code change is required before the next application deploy. Proposed fix: after the signature check, reject a missing or invalid phone, SID, or body with 400 and do not call `record_inbound_sms` or the consent functions. Do not deploy that change until the owner approves it.

Complete inbound processing was verified with a controlled signed payload. The payload used unused fictional number `+15555550199`, a non-keyword body, and SID `SMcloseoutcomplete0000000000000001`. The route returned 200 with empty TwiML and saved one inbound row with no profile. Consent counts stayed unchanged. No reply text was sent. The synthetic thread and message were then deleted. After cleanup, that SID and thread were gone.

Genuine callbacks since the deploy became active at `2026-12-29T02:06:31Z`: one outbound `payout_paid` text, SID `SM01d8af332f5414c24d264ea92a93a7f4`, was created at `2026-12-29T02:30:16Z`. Twilio marked it delivered at `2026-12-29T02:30:22Z`, and the hosted row moved to `delivered` at the same second. That is a genuine status callback, not a probe. The three transactional rows updated at `2026-12-29T02:08:40Z` were the earlier reconciliation of historical delivered messages. No genuine inbound Twilio message has arrived since the deploy. The two inbound messages from December 28 remain stored. Probe SIDs were not saved.

No new stale `accepted` transactional rows accumulated. Remaining `accepted` rows: 0. The historical queued row with no SID remains unsent. Missed inbound messages: 0. Six profiles remain opted out. Twilio native opt-out was left enabled.

`node scripts/digitalocean-credentials.mjs` still reports both stored tokens present and automatic deploys disabled. Future approved deployments can reuse the stored `DIGITALOCEAN_DEPLOY_TOKEN`. A new token is not required for each release. The broader deploy token remains an outstanding security item. Replacement, verification, and revocation steps are in `docs/DIGITALOCEAN_CREDENTIALS.md`.

## Twilio webhook production repair blocked at deploy (2026-12-28)

The owner approved the controlled DigitalOcean release. Commit `3824aa6a72164364fe021227e7f29089ce088c3d` is on `main`. Hosted migration `0184_expired_payment_notice_claim.sql` was applied once. Hosted schema is `0184`. DigitalOcean app `89598ad1-65d8-47cf-8ace-3950e4ba3434` is still on deployment `2b0e6c5a-da9e-4fdd-a92a-5c40a85c8f89`, source commit `9c5e4efc8f308afefc81f68ecafba9e9bc3f1950`. The rollback deployment remains `a4289ade-fcf6-4912-aefe-54528f4402aa`. The available DigitalOcean token can read the app and cannot create a deployment. The deploy request returned 403. Vercel was not deployed. DNS, Stripe, environment keys, and scheduler settings were not changed. `scripts/approved-release.json` was not updated.

Pre-deployment checks: `NEXT_PUBLIC_SITE_URL` is unset, so `publicSiteUrl()` resolves to `https://pickuplyapp.com`. The three historical expired-payment reminders, including Joneisha's, were already `skipped`. None were pending. Local checks: unit tests 667, 666 passed, 1 skipped, 0 failed. SQL tests `0184`, `0170`, and `0055` passed, 27 tests. Typecheck passed. The production build passed. `node scripts/release-guard.mjs` passed after `0184` was applied. Dallas expansion is not in this release.

Consent: Rayquan Gibson (`99e90103-d345-4a27-926b-31a13ec95804`) and ERIC AYERS (`39cd628c-ea87-4c67-bf44-653a1913bd63`) had no later START, UNSTOP, or YES. Pickuply recorded the opt-out through `record_sms_opt_out`. Both now have `opted_out_at` set and `sms_enabled` false. No confirmation text was sent. Twilio native opt-out was left enabled.

Reconciliation: Twilio still showed 62 delivered and 5 undelivered for the 67 stale `accepted` rows. Those 67 rows were updated through the existing delivery functions. A second pass left the counts unchanged. Nine payment reminders already had `delivery_status` delivered. Katina Williams's two inbound messages were restored with the original provider SIDs and timestamps `2026-12-28T19:55:55Z` and `2026-12-28T21:20:57Z`. The restore did not create automatic replies. Historical messages, including Joneisha's expired-payment notice, were not resent. After `0184`, payment deadlines finished successfully and no expired reminder was sent.

Production still runs the old webhook code. Unsigned posts return 401. Public Twilio URL signatures still return 401. A localhost:8080 status signature still returns 200. No genuine Twilio callback has been verified on the repaired code. Live webhook verification, the DigitalOcean deploy, 30-minute post-deploy monitoring, and the approved release record are waiting on a DigitalOcean token that can create a deployment.

## Twilio webhook repair waiting for approval (2026-12-28)

The Twilio status and inbound webhooks have been failing since the DigitalOcean cutover. Twilio still posts to `https://pickuplyapp.com/api/twilio/sms` and `https://pickuplyapp.com/api/twilio/status`. Production Next.js 16.4.5 builds `request.url` from `x-forwarded-proto` and, because `trustHostHeader` is unset, hostname `localhost`. DigitalOcean runs `next start` on port 8080, so the app validated signatures against `https://localhost:8080/...`. A production probe signed for that internal URL returned 200. Signatures for the public Twilio URLs returned 401. The Twilio auth token is valid. Body parsing is form-urlencoded. Cloudflare and DigitalOcean forwarded the public requests. The local fix validates signatures against `publicSiteUrl()` plus the exact webhook path and ignores `request.url` and forwarded host headers. Unsigned, invalid, missing, and spoofed requests stay 401. Nothing was deployed. Hosted schema is still `0183`.

Since December 24 there are 136 Twilio 11200 alerts: 134 status callbacks and 2 inbound messages. Both inbound messages are ordinary texts from Katina Williams (`241ba0c5-61eb-4b65-aea7-f186c8183ff8`) on December 28. Neither is a STOP, START, HELP, or other consent keyword. Pickuply recorded 0 opt-outs since December 24. Twilio native opt-out is active: 5 outbound sends failed with 21610. Rayquan Gibson (`99e90103-d345-4a27-926b-31a13ec95804`) and ERIC AYERS (`39cd628c-ea87-4c67-bf44-653a1913bd63`) still have Pickuply consent with `opted_out_at` null, and Twilio blocked later sends to them. No outbound text since December 24 went to a profile Pickuply already marks opted out. The narrowest consent repair is to record those two Twilio blocks as Pickuply opt-outs after approval. Do not send.

Joneisha's payment window for job `3246c7af-358b-4d19-801f-1dbc19f3a8bb` closed at 12:25 PM ET on December 24. The in-app "Payment window closed" notice was created. Twilio has no expired-payment text. `claim_due_payment_reminder` skipped the pending `expired` reminder after the job left awaiting payment, before `claim_expired_payment_notice` could claim it. Local migration `0184_expired_payment_notice_claim.sql` keeps expired notices pending for that claim. The hosted database was not changed. Historical expired texts were not sent.

Read-only reconciliation since December 24: 155 `transactional_sms` rows. 67 remain `accepted` while Twilio's final status is delivered for 62 and undelivered for 5. The other stored final statuses match Twilio. 25 Twilio outbound SIDs are outside `transactional_sms`, including sign-in codes and payment reminders. `payment_sms_reminders`, `sms_messages`, and `sms_threads` deny SELECT to `service_role`. The authorized operational audit uses that role, so the reminder table cannot be read. RLS already limits authenticated reads to admins. The least-privilege repair is a security-definer audit function that returns reminder status without phone numbers. Do not GRANT SELECT and do not weaken RLS.

The idempotent backfill, after approval, updates delivery rows from Twilio by provider SID through the existing record functions, stores the two missed inbound messages without sending replies, and records the two confirmed 21610 opt-outs. It does not resend historical messages.

Local checks: `npm run test:unit` ran 666 tests, 665 passed, 1 skipped, 0 failed. SQL tests `0184`, `0170`, and `0055` passed, 27 tests. Typecheck passed. The production build passed. Local webhook probes accepted valid public signatures, rejected internal and spoofed signatures, and processed delivered, undelivered, duplicate, out-of-order, STOP, and START cases. Local schema is `0184`. Production, hosted migrations, historical records, and customer messages were left unchanged.

## Payout recovery defect closed (2026-12-24 night)

The 30-minute post-release monitoring period passed. Seven samples ran from 02:20 UTC to 02:50 UTC. Every sample returned 200 for health, home, request, and login. Signed-out `/admin/payouts` stayed a 303 to login. DigitalOcean app `89598ad1-65d8-47cf-8ace-3950e4ba3434` stayed healthy on deployment `2b0e6c5a-da9e-4fdd-a92a-5c40a85c8f89`, source commit `9c5e4efc8f308afefc81f68ecafba9e9bc3f1950`, with 1 of 1 replica ready. The deployment `updated_at` stayed `2026-12-25T01:56:40Z`, so there was no restart or replacement deploy. No pending or in-progress deployment appeared.

SMS, replacement authorization, notifications, payment deadlines, transfers, payouts, payout recovery, and auto-complete continued to finish successfully. Payout recovery finished at 02:23 UTC and 02:38 UTC. Transfers and payouts finished at 02:30 UTC and 02:45 UTC. The payout scheduler stayed current.

Captures stayed 21 jobs and 204195 cents. Transfers stayed 15 created for 114325 cents. Payouts stayed 9 paid for 83725 cents. Claims stayed 5 recorded. Allocations stayed 9 for 79475 cents, with none reversed. Enrollments stayed 21 enrolled and 2 excluded. There were no duplicate payouts, transfers, or open claims, and no `restore_error` rows. No job event was written after the deploy. Pariz remained enrolled, and payout `po_1UqJNeDGm0M28Q4cUoLJQBPC` remained paid at $148.75 with 0 remaining. Booking `6befa61e-8ccc-4416-bc95-642e0da04c55` remained completed and captured at $157.50, with $127.50 driver earnings and a succeeded $50 tip.

Vercel crons remained disabled. The previous DigitalOcean deployment `a4289ade-fcf6-4912-aefe-54528f4402aa` remained available. Vercel rollback deployment `dpl_66QNCfK41LxJ7i5YyCohxV1qdr7p` remained READY. No additional deployment, database change, or DNS change was made.

The payout recovery defect is closed. Full mode can reconsider a finished `restore_deferred` or `restore_pending` enrollment, recovery no longer restores a daily schedule while automated payouts are on, and a stuck restoration is shown on `/admin/payouts`.

## Production release, payout recovery (2026-12-24 night)

The owner approved the permanent payout recovery fix. `feat/post-delivery-tips` was merged to `main` as `9c5e4efc8f308afefc81f68ecafba9e9bc3f1950`. Migration `0183_restore_deferred_reenroll.sql` was applied once to hosted project `uyhithfdmphilleusiom`. Hosted schema is `0183`. `complete_payout_enrollment`, `payout_enrollment_queue`, `note_payout_restore_failure`, and `payout_watchdog` match the new definitions. The migration did not create a payout, transfer, claim, earning, tip, or enrollment change.

DigitalOcean app `89598ad1-65d8-47cf-8ace-3950e4ba3434` is on deployment `2b0e6c5a-da9e-4fdd-a92a-5c40a85c8f89`, source commit `9c5e4ef`. The previous production deployment is `a4289ade-fcf6-4912-aefe-54528f4402aa` at `161217e97d259465fa57a98c639591ec8c53a547`. Vercel was not deployed. The 29 environment keys, domains, and scheduler settings were left unchanged. Vercel crons remain disabled.

After the deploy, HTTPS health, home, login, and request returned 200. Signed-out visits to `/admin/payouts`, `/driver`, and booking `6befa61e-8ccc-4416-bc95-642e0da04c55` redirected to login. Unsigned cron routes returned 401. SMS, replacement authorization, payout recovery, transfers, and payouts finished successfully after the new deployment went live. There are no duplicate payouts, transfers, or open claims. Enrollments remain 21 enrolled and 2 excluded. No enrollment has a `restore_error`, so `/admin/payouts` has no recovery alert to show. A signed-in admin view of that page was not opened, because that would have required a production sign-in code.

Pariz remains enrolled. Payout `po_1UqJNeDGm0M28Q4cUoLJQBPC` remains paid at $148.75, and remaining earnings are 0. Booking `6befa61e-8ccc-4416-bc95-642e0da04c55` remains completed and captured at $157.50, with $127.50 driver earnings and a succeeded $50 tip. No customer was charged, and no payout was started.

## Release readiness withheld (2026-12-24 night)

Production release approval stays withheld. Hosted schema is still `0182`. Migration `0183` was not applied to the hosted database. Nothing was deployed. DNS, schedulers, production environment variables, and customer transactions were left unchanged.

The exposed DigitalOcean token `pickuply-release-guard` was revoked. Replacement token `pickuply-release-guard-v2` uses the same 90-day read-only scopes. The live DigitalOcean API verified app `89598ad1-65d8-47cf-8ace-3950e4ba3434`: deployment `a4289ade-fcf6-4912-aefe-54528f4402aa` is active, source commit `161217e97d259465fa57a98c639591ec8c53a547`, and `pickuplyapp.com` is an active domain. `scripts/approved-release.json` matches that deployment and commit.

The candidate branch `feat/post-delivery-tips` is `ab9236ffe9b5a57a841e5d8948f26885a5eb619d` and contains production commit `161217e`. The diff against `origin/main` is the intended 24 files. `node scripts/release-guard.mjs` now verifies the live DigitalOcean deployment and the approved record. It still refuses this checkout because the branch is not `main` and because new migration `0183` is present. Those refusals are the expected feature-branch and unapplied-migration gates.

`npm run test:unit` ran 660 tests: 659 passed, 1 skipped, and 0 failed. Targeted payout SQL tests `0165`, `0168`, `0169`, `0180`, and `0183` passed, 142 tests. Typecheck passed. The production build passed. Local schema is `0183`. The `0183` rollback restores the `0169` functions and does not delete payouts, allocations, transfers, or earnings.

The full SQL suite ran on the same local database, first with the `0183` rollback applied and then with `0183` reapplied. Schema `0182` ran 65 files and 884 tests. Schema `0183` ran 65 files and 901 tests. The only result that changed is `0183_restore_deferred_reenroll.test.sql`, which failed on `0182` and passed on `0183`. The other failing files and their assertion or error text matched on both schemas. Those failures are missing local fixtures, missing historical functions, or privilege gaps on the rebuilt local database. They are not new `0183` regressions.

The reported unpaid transferred amount of 14875 is integer cents, $148.75, from the local synthetic `0183` test. It is not a production liability. A fresh Stripe read shows Pariz payout `po_1UqJNeDGm0M28Q4cUoLJQBPC` paid. Pickuply also records it paid. Remaining transferred earnings for that ledger are 0. Migration `0183` replaces functions and records the schema version. It does not insert a payout. The local rollback kept a synthetic payout, allocation, claim, earning, and tip, then `0183` was reapplied. The live application commit skips `restore_deferred` and `restore_pending`, so schema `0183` does not break the current app during a later transition.

DigitalOcean release procedure, waiting for owner approval:
1. Refresh the DigitalOcean API token so the release guard can verify the live deployment.
2. Confirm hosted schema is still `0182` and Pariz remains paid.
3. Apply `0183_restore_deferred_reenroll.sql` only after approval. The rollback is `supabase/rollbacks/0183_restore_deferred_skip.sql`.
4. Deploy the approved commit to DigitalOcean. Do not deploy it to Vercel.
5. Watch `/admin/payouts`. Do not start another payout as part of this release.

## Pariz Evans $148.75 payout and restore_deferred fix (2026-12-24)

The owner approved one standard payout of the outstanding Ponda earning. Before sending, Stripe showed connected account `acct_1Ub29QDGm0M28Q4c` with $148.75 available and $0 pending, payouts enabled, a manual schedule with a 2-day delay, and Visa ending 8527 as the default standard destination. There was no pending or in-transit payout after paid rows on Stripe's in-transit list were retrieved. Pickuply had no open payout claim. Ledger `6dc9fef4-4e3c-4a6e-b7a5-e83409890870` still had $148.75 remaining.

The automated payout job could not select Pariz because full mode requires `enrollment.state = 'enrolled'`, and his row was still `restore_deferred` from the December 9 pilot. There is no separate admin Stripe payout button. The existing claim path was used after that one enrollment row was returned to `enrolled`. The Stripe schedule was left manual. No other driver was enrolled or paid.

Stripe accepted payout `po_1UqJNeDGm0M28Q4cUoLJQBPC` for $148.75, standard, not automatic, destination Visa ending 8527. Stripe later marked that payout paid. Pickuply recorded the same payout as paid. Connected available and pending balances stayed $0. Claim `97cadc8e-d240-4d0b-ac77-74b77c54980e` is recorded. `driver_payout_allocations` assigns the full $148.75 to ledger `6dc9fef4-4e3c-4a6e-b7a5-e83409890870`, and `ledger_payout_remaining` is 0. Enrollment stayed `enrolled`. Booking `6befa61e-8ccc-4416-bc95-642e0da04c55` stayed captured at $157.50 with $127.50 driver earnings, and its $50 tip stayed succeeded. No second payout was started. No platform transfer was created.

Read-only enrollment audit after that payout: 21 enrolled live drivers, all on manual schedules with $0 available; 2 excluded Lawrence Harvers accounts on daily schedules with $0 available; 15 connected accounts with payouts disabled for past-due requirements and $0 transferred remaining. Susana's Stripe account could not be read. No live connected account had an available balance waiting. The earlier stuck funds were Pariz's $148.75.

Local only: migration `0183_restore_deferred_reenroll.sql` lets full mode reconsider `restore_deferred` and `restore_pending` after the blocking payout or claim finishes. Recovery no longer restores a daily schedule while automated payouts are on. Restoration failures increment `restore_attempts` and save `restore_error`. A deferral that is still open 30 minutes after the payout finished is marked for admin review on `/admin/payouts`. Settlement, claim, and allocation rules are unchanged. `0183` was applied to the local database at `127.0.0.1:54322` only. Hosted schema is still `0182`. The permanent fix was not deployed.

Final local validation on 2026-12-24: `npm run typecheck` passed. The production build passed. `npm run test:unit` ran 660 tests: 658 passed, 1 skipped, and 1 failed. The failure is the live release-guard check. The approved record still names `dpl_93vXZipm4EC76gAjuTYcH2yLsory`, and live production is now `dpl_66QNCfK41LxJ7i5YyCohxV1qdr7p`. That mismatch is outside this payout fix. The expanded `0183` SQL test passed 30 assertions, including the pilot leftover, re-enrollment, open claims, failed payouts, disabled accounts, excluded drivers, unchanged remaining earnings, fees, and tips, idempotent recovery, and the 30-minute alert appearing and clearing. Two concurrent `begin_payout_send` calls opened one claim: one `send` and one `lookup`. Payout and tip SQL files `0165`, `0168`, `0169`, `0180`, and `0183` passed, 142 tests. The complete local SQL suite ran 65 files and 848 tests and failed. Older quote, email, photo, and account checks failed on the rebuilt local database. `0166` and `0167` need leftover local payout fixtures that the hosted-schema restore did not include. `historical_allocation` needs a local-only function that is not on the hosted schema. Those failures are outside `0183`.

On the local `/admin/payouts` page, a stale `restore_deferred` enrollment showed “Schedule restoration needs attention” and “The deferred payout has finished. Enrollment or schedule restoration still needs to run.” After that row returned to enrolled, the alert cleared.

Hosted compatibility: schema is still `0182`. `0183` replaces existing functions and uses columns already present on `driver_payout_enrollments`. Hosted enrollments are 21 enrolled and 2 excluded Lawrence Harvers accounts. There is no current `restore_deferred` row. Applying `0183` would not create a payout. The two excluded drivers stay excluded because the new queue still requires `excluded_at` to be null.

DigitalOcean release plan, waiting for owner approval. Do not apply `0183` to the hosted database and do not deploy until that approval.
1. Confirm hosted schema is still `0182` and that Pariz remains enrolled with the paid $148.75 payout.
2. Apply `0183_restore_deferred_reenroll.sql` to hosted project `uyhithfdmphilleusiom` in one transaction. The rollback is `supabase/rollbacks/0183_restore_deferred_skip.sql`.
3. Confirm `payout_enrollment_queue` now includes `restore_deferred` and `restore_pending`, and that excluded drivers are still excluded.
4. Deploy the matching app to DigitalOcean app `89598ad1-65d8-47cf-8ace-3950e4ba3434`. Do not deploy this release to Vercel.
5. Watch `/admin/payouts`. Do not start another payout as part of this release.
6. If the release must be undone, apply the `0183` rollback and redeploy the previous DigitalOcean build. The rollback restores the `0169` skip of `restore_deferred` and does not delete payouts or earnings.

## Production release, post-delivery tips (2026-12-23 night)

Production is deployment `dpl_66QNCfK41LxJ7i5YyCohxV1qdr7p`, aliased to pickuplyapp.com. The application release commit is `03a0358ab8099b7c80a3233150ae6b6329069ed8`. The approved record was updated in `fba344b101696de489fb03bf27dc5d58c3bc509c`. Rollback deployment `dpl_93vXZipm4EC76gAjuTYcH2yLsory` (`78a143a2ea940a157b66d7d9fdc78ac643b059f8`) remains the previous production deployment.

The official release command built from a clean `main` checkout after the release regression tests, typecheck, and the production build passed. The command first reported an uncertain deployment because `vercel inspect --json` did not include the alias and commit metadata. A later Vercel API check and `node scripts/release-guard.mjs --production-json` showed pickuplyapp.com on `dpl_66QNCfK41LxJ7i5YyCohxV1qdr7p` at `03a0358ab8099b7c80a3233150ae6b6329069ed8`. The deployment was not retried. `node scripts/release-guard.mjs --record` then accepted the record commit.

After deployment, home returned 200 and `/api/health` returned `{"ok":true}`. A signed-out visit to booking `6befa61e-8ccc-4416-bc95-642e0da04c55` redirected to login. That booking is still completed and captured at $157.50 with $127.50 driver earnings, the 7-day tip window is still open, and it has no tip row. The two historical unpaid tip rows stayed unpaid and were not charged. No customer was charged and no live tip Checkout was created. The live Pickuply webhook stayed enabled for the tip confirmation, refund, and dispute events. DigitalOcean stayed locked, `SCHEDULER_ENABLED` stayed unset, and its active deployment stayed `83901981-5e01-472a-a047-bebfe5fb01be`.

Dequese Cooper-Calloway can sign in, reopen that completed booking, and use Leave a tip. He will need to enter a card. A tip is charged only if he confirms that Checkout.

## Production recovery after www DNS verification (2026-12-22)

The approved www-only hostname check was stopped and rolled back. Production DNS now points both `pickuplyapp.com` and `www.pickuplyapp.com` at Vercel `216.198.79.1` with TTL 300. Staging remains `CNAME pickuply-z9czf.ondigitalocean.app`. No deploy, payment change, DigitalOcean setting change, or further migration was made.

Read-only audit after recovery: apex home, login, and request return 200. `/api/health` returns `{"ok":true}`. www returns a Vercel 308 to the apex. Apex, www, and staging certificates are valid. Live deployment remains `dpl_93vXZipm4EC76gAjuTYcH2yLsory`. Stripe webhooks still target `https://pickuplyapp.com/api/stripe/webhook` and `/api/stripe/connect`. Unsigned posts return 400. Twilio still posts to `https://pickuplyapp.com/api/twilio/sms` and `/api/twilio/status`. Unsigned posts return 401. Vercel still schedules `/api/cron/sms` every minute and `/api/cron/replacement-authorization` every five minutes. Those two jobs last finished at 15:01 UTC and 15:00 UTC. Database jobs last finished successfully at 15:00 UTC. DigitalOcean `SITE_LOCK` is still set, `SCHEDULER_ENABLED` is still unset, and `https://staging.pickuplyapp.com/api/health` returns 200. Staging pages stay 404 without the lock header.

Live bookings are unchanged: 3 open jobs, 1 assigned authorized hold of $157.50, and 1 disputed authorized hold of $105.00. No live job row or job event changed between 14:30 and 14:50 UTC. Stripe recorded no charges, payment intents, transfers, or payouts in that window. No `transactional_sms` row was created or updated then. The last Twilio outbound message on 2026-12-22 was delivered at 13:24 UTC.

There was a real interruption. From 14:30 through 14:38 UTC, every database HTTP call to `https://pickuplyapp.com` failed with `Couldn't resolve host name`. Those calls had returned 200 through 14:25 UTC. One 14:40 UTC call timed out, then later calls returned 200. That matches an apex DNS resolution failure, including the reported accidental apex A-record deletion. During the same window, www HTTPS failed because the www CNAME pointed at DigitalOcean before that hostname had a certificate. Direct checks of the Vercel address still returned apex 200, so the application on Vercel stayed up when a resolver already had the address. Transfers and payouts last finished at 14:15 UTC and did not finish again until after recovery. At 14:40 UTC the database wrote four `schedule_missed` admin notices for those two jobs. No transfer or payout was created during the gap. After 14:45 UTC the database HTTP calls returned 200 again.

## Post-delivery tips release preparation (2026-12-23 night)

Card re-entry is accepted for this release. Booking Checkout and tip Checkout were left unchanged: no Stripe Customer, no saved card, and Link stays hidden. Saved payment methods are recorded in `docs/SPEC.md` section 16 as a later enhancement.

Validation before the hosted apply: `npm run typecheck` passed. `npm run test:unit` passed, 650 tests with 1 skipped. The tip SQL test passed, 18 tests. The production build passed. Release-guard tests passed, 41 tests.

Migrations `0180_post_delivery_tips.sql`, `0181_tip_receipt_notice.sql`, and `0182_post_delivery_tips_ready.sql` were applied to the hosted database in one transaction and recorded as `0180`, `0181`, and `0182`. `post_delivery_tips_ready()` returns true. The two historical unpaid tip rows stayed unpaid and were not charged. Booking `6befa61e-8ccc-4416-bc95-642e0da04c55` is still completed and captured at $157.50 with $127.50 driver earnings, and it has no tip row. No customer was charged. DigitalOcean was not changed.

## Post-delivery tips, local only (2026-12-23)

Customers can leave an optional tip for 7 days after they confirm delivery. Suggested amounts are $5, $10, $20, and $25, or a custom amount from $1 to $200. The tip is a separate automatic Stripe Checkout payment. 100% goes to the driver. Pickuply takes no commission and records Stripe's fee as its own expense. The original booking payment, commission, and base driver earnings stay unchanged. A tip is credited only after Stripe confirms the payment. Unsettled tip funds stay pending until Stripe's availability date, so Pickuply does not advance them. Migration `0180_post_delivery_tips.sql` was applied only to the local database at `127.0.0.1:54322` and recorded there as `0180`. It was not applied to production. The two historical unpaid tip rows on the hosted database were not charged. Dequese Cooper-Calloway was not charged, and booking `6befa61e-8ccc-4416-bc95-642e0da04c55` was not changed. DigitalOcean stayed locked and its scheduler stayed disabled. Production deployment is waiting for approval.

Local checks: `npm run typecheck` passed. `npm run test:unit` passed, 647 tests with 1 skipped. `supabase test db` for `0180_post_delivery_tips.test.sql` passed, 15 tests. On the local app, a completed reviewed booking still offered a tip, an expired booking said the 7-day window was closed, a paid tip showed on the receipt without changing the $157.50 booking, a webhook retry returned duplicate and left one $20 tip ledger line, a declined card created no ledger credit, the assigned driver could not start a tip, and the driver saw the $20 tip separately from $127.50 base earnings with funds available December 30. An admin refund returned the $20 tip in Stripe test mode, reduced the tip ledger to $0, left the booking capture at $157.50 and base earnings at $127.50, and a second refund was refused. Stripe Checkout opened in test mode for $20. Automated card entry was stopped by Stripe's test captcha, so the successful and declined payments were confirmed with Stripe test PaymentIntents. The unused Checkout sessions were expired. A live card dispute and a transfer after Stripe settlement were not run; unsettled tip funds stayed pending and `ready_transfers` returned no rows.

Validation on 2026-12-23 evening: a previously completed local booking was reopened and showed Add a tip. A custom $7.50 Checkout charged only the tip. A suggested $10 Checkout then expired the unused $7.50 session and charged $10.00 with test card 4242. The original $51.75 booking capture and $42.50 driver earnings stayed unchanged. The driver ledger received $10, Stripe's fee was $0.59, and the driver alert said "You got a $10 tip from Casey!" The customer page and receipt showed the tip. A second paid tip row was not created. Returning from Checkout did not confirm the tip until the customer started the tip again, because Checkout had no PaymentIntent when the session was created and the return check required that id. The live site still has no tip option. Booking `6befa61e-8ccc-4416-bc95-642e0da04c55` is still completed and captured at $157.50 with $127.50 driver earnings, and it was not charged. Production was not deployed.

Return confirmation and notices, 2026-12-23 night: the booking page now retrieves the saved Checkout session and confirms a paid tip even when the session had no PaymentIntent at creation. The return page and a verified webhook use the same confirmation. A delayed confirmation shows "Your tip is being processed." The button says "Leave a tip." After a successful tip, the customer gets one in-app receipt notice and the driver gets one in-app alert. The driver text is planned from that alert and follows the existing consent, preference, opt-out, and test-account rules. Migration `0181_tip_receipt_notice.sql` adds the customer notice. It was applied only to the local database. `0180` and `0181` were not applied to production.

Local checks after that fix: typecheck passed. Tip, receipt, finance, amount, and notification unit tests passed, 49 tests. The tip SQL test passed, 18 tests, including one driver notice and one customer notice after a repeated confirmation. A signed-in customer returned from a paid $10 Checkout and saw "You tipped Screenshot $10" with the tip on the receipt and no payment button. The booking stayed $51.75 captured and $42.50 driver earnings. Stripe's fee was $0.59. A second confirmation returned duplicate and left one tip ledger line and one notice of each kind. A later signed webhook for that same payment did the same. A second $10 tip was confirmed by the local webhook before the customer reopened the booking, and the page then showed the paid tip. Refreshing did not restore the payment button. An abandoned $5 Checkout left the form available. Changing that tip to $10 expired the $5 session and opened one $10 session. A declined card left the tip unpaid and created no tip ledger line. An expired booking said the 7-day window was closed. A signed-out visit redirected to login. History showed Leave a tip only on eligible unpaid bookings, on a phone-sized screen and on desktop. The earlier $20 tip refund still showed separately, and that booking stayed $157.50 captured. Unsettled tip funds stayed pending and were not in `ready_transfers`. Local test jobs did not send a tip text. A live card dispute was not created. The driver screens were not reopened in this pass because local sign-in was rate limited; the driver alerts and ledger rows were checked in the database. Booking `6befa61e-8ccc-4416-bc95-642e0da04c55` is still completed and captured at $157.50 with $127.50 driver earnings, with no tip row, and it was not charged. Production was not deployed. DigitalOcean was not changed.

Read-only Stripe check: the live Pickuply webhook `https://pickuplyapp.com/api/stripe/webhook` is enabled and includes the tip confirmation, refund, and dispute events. The matching test-mode webhook is disabled and was not changed. The live Connect webhook is enabled for account and payout events. A separate enabled live endpoint, `https://starfish-app-cnacc.ondigitalocean.app/webhook`, listens for `checkout.session.completed` and was not changed.

Saved-card check, 2026-12-23 night: booking Checkout and tip Checkout both send only the customer email when one exists. Neither creates a Stripe Customer, neither sets `setup_future_usage`, and both hide Link. A read-only look at booking `6befa61e-8ccc-4416-bc95-642e0da04c55` found a captured live card payment with no Stripe Customer on the session, PaymentIntent, payment method, or charge, and no Stripe Customer for that profile email. The booking stayed $157.50 captured and $127.50 driver earnings. A local unpaid tip Checkout showed the $10 amount and empty card fields, with no saved card and no Link. Card re-entry is required. No live session was created and no customer was charged.

## DigitalOcean sync and staging SSL check (2026-12-22)

DigitalOcean app `89598ad1-65d8-47cf-8ace-3950e4ba3434` is now on deployment `83901981-5e01-472a-a047-bebfe5fb01be`. That deployment checked out `71c29ae6e996f598ef62be6d6ae0169dfeae413c` from `main`. The application files in that commit match Vercel production commit `78a143a2ea940a157b66d7d9fdc78ac643b059f8`. The only file difference is `scripts/approved-release.json`. The earlier in-progress deploy was left to finish; a second deployment was not started. Automatic deployment stayed off. The app is still one `apps-s-1vcpu-1gb` instance. All 29 environment keys were kept. `SITE_LOCK` is still set. `SCHEDULER_ENABLED` is still unset. Runtime logs show `scheduler disabled`. Migration `0178` was not applied again.

After the deploy, `/api/health` on the default DigitalOcean host and on `staging.pickuplyapp.com` returned 200 with `{"ok":true}`. CPU stayed about 2.3 percent, memory about 14.7 percent, and the restart count stayed 0. Home, login, and request on the default host and on staging returned 404 without the lock header. `ALLOWED_HOSTS` is still `pickuplyapp.com,www.pickuplyapp.com`, so staging pages stay closed even with a valid certificate.

IONOS, Cloudflare, and Google DNS all return `staging.pickuplyapp.com` CNAME `pickuply-z9czf.ondigitalocean.app` with TTL 300. Staging has a valid Google Trust Services certificate for `CN=staging.pickuplyapp.com`, expiring 2027-02-20. Production apex and www DNS still point at `216.198.79.1`. Live `https://pickuplyapp.com` is still Vercel deployment `dpl_93vXZipm4EC76gAjuTYcH2yLsory`.

Staging does not have the production hostname problem. DigitalOcean still reports `DomainOwnershipVerificationErr` on `pickuplyapp.com` and `DomainCNAMEMismatch` on `www.pickuplyapp.com`. HTTP to the DigitalOcean Cloudflare addresses with those production Host headers still returns Cloudflare error 1001, and HTTPS handshake for those names still fails. That is a hostname-activation failure on DigitalOcean’s ingress, not a missing staging CNAME. Production DNS was not changed. The site lock, scheduler, Vercel crons, bookings, and payments were left as they were.

## Production release, conversation photos, and Places search (2026-12-22)

Production is deployment `dpl_93vXZipm4EC76gAjuTYcH2yLsory`, aliased to pickuplyapp.com. The application release commit is `78a143a2ea940a157b66d7d9fdc78ac643b059f8`. That commit contains the messaging fix `6a555a8`, the Places debounce and quota work `66b7ffb`, the release-guard migration gate `7fc44bd`, and the Places route build fix `78a143a`. The approved record was updated in `71c29ae6e996f598ef62be6d6ae0169dfeae413c`. Rollback deployment `dpl_EVfzLD3X2XJwNn5iuRtsXVau53dK` (`f196bcb06e32f08157027e90157474e2124b6274`) remains READY.

Migrations `0178_message_file_path.sql` and `0179_message_file_path_ready.sql` were applied on the hosted database before this application release. `message_file_path_ready()` returns true. `register_message_file` still requires `message_participant`, keeps the path and MIME checks, and no longer runs `contains_contact` on the generated storage path. `post_message` still redacts phone numbers and email. The `message-files` bucket stayed private. Storage and attachment policies were not weakened.

The official release command built and deployed from a clean `main` checkout after 77 regression tests, typecheck, and the production build passed. The command first reported an uncertain deployment because `vercel inspect --json` did not include commit metadata on the first pass. A later Vercel API check showed pickuplyapp.com on `dpl_93vXZipm4EC76gAjuTYcH2yLsory` at `78a143a2ea940a157b66d7d9fdc78ac643b059f8`. The deployment was not retried.

After deployment, production still had 23 image attachments on 6 threads, 27 objects in the private `message-files` bucket, and 0 missing objects. The Dequese Cooper-Calloway and Pariz Evans assigned thread still has 9 images with Pariz as the unarchived driver participant. The Jason White and wasim keshwani completed thread still has 4 images and both participants. Service-role signed URLs downloaded all 13 objects on those two threads as JPEG bytes. No customer or driver account was signed in, no message was sent, and no booking was changed.

On the live request form, two characters made no `/api/places/suggest` call. Typing `1985 Chattahoochee` made one debounced suggest call. `Duluth` and ZIP `30096` still return the Georgia city and ZIP fallback without a Google session. A typed street with “Use this address anyway” stayed unverified with no invented coordinates. When suggest returned `googlePaused: true`, the form showed the city and ZIP fallback and the pause note. The daily Google autocomplete quota was not raised in Cloud Console from this machine. Production API keys were not replaced.

Before deployment, the two live authorized holds were $105.00 (disputed) and $157.50 (assigned). Historical captures were unchanged. After deployment and during 30 minutes of monitoring (7 samples from 05:12 UTC to 05:42 UTC), those holds, attachment counts, and payment statuses stayed the same. Every sample returned 200 for health, home, request, and login. No job event was written after deploy. Homepage, login, request, and health returned 200. Unsigned Stripe webhook posts returned 400. Unauthenticated cron routes returned 401. DigitalOcean stays locked, its scheduler stays unset, and DNS still points at `216.198.79.1`. Vercel still schedules texts every minute and replacement authorization every five minutes.

Remaining owner action: in Google Cloud project 576465675080, complete billing and raise the Places autocomplete daily quota from 100 to 500 when ready. At current debounced usage, normal monthly autocomplete and Essentials Place Details traffic should stay inside Google’s free tiers; worst-case abandoned-session autocomplete at 500 per day is about $15.57/month before any details charges.

## Street search debounce, session tokens, and quota pause (2026-12-21)

Street autocomplete already waited for three characters and already fell back to Georgia cities and ZIPs. The request form, saved-address editor, and Quick Apply still searched on every keystroke, reused one session token for the life of the field, and kept calling Google after a quota error. A typed street such as `1985 Chattahoochee` produced 16 searches. The same field now waits 450 ms, ignores a repeated query, drops a stale response, and starts a new session token after Place Details. Place Details still asks only for `addressComponents` and `location`. After Google reports a quota or rate-limit error, this server stops those Google calls until the next Pacific midnight and keeps the city/ZIP fallback. One network can make 20 street searches a minute and 150 a day. A typed street, city, and ZIP can still be saved, and an unmatched address stays unverified with no invented coordinates. Distance checks and the same-ZIP warning were not changed. The daily Google autocomplete quota was not raised in Cloud Console from this machine. The application code shipped in the 2026-12-22 production release documented above.

Local checks on 2026-12-21: two characters made no search. Typing `1985 Chattahoochee` on a Pixel 5 request form made one `/api/places/suggest` call. `Duluth` still returned the city and ZIP list. A typed Duluth street stayed unverified. `lib/maps/autocomplete.test.ts` passed. The local places Playwright test passed. Typecheck and the production build passed. Google Cloud usage, billing, and key restrictions could not be read from this machine, because the Cloud Console asked for a sign-in and `gcloud` is not installed.

## Conversation photos for customers and drivers (2026-12-21)

Drivers could not see photos that customers sent in a job chat. The files were already stored in the private `message-files` bucket, and production had 23 image attachments on job threads. The job chat pages never loaded those attachments or signed URLs, so the conversation only showed “Sent a file.” Inbox chats loaded files as separate “View file” links, without attaching them to the message, and the 10-second poll never refreshed the files or the 5-minute links. Support chat also omitted attachments. Storage stayed private. Participant and admin policies were left in place.

Job, inbox, and support chats now load conversation files as the signed-in person, show photos inside the message, and open a full-size view. The poll returns fresh signed URLs. A failed upload or a failed image load shows an error and Try again. A generated file path is no longer rejected when its random UUID happens to look like a phone number. Chat text still cannot include a phone number or email. Migration `0178_message_file_path.sql` was applied on production before the 2026-12-22 application release documented above.

Local checks on 2026-12-21: a Casey Customer account sent a photo on a local assigned test job, Screenshot Driver saw it on the driver job page, and the driver sent a photo back. Both photos stayed after reload and after the customer signed in again. The same photos appeared in `/account/messages` and `/driver/messages`. A one-second signed URL expired, and a reload created a working link. Bea Driver could not list the attachments or create a signed URL, and the conversation API returned no messages or files. Alex Admin could open the photos. After the thread was closed, the photos stayed visible. The local Playwright run used a Pixel 5 viewport. `supabase/tests/0178_message_file_path.test.sql` passed. Typecheck passed.

## Production release, admin search, and two booking texts (2026-12-20)

Production is deployment `dpl_EVfzLD3X2XJwNn5iuRtsXVau53dK`, aliased to pickuplyapp.com. The release commit is `f196bcb06e32f08157027e90157474e2124b6274`. The approved record was updated in `7cb86c3da1cbb11c291502abcffaa047179db58c`. The previous production deployment `dpl_2yUjUPxK47yzNKoME83aR8QJ2vpD` remains READY for rollback. No database migration was applied.

The official release command created that deployment from a clean `main` checkout after the permanent release guard passed. The command then reported that `vercel inspect --json` did not show the host alias or commit metadata, so it did not print the next record. A later live check showed `pickuplyapp.com` serving `dpl_EVfzLD3X2XJwNn5iuRtsXVau53dK` at commit `f196bcb06e32f08157027e90157474e2124b6274`. The deployment was not retried.

After a driver is selected, the driver still gets the existing selection text and also: “Pickuply: Update every delivery stage in the app, upload required photos, mark delivery complete, and ask the customer to confirm receipt to finalize payment.” When the driver marks delivery complete, the customer still gets: “Your Pickuply driver has marked your delivery as complete. Please confirm receipt in the app to finalize your transaction:” followed by the booking link. No text was sent during this release. Existing bookings and payments were not modified. Payment and payout workflows were not changed.

Before deployment, the three live holds stayed authorized and uncaptured: $105.00, Douglasville $63.00, and Conyers $68.25. The live captures stayed captured, including $183.75 at 2026-12-20T22:03:15.629Z, $183.75 at 2026-12-18T21:42:01.948Z, and $78.75 at 2026-12-18T20:37:41.615Z. After deployment and during 30 minutes of monitoring, those holds, captures, and the six live active bookings stayed the same. No job event was written after the deploy. Homepage, login, request, health, booking, driver, account, and admin routes answered. Unsigned Stripe webhook posts returned 400. Unauthenticated cron requests returned 401. Vercel still lists texts every minute and replacement authorization every five minutes. The scheduler run table is readable only by a real admin, and Vercel request logs returned no records, so individual cron finish times were not re-read in this pass. DigitalOcean stays locked, its scheduler stays unset, and DNS still points at `216.198.79.1`.

## Admin search, name links, and two booking texts (2026-12-20)

The owner approved this work for production, with a new driver-instructions sentence. After a driver is selected, the driver still gets the existing selection text and also: “Pickuply: Update every delivery stage in the app, upload required photos, mark delivery complete, and ask the customer to confirm receipt to finalize payment.” When the driver marks delivery complete, the customer still gets: “Your Pickuply driver has marked your delivery as complete. Please confirm receipt in the app to finalize your transaction:” followed by the booking link. That confirmation text is skipped if the customer already confirmed or the booking is no longer waiting. Pickuply does not confirm delivery for the customer. The driver still cannot start until payment is authorized or paid. Each of these texts uses one stored key, so a later status change does not send the instructions text again. Both texts follow the existing consent, opt-out, preference, test-account, and platform rules. Admin customer and driver search matches name, email, and phone across all accounts, with debounce, pagination, and the existing filters. Customer and driver names in admin open the matching admin profile. No database migration is required. Payment and payout workflows were not changed.

Local checks on 2026-12-20: preflight passed against production commit `c7e76b087abde016927ba9f11acc047b37a37234`. The driver instructions text is planned only for the assigned notice. Later driver notices, including payment confirmed, en route, arrived, picked up, delivered, and completed, do not plan it again. The unique text key rejected a second local insert of the same instructions key and the same confirmation key. The full unit suite passed 637 tests, with 1 skipped HEIC conversion test and 0 failures. Typecheck passed. The production build passed with the local Supabase settings and generated 108 pages. Signed in as the local test admin, search for `Pager` returned 26 registered test customers, 25 on the first page and 1 on the second. Partial name `Case`, reversed names `Customer Casey` and `Blake Morgan`, and phones `(555) 555-0172`, `5555550172`, and `555-0172` found the matching accounts. Registration and driver-status filters stayed in place during search. A Pager result opened `/admin/customers/a2000000-0000-4000-8000-000000000001`. Support, help, feedback, and the text inbox name links opened Casey Customer `efb4e5c9-3545-4d65-a358-c8071eea5d58` and Bea Driver `895d49fb-d220-4b19-b040-bbfa0ed480a2`. A signed-in customer account and a signed-in driver home had no admin profile links. One customer search made one profiles query and did not poll. The late-pickups confirmation list stayed empty for the local test admin, because that list shows only real-lane deliveries and the test admin stays on the test lane. No text was sent. The local text log still has only one skipped message-alert row. Nothing was deployed in this local check.

## Production release, migration 0177, and one-time reconciliation (2026-12-19)

Production is deployment `dpl_2yUjUPxK47yzNKoME83aR8QJ2vpD`, aliased to pickuplyapp.com. The release commit is `c7e76b087abde016927ba9f11acc047b37a37234`. The approved record was updated in `c1cfc877c75fddfb79b2ddafc084182c24589dd3`. Previous production deployment `dpl_AcProMutAiuUppRbyBc2iZVBs8jB` and rollback deployment `dpl_BsGCTPR3DUTKZMXss3AKrvq2WXb3` both remain READY.

The one-time reconciliation command deployed from a clean `main` checkout. It refused the first run because production `tsconfig.json` still had the already accounted `supabase/deferred` exclude, and because a clean checkout had no generated Next types. The command now accepts only that accounted tsconfig difference and runs `next typegen` before the existing checks. The permanent release guard was not weakened. After the successful deployment, the one-time command is closed because production is no longer `dpl_AcProMutAiuUppRbyBc2iZVBs8jB`.

Migrations `0173` through `0176` were already present as objects. Their history rows were recorded without rerunning the SQL. Migration `0177_reliable_trip_miles.sql` was applied in a short transaction. `set_job_trip_miles(uuid, numeric, text)` still returns void, remains security definer, and stores a null distance for a rounded zero or a same-ZIP centroid collision. Historical distances were not rewritten: 11 jobs still have 0 miles and 31 still have a null distance. Existing bookings were not modified.

Before deployment, the two live holds stayed authorized and uncaptured: Douglasville $63.00 and Conyers $68.25. The two December captures stayed captured: $78.75 at 2026-12-18T20:37:41.615Z and $183.75 at 2026-12-18T21:42:01.948Z. October payment records were left unchanged. After deployment and during 30 minutes of monitoring, those holds and captures stayed the same. Homepage, login, request, health, booking, driver, and account routes answered. Unsigned Stripe webhook posts returned 400. Scheduler jobs kept succeeding. DigitalOcean stays locked, its scheduler stays unset, and DNS still points at `216.198.79.1`.

## Local booking prompt and trip distance (2026-12-18)

This work is local only. Nothing was deployed, and migration `0177_reliable_trip_miles.sql` was not applied. After a successful card hold, the customer sees an optional dialog. The message is a blank template with only the driver's name filled in. Send message stays off until the customer adds a detail, posts that text once, and opens the chat. A failed send can be tried again. Not now closes the dialog. Neither action changes the booking or the price. The Stripe test-mode browser run could not start: Docker is not running, so the local database is down, and the checkout Stripe secret is a live key. The test was added and was not executed. Migration `0177` was not applied. A paid booking keeps a full-width Message button. A driver who is about to start the trip sees a reminder to confirm those details, and Start trip still works. Changing a city or ZIP clears a previously verified pin. Two different cities with the same ZIP show a warning and do not block the request. A stored trip of 0 miles, or any distance that rounds to 0, is shown as unavailable. The release guard was not changed. Live upload metadata is still `ba8edbd` while the approved record is `5ef222e`, so the next official release is the step that closes that mismatch. DigitalOcean stays locked, its scheduler stays unset, and DNS is unchanged.

## Local admin badges and text idle check (2026-12-18)

This work is local only. It is not deployed, and it adds no migration. The admin navigation now counts badges from a narrow query. The overview, requests, and drivers pages still load the detailed dashboard. Other admin pages no longer load up to 2,000 jobs, 2,000 drivers, 5,000 offers, 5,000 request photos, and 5,000 status events just to draw the badges. The minute text job no longer treats an assigned authorized booking as work by itself. It stays on the full path when an acknowledgement, pickup, delivery, or support reminder is actually due, and a failed check still keeps the full path. Rollback is to point the admin layout back at `loadAdminDashboard` and to restore the two earlier existence checks in `smsDrainIsIdle`. DigitalOcean stays locked, its scheduler stays unset, and DNS is unchanged.

## Production source recorded (2026-12-18)

The read-path files and migration `0176_read_path_and_cron_retention.sql` are commit `5ef222e893efee4adfdf1f1d1c82767d9e91374e`. That commit is the application source uploaded as production deployment `dpl_AcProMutAiuUppRbyBc2iZVBs8jB`. The upload metadata still says `ba8edbd73a82be108d7814a2423ffed76a17d414` because the files were committed after the upload. No second deployment was made. The approved release record names `5ef222e` and `dpl_AcProMutAiuUppRbyBc2iZVBs8jB`. Rollback deployment `dpl_BsGCTPR3DUTKZMXss3AKrvq2WXb3` is the previous production deployment. DigitalOcean stays locked, its scheduler stays unset, and DNS stays on `216.198.79.1`. The current schedule is in `docs/SCHEDULER.md`.

## Micro baseline and local read-path work (2026-12-18)

Supabase was upgraded from Nano to Micro before this check. Postgres restarted at 6:18 AM Eastern. Shared cache is 256 MB and the planner cache estimate is 768 MB, which matches Micro. The database is 60 MB. Over 15 seconds it read 125 pages from disk, served 11,633 from cache, and committed 136 transactions. Eighteen connections were in use of the 60 cap.

The homepage, login, Auth, and storage answered. Both health checks returned `ok: true` in under half a second. Supabase status was operational. All nine saved job results were successes after the restart. The three assigned bookings are still authorized: Dallas $183.75, Douglasville $63.00, and Conyers $68.25. Stripe still shows those three holds and has collected nothing. The Twilio account is active. No text was sent. DigitalOcean is still locked and its scheduler is still off. DNS was not changed.

Migration `0176_read_path_and_cron_retention.sql` is applied on the hosted database. It added the unread-notification index, the queued-text index, and `my_message_unread_count()` for signed-in users only. It scheduled `pickuply-cron-history` for 7:15 UTC daily and did not delete any cron history. The estimated history size stayed about 43,207 rows. The first delete is the next 7:15 UTC run. Production is deployment `dpl_AcProMutAiuUppRbyBc2iZVBs8jB`, aliased to pickuplyapp.com. The source commit is `5ef222e893efee4adfdf1f1d1c82767d9e91374e`. The upload metadata still names `ba8edbd73a82be108d7814a2423ffed76a17d414`. Vercel now schedules only texts every minute and replacement authorization every five minutes. Notifications and funnel cleanup stay on the database timers. Financial schedules were not changed. DNS still points at `216.198.79.1`. DigitalOcean stays locked, with the scheduler unset.

Before the deploy, unit tests passed 615 with 1 skipped, the typecheck passed, and `next build` passed. Supabase status was operational. An 8-second database sample read 0 pages from disk and served 28,114 from cache. The infrastructure charts for CPU, memory, and the disk budget were not available. No job had been updated in the previous 15 minutes. The only `awaiting_payment` row is a cancelled October request. The three assigned holds stayed authorized and uncaptured: Dallas $183.75, Douglasville $63.00, and Conyers $68.25. Production was then watched from 11:44 UTC to 12:15 UTC. Every sample returned the new homepage, a healthy app check, and healthy Auth. No scheduled job recorded a failure, no message was created, and no job changed.

The minute text job returns before the driver match only when every source it sends from is empty, including assigned paid bookings, so the three current bookings keep the full path. A failed idle check also keeps the full path. Screen polls pause in a hidden tab, wait 15 then 30 seconds after a failed read, and slow down only while Realtime is connected. Alert events are filtered to the signed-in user id. Offer rows have no customer column, so that subscription stays limited by row security. The homepage caches the three published articles for 10 minutes and shows “Live updates are unavailable” when that read fails. The delivery count was already cached for 15 minutes. Payment deadlines, captures, transfers, and payouts do not use the screen backoff.

A visible admin tab still reloads the full needs list every 30 seconds, because the navigation badges come from that list. A hidden admin tab no longer refreshes. The remaining admin saving is a small badge query instead of reloading up to 2,000 jobs, 2,000 drivers, 5,000 offers, 5,000 request photos, and 5,000 status events. The remaining text saving is a tighter idle check that can skip the driver match when an assigned booking has no acknowledgement or pickup text due. That check has to match the reminder rules exactly, so it was left for a separate change.

Supabase does not allow an index on `cron.job_run_details`. The supported cleanup is the scheduled delete. Rollback of the app is the previous production deployment `dpl_BsGCTPR3DUTKZMXss3AKrvq2WXb3`. Rollback of the migration is to unschedule `pickuply-cron-history`, drop the two indexes, and drop `my_message_unread_count()`. Nothing was deleted, so there is no history to restore. Putting the two Vercel cron entries back would restore the duplicate schedules.

## Pre-cutover check (2026-12-17)

The running DigitalOcean container started at 15:40 UTC with the scheduler disabled. Both live webhook signing secrets are on that active deployment. Production `pickuplyapp.com` still returns 200 from Vercel. The apex and www records still point at `216.198.79.1`. Their TTL is still one hour because this machine has no IONOS login. DigitalOcean has not issued the certificate: the domain does not point at the app yet. Mara Miske's booking is still assigned and authorized, with the card hold uncaptured. DNS destinations, the site lock, the scheduler, Vercel schedules, and Vercel billing were left unchanged.

## Production settings prepared on DigitalOcean, DNS unchanged (2026-12-17)

The DigitalOcean app was rebuilt from `ba8edbd` with the production browser settings. `SITE_LOCK` stays on and `SCHEDULER_ENABLED` stays unset. `ALLOWED_HOSTS` closes the temporary address for pages and API routes even when the lock header is present. Health checks stay open. The custom domain is attached, but its certificate is not issued and DNS still points at Vercel. The two live Stripe webhook signing secrets are now stored on DigitalOcean as runtime secrets. DNS has not moved.

## Scheduler lease applied, container still off (2026-12-17)

Migrations `0173_scheduler_lease.sql`, `0174_scheduler_lease_guard.sql`, and `0175_scheduler_health_http.sql` are on the hosted database. They add the lease table, the claim and release functions, and a health read. They do not change job rows, payments, or the existing timers. The service role cannot update the lease table directly. Four simultaneous claims produced one winner, a dead owner kept the lease until it expired, and a direct update was rejected. The table was emptied afterward. `SCHEDULER_ENABLED` stays unset. The container is prepared to run only texts and replacement authorization, because notifications and funnel cleanup already run from the database and the current Vercel deployment does not take a lease.

## In-container scheduler, not activated (2026-12-17)

The DigitalOcean app remains one $12 container. `SCHEDULER_ENABLED` is unset, so the new supervisor does not call any job. The supervisor can run the four schedules that Vercel runs: texts every minute, notifications and replacement authorization every five minutes, and funnel cleanup in the 04:00 UTC window. Payment deadlines, delivery capture, driver transfers, bank payouts, and payout recovery stay on the hosted database schedule. Each route takes an atomic database lease when migration `0173_scheduler_lease.sql` is applied. That migration is not applied. A missing lease function keeps today's behavior. A held lease skips the overlapping call. Stripe capture, transfer, payout, replacement authorization, and payment-deadline cancellation keep their own idempotency keys. Quiet hours remain 8:00 a.m. to 9:00 p.m. Eastern, including the daylight-saving change. A `SITE_LOCK` value can close a temporary host except for `/api/health`. It is unset, and the current DigitalOcean deployment does not contain this lock yet.

## Fairburn quote repair (2026-12-13)

Fairburn `75cb9dd8-2956-4ce8-a9e4-74b1d629874e` was rechecked before the repair. It was open, unpaid, and had no assigned driver. Christopher's $68.25 offer was still chosen and Pariz's $105.00 offer was still declined. Both drivers were active, online, not suspended, and the offers were not withdrawn, expired, or waiting for reconfirmation. Those two offers are active again. David's $86.47 offer was already active and was not changed. The saved booking total of $68.25, including driver pay, platform fee, and service fee, was cleared. The 15% commission rate stored on the request was left as the rate, not a dollar total. No text was sent. The other five December requests were not changed. No genuine request has been created since production deployment `dpl_BsGCTPR3DUTKZMXss3AKrvq2WXb3`.

## Booking validation (2026-12-13)

The isolated local Stripe test stack authorized a card and captured nothing. A declined card can be retried, an abandoned checkout can be started again, a payment that arrives after the window closes is released, and two selections at the same time produce one assignment. The reminder scheduler processed due, no-consent, and expired reminders once and did not send a second copy. A withdrawn or unavailable offer no longer blocks a lower-price text.

`0171_release_clears_price.sql` lets a closed payment window clear the saved price. The service role still cannot set a new price. `0172_payment_reminder_claim.sql` fixes the reminder claim, which stopped on an ambiguous column and left due reminders unsent. Production is commit `1f7c4060f695a2cec4436bdd90e9669c95c719e6`, deployment `dpl_BsGCTPR3DUTKZMXss3AKrvq2WXb3`. Hosted migrations 0170, 0171, and 0172 are applied. No customer text was sent, no live charge was created, and the six December requests were not rewritten. Hosted payout automation was not changed.

## Booking conversion (2026-12-13)

Customers can select a driver and go straight to Stripe Checkout. The card is not described as held until Stripe confirms the authorization. A closed payment window now restores the selected quote offer and offers that were set aside only because another driver was chosen. Withdrawn, expired, unavailable, and suspended offers stay closed, and the saved price is cleared. Offer texts name the lowest total, the number of offers, and a link to that request. A cheaper new offer can text at most once every two hours and three times per request, and only for offers created after this update. Payment reminders that were already scheduled now have a sender, plus one expiration text. Quiet hours, STOP, and consent still apply. Already-skipped reminders are not sent again. Each admin request can show the booking steps. The Texts navigation shows the unread count, and a customer reply that is not STOP or START alerts the admin and links the latest open request.

Migrations `0170_booking_conversion.sql`, `0171_release_clears_price.sql`, and `0172_payment_reminder_claim.sql` are applied on the hosted database. Already-skipped reminders were not sent again, and the six December requests were not rewritten. Fairburn still needs a separate, one-time repair. No customer text was sent with this change, and payout automation was not changed. Production is commit `1f7c4060f695a2cec4436bdd90e9669c95c719e6`, deployment `dpl_BsGCTPR3DUTKZMXss3AKrvq2WXb3`.

## Support cases open from the queue (2026-12-12)

The public support cards listed the requests that need a response, but the cards were not links, so a click did nothing. Each card now opens that case. The case page shows the conversation, the customer account, the job reference, and a link to a linked booking. A reply still emails a guest or alerts a signed-in customer, and the page shows whether the email or text was delivered. Resolving a case, or replying so it no longer needs an admin, removes it from the pending count on the next load. Existing cases were not deleted or resolved by this change. Production is commit `b3c9196e91953d20384e5a93d03347a7b8f32a6e`, deployment `dpl_EpiR1yb6yy7rS97n6Bz3YrTVV9Jw`.

## Driver text pace (2026-12-12)

A new Atlanta request was texting drivers about one every twenty seconds because each short send rechecked every driver still waiting and reloaded the eligible list. The follow-up request then stopped with HTTP 508, so the rest waited for the five-minute job. Customer confirmations were already being delivered. One request now keeps sending until its time limit, a continuation no longer reloads drivers who are already queued, and the fallback job runs every minute. The carrier pace is unchanged. Opt-outs and unreachable numbers are unchanged. Production is commit `cef3f5466af478c6222ccf58c567b75f52dec2a0`, deployment `dpl_QQQdohvpWRtimfr3hc9rjuegUjnj`.

## Stage 3 full payout activation (2026-12-09)

Full mode is on. The 02:45 UTC payout run enrolled 19 live drivers, saved each original schedule as daily with a 2-day delay, and switched only the interval to manual. The delay stayed at 2 days. No payout or transfer was created. Both Lawrence Harvers accounts are excluded and remain on daily schedules. Eleven drivers with past-due Stripe requirements were left on daily schedules. Pariz's $59.50 payout `po_1UkZwRDGm0M28Q4cWnEDRxNq` is still pending, and his schedule stays manual until it finishes. The recovery run after activation restored nobody.

## Stage 3 payout rollout, not activated (2026-12-09)

Deployed commit `cf008248e9a479cc8d2581423076cd13ce7e4a7c` as production deployment `dpl_Ftx7AuFY6gtEJLnabyCakwk4Ghgf`. Hosted migration `0169_payout_rollout.sql` is applied. The operating mode is disabled and the emergency switch is off. A disabled scheduler run created nothing. The recovery run restored nobody and deferred the one open payout. The database watch and the recovery route are scheduled. Full mode was not turned on, and no live Stripe schedule was changed by this release.

The payout controls now have three modes: disabled, one pilot driver, and all eligible drivers. The migration defaults to disabled and does not turn the emergency switch on. Disabled mode cannot start a payout. Pilot mode still pays only the selected driver. Full mode enrolls a driver only after the original Stripe schedule is saved, payout history is fully allocated, and there is no open payout, claim, dispute, or recovery. It then switches that one account to a manual interval and keeps the recorded delay. A later run does not write the schedule again. Production full mode skips test accounts. The local sandbox can still enroll test accounts.

One driver's Stripe error does not stop the other drivers. The amount is still the smaller of the available Stripe balance and the unallocated transferred earnings. The payout is standard only. A confirmed paid payout does not block the next one. A real pending or in-transit payout does.

The database watch records its own heartbeat and can queue schedule restoration when automation is off or the scheduler heartbeat is stale. It does not call Stripe. The app recovery route can restore a saved schedule when the app and Stripe are reachable, and it waits while a payout is open. There is no Vault Stripe secret, so a Vercel outage cannot by itself put drivers back on their old schedules. Full mode stays off until that limit is accepted in a separate activation.

Pariz's payout `po_1UkZwRDGm0M28Q4cWnEDRxNq` was still pending at the read-only check: $59.50, standard, Visa ending 8527, fee $0.00, arrival 2026-12-09. His schedule stays manual with the original 2-day delay. No second payout was created. The $289.00 historical allocations and the new $59.50 allocation were not changed. Live connected drivers were read and not modified: 33 accounts, 32 still on daily with a 2-day delay, and only Pariz on manual. Twenty-one connected accounts have a single usable destination and no payout exception. Lawrence Harvers has two of those accounts, so both would be enrolled if full mode were turned on. Eleven other drivers stay on Stripe's own schedule because payouts are disabled or requirements are past due. Pariz stays out because his payout is still open. No live driver has unallocated transferred earnings. Taylor's $42.50 test payout is still unallocated and is not part of the live plan.

## Stage 2C pilot payout (2026-12-09)

The scheduler created one standard payout for Pariz: `po_1UkZwRDGm0M28Q4cWnEDRxNq`, $59.50, pending, Visa debit ending 8527, fee $0.00, expected arrival 2026-12-09. It is allocated to earning `82a57b83-e8cb-4fc0-b9f1-f915daf1650c`. The earlier $187.00 payout stayed paid and its $289.00 historical allocations were not changed. No new transfer was created. Automated payouts were turned off at 01:47 UTC, after Stripe accepted the payout. The 15-minute scheduler is still installed. Pariz's Stripe schedule is manual with the original 2-day delay until this payout reaches a terminal state. It then needs to be restored to daily with a 2-day delay. No replacement payout is authorized.

## Stage 2C open-payout detection (2026-12-08)

Deployed commit `ec960228ea40e3a9d5875f89068665c688ad0b7e` as production deployment `dpl_MezsTSjpThcs686VxVAJzwJDqQyF`. The scheduler was treating every payout returned by Stripe's pending and in-transit lists as still open. Stripe's in-transit list included Pariz's paid $187.00 payout even though that payout's status is paid. A confirmed paid payout no longer blocks the next eligible payout, and it is not recorded again. The scheduler retrieves a payout when its listed status does not match the list, or when two responses disagree. Only a confirmed pending or in-transit payout blocks a new one. A failed or canceled payout is still recorded through the existing return path. An unknown status, a failed retrieve, or an unfinished list blocks a new payout. Automated bank payouts stay off. Pariz remains the selected pilot. His Stripe schedule was not changed, and no payout was created. The 01:30 UTC scheduler run after this deploy returned enabled false and created nothing.

## Stage 2B pilot restriction release (2026-12-08)

Deployed commit `b9367d070c4df37a00078b1ffe84463d49ae6526` as production deployment `dpl_2wPQDce3e9g48LBfvWFGwMwKZBKk`. Hosted migration `0168_payout_pilot_restriction.sql` is applied. The pilot is empty, so nobody is eligible for an automated bank payout. A real admin can select one live driver only while automated payouts are off. Selecting a driver does not turn payouts on. The payout pass rechecks the switch and the pilot immediately before a payout is sent. Production mode does not scan test accounts. Automated bank payouts stay off. No payout scheduler was created, and no Stripe payout schedule was changed.

The three verified historical payouts are now allocated: Pariz $187.00 across the $102.00 and $85.00 earnings, Darlington $72.25, and John $29.75. The allocated total is $289.00. Pariz's later $59.50 earning remains unallocated, and Stripe still has that $59.50 available. Taylor's ambiguous $42.50 test payout remains unresolved. Running the allocation again did not create duplicate rows. The original payment, transfer, earnings, and payout amounts were not changed.

## Stage 2A local pilot restriction (2026-12-08)

Migration `0168_payout_pilot_restriction.sql` was built and tested locally before this release. The pilot starts empty, so nobody is eligible for an automated bank payout. A real admin can select one live driver only while automated payouts are off. Selecting a driver does not turn payouts on. The payout pass rechecks the switch and the pilot immediately before a payout is sent. Production mode does not scan test accounts. The local sandbox can still pay a test pilot. Automated bank payouts stay off.

The local database tests passed and rolled back: 0168 passed 41, 0165 passed 26, 0166 passed 31, 0167 passed 12, and the historical allocation test passed 23. The 0168 rollback ran inside a transaction that was then rolled back. It restored the previous payout functions and did not delete payout or earnings rows. TypeScript passed. The payout and release-guard unit tests passed 56. The production build passed, 107 pages.

Historical allocation is a separate script, `scripts/sql/allocate-verified-payout.sql`. It was tested on synthetic local rows and rolled back. It was not run against the hosted database. The read-only Stripe check still shows Pariz with $59.50 available and the earlier $187.00 payout paid. That $59.50 was not allocated.

## Stage 1 production release (2026-12-08)

Deployed commit `bf86c089bda6d483d72b7ade6d0c2590757dd2f4` as production deployment `dpl_8vNipcnxquHTXRLaMSTRs5BYq8qW`. Hosted migrations 0164 through 0167 are applied. Automated bank payouts stay off. The payout route is in the app and is not in `vercel.json`. The hosted `pickuply-payouts` job was not created. No Stripe payout schedule was changed.

Checks before deploy: TypeScript passed, the production build passed, unit tests passed 569 with 0 failed and the existing HEIC skip, and database tests 0164 through 0167 passed 87 of 87 and rolled back. The four rollback scripts ran in reverse order inside rolled-back transactions. A stored one-pixel PNG was signed by a local admin and the downloaded bytes matched. A person who is not on that thread could not sign it. The release guard accepted the commit only after those hosted objects existed and the switch was off.

## Payment browser investigation, not a release (2026-12-08)

The unconfirmed-delivery and expired-authorization failures were the test fixture. It moved `updated_at` back 25 hours and left `delivered_at` at the delivery time. The current capture rule waits 24 hours from `delivered_at`. The cron still returns ok when nothing is eligible, so nothing was captured and the expired-card alert was never created. Aging `delivered_at` made both checks pass. The hosted database, through migration 0163, uses the same rule. It has 5 captured non-test payments, no delivered authorization past the 24-hour window, no captured non-test job missing earnings, and no capture-expired alert. No production row was changed.

Each payment scenario now uses its own local customer, 5555550301 through 5555550314. The 10-request daily limit was not changed. A rolled-back check still rejects the 11th request. All 14 payment scenarios passed: the captured-job result is from the earlier run, and the other 13 were run after the fixture and customer split. Admin returned-funds and conversation checks passed on a separate admin session. The local baseline is unchanged: $197.25 transferred, $157.25 paid, $40.00 pending, $0.00 unallocated, the $100 ambiguous exception still open, and automated bank payouts off. No commit and no deploy.

## Browser payout check, not enabled (2026-12-08)

The seven-minute Set up payouts wait was the test looking for a button named "Set up payouts" after the driver already had a saved sandbox account. The page shows "Finish payout setup" in that case. Stripe retrieve, capability update, and the onboarding link each returned in about a second. One sandbox account was reused. A second click did not create another account. Automated bank payouts stay off.

The full payment browser run passed the captured-job test. The next test left the payment authorized after the waiting-period cron. The expired-authorization test did not record its alert. The other tests stopped because the local customer reached the 10-request daily limit. That limit was not changed.

## Payout schedule gate and test cleanup, not enabled (2026-12-08)

Pickuply starts a bank payout only when Stripe reports that connected account's payout schedule as manual. Daily, weekly, monthly, and any schedule Stripe does not confirm are skipped. The skip reason is stable, so a repeated run does not open a second exception. If Stripe cannot be read, no payout is started and the next run can try again. Pending and in-transit payouts are still recorded. The code does not change a Stripe payout schedule, and it does not change transfers. Automated bank payouts stay off.

The payment-test cleanup now deletes only job ids created by that test run, and only on 127.0.0.1 port 54322. The three screenshot jobs already lost their event history in the earlier cleanup. Those events were not recreated.

## Returned-funds check, not enabled (2026-12-08)

An admin can press "Check returned funds" on a bank payout that was paid and then failed. The action reads that payout's failure balance transaction from the driver's connected Stripe account. It records the money as available only when Stripe says the transaction is available, matches the payout, and matches the amount. A later check cannot clear a confirmed available result. The original payout, amount, and booking lines stay. The action does not start a transfer or a bank payout. A Stripe error leaves the row unchanged. Each check is written to the audit log. A test admin cannot check a live payout.

Migration `0167_confirm_returned_funds.sql` is applied on the local database only. The rollback is `supabase/rollbacks/0167_remove_returned_funds_check.sql`. It drops the function and does not delete payout rows. The local test passed 12 of 12 and rolled back. The payout scheduler now also sees in-transit bank payouts, so it does not start a second payout while Stripe already has one pending or on the way to the bank. Automated bank payouts stay off. The hosted database was not changed. No commit and no deploy.

The local synthetic payout was shown as returned so the driver earnings screen could be checked, then restored: $157.25 paid, $40 pending, $197.25 transferred, the $100 ambiguous exception still open, and the switch off.

## Payout returns, not enabled (2026-12-08)

A bank payout can move through Stripe's five statuses: pending, in transit, paid, failed, and canceled. A paid payout becomes failed only when Stripe supplies a failure balance transaction for a later bank return. A later pending or paid event does not undo a verified failure. Duplicate events do not add a second exception or a second booking line. The original payout, amount, and booking allocations stay. The active allocation is reversed, so the failed amount leaves the successful bank-payout total and stays on hold until the returned funds are available and an admin resolves the exception. The return does not start another transfer or bank payout. Funds come back to the driver's Stripe account, not to Pickuply's platform balance.

Migration `0166_payout_returns.sql` is applied on the local database only. The rollback is `supabase/rollbacks/0166_restore_payout_status_rules.sql`. It restores the older status rule and does not delete payout or earnings rows. The local test `supabase/tests/0166_payout_returns.test.sql` passed 31 of 31 and rolled back its changes. Automated bank payouts stay off. The hosted database was not changed. No commit and no deploy.

## Payout visibility, not enabled (2026-12-08)

Admin payout cards now show the driver, the Stripe payout id, the masked bank, the start time, Stripe's expected arrival date, and each booking with its city and ZIP, earnings, and transfer id. The payout total is the payout amount. Booking lines are not added on top of it. An open exception shows the driver, amount, payout id, reason, detection time, and that it stays out of allocated earnings. The $100 ambiguous payout is still unresolved. Driver timeline headings match the current step. A paid heading appears only after Stripe marks the payout paid, and that line says it is Stripe's record, not confirmation the driver's bank posted the money.

Automated bank payouts stay off. No payout amount, eligibility rule, schedule, or retry rule changed. A missing bank account is reported with one stable reason, and a repeated notice does not open another exception. Migration 0165 was not edited. The local database test now has 26 checks and passed. The hosted database was not changed. The current production deployment is commit `0c55b87cb749b065b354a51c7fe7a098d33bcdd9`, deployment `dpl_4hQQnZTycC2m4SzdBijCnXxNHRiX`. GitHub `main` is still `f5f3238e7ea6e7e7065d42a0b6c6d572908cb981`, so the release guard blocks a release until that deployed commit is on GitHub. No deploy and no commit.

## Automated bank payouts, not enabled (2026-12-07)

Standard bank payouts can run from a driver's available Stripe balance after the earnings are transferred. The job is separate from transfers and stays off until a real admin turns it on. One payout can include several jobs. An unclear historical payout is left for review instead of being guessed. Pariz's $187 and Darlington's $72.25 are the unique-match examples. The earnings page shows the Stripe timeline and does not call a transfer a bank deposit. The transfer text no longer says the payout was sent.

Migration `0165_driver_bank_payouts.sql` is applied on the local database only. It is recorded as version `0165`. The automated switch is off. The local database test `supabase/tests/0165_driver_bank_payouts.test.sql` passed 16 of 16 and rolled back its rows. The rollback `supabase/rollbacks/0165_restore_manual_payout_records.sql` was run inside a transaction that was then rolled back, so the local migration stayed in place. Hosted apply, live payouts, schedule changes, texts, and deploy are not part of this step. The rollout is in `docs/PAYOUTS.md`.

## Admin conversation history, not deployed (2026-12-06)

Admin Messages opens on All conversations. Active threads stay first. Completed, cancelled, and archived threads stay in the list, with filters, search, and 25 rows per page. A closed thread stays read-only. Test threads stay hidden unless test data is included. Deleted-message audit and the one-hour admin file links are unchanged. Cancellation review and payment rules are unchanged and saved under `supabase/deferred/cancellation-review/` for later. They are not part of this migration.

Migration `0164_admin_conversation_history.sql` is applied on the local database only. It is not applied to the hosted database. The rollback is `supabase/rollbacks/0164_restore_open_message_list.sql`. No production deploy and no change to existing bookings or payments.

## Admin conversation files and message hiding, not deployed (2026-12-04)

Admins can see conversation photos inline, open the original file, and hide one customer or driver message. The row stays, with the admin and time in the audit log. Customers and drivers no longer see that message or its file. Proof photos are unchanged. A queued message text or unread reminder for that message is marked skipped and is not sent. This is migration `0163_admin_message_controls.sql`. The local database on port 54322 has 0160, 0161, 0162, and 0163. Hosted production already had 0160 through 0162. 0163 was not applied to the hosted database. The rollback is `supabase/rollbacks/0163_restore_message_visibility.sql`.

Participants cannot read the messages table directly, so the attachment policy uses `message_is_visible` instead of selecting that table. A signed file link that was already issued stays usable until it expires. Storage does not check the deletion again. New customer and driver links last 5 minutes. New admin links last 1 hour. After deletion, a customer or driver cannot request a new link, and an admin still can. Shortening the admin link from 1 hour to 5 minutes is the recommended mitigation. No new storage system was added.

`npm run preflight` refuses a checkout that does not contain the production commit recorded on `origin/main`. The release guard calls the same check and still does not deploy or apply migrations. It also refuses 0163 until the hosted database reports `message_controls_ready()`.

## Internal payout wait removed (2026-12-03)

Drivers no longer wait on an internal clock before a transfer. A completed-delivery count does not create a waiting period. Earnings become eligible for transfer after the customer's payment is captured and Stripe makes the funds available. An eligible Connect account, an open dispute or blocking problem report, and the existing transfer claim still apply. Pickuply does not advance the transfer from its own reserves. The transfer job stays on its 15-minute schedule. No transfer was sent.

Migration `0162_remove_payout_wait.sql` was applied after a rolled-back trial. It adjusted two pending earnings: Pariz Evans's $102.00 for Yvonne Dixon and $85.00 for Adeyemi. Their amounts, capture times, and completion times stayed the same. Both remain pending until Stripe funds are available at 7:00 PM Eastern on December 3, 2026. No transfer was sent. Seven previously transferred earnings, totaling $378.25, were unchanged. The rollback is `supabase/rollbacks/0162_restore_payout_wait.sql`. The application is production commit `18363c850f566b5eaed81a276b34e94e8854c860`, deployment `dpl_FhPe8J8eSsBZ3kEFjHs3BeReTYe8`. It became ready at 10:06:18 AM Eastern on December 3, 2026. Payments stayed live. No manual transfer was sent.

## Driver item descriptions (2026-12-02)

Eligible drivers can see the customer's item description before they send an offer. Available-job cards stay compact, with the service, city and ZIP, trip distance, and pickup time. The description is on the listing that opens from View Details, and it stays on that page above the offer form. Quantity, size, handling, materials, instructions, request photos, city and ZIP, trip distance, and the schedule are on those same screens. A missing quantity says "Quantity not listed". A missing size says "Size not listed". The privacy line is "Exact addresses and customer contact details are available after assignment."

The database removes phone numbers, email addresses, street addresses, gate codes, and unit numbers from that text before it leaves the feed. Exact addresses, names, phone, email, and access notes stay off the feed. Existing open requests are included. Customers do not need to post again. Migration `0161_driver_listing_text.sql` is applied. A rolled-back trial ran first, then the same checks passed inside the transaction that was committed. No booking row changed. The previous function definitions are saved in `supabase/rollbacks/0161_restore_previous_feeds.sql`. The application is production commit `5e7bcb532b91527e51fa75e1a2d11b5d0c73833b`, deployment `dpl_8oy9rN4gge3TvLiEppziu7bjQowo`. It became ready at 8:41:51 PM Eastern on December 2, 2026. Available-job cards are compact. Migration 0161 stays applied. Payments stayed live, booking texts stayed on, and checkout protection stayed in place.

"About 0 mi from you" is a real rounded distance. For the Marietta 30008 pickup, 74 active approved drivers are more than 0 miles away, one driver has no home location, and one driver's home ZIP centroid rounds to 0 miles. A missing location already says "Distance from you not listed". The distance math was not changed.

## Homepage delivery count (2026-12-02)

The homepage hero shows “120+ Deliveries Completed” under the Post a pickup button, with the card line directly beneath it. Both lines use the Pickuply green. The delivery line is 22px on a phone and 24px on a larger screen, and the card line is 18px and 20px. The icons are 28px. The 120 includes deliveries finished outside Pickuply and the two genuine platform completions already captured by 8:39 PM Eastern on December 1. Those two are not added again. A later genuine completion, with a captured payment and a completed status, raises the number. Test bookings, cancelled requests, and unfinished deliveries stay out. The count is cached for 15 minutes, so the homepage does not read the database on every visit. A failed read keeps 120. Production commit `d64d56b7218fc6b7bdbd63e6419e41d39c556a13`, deployment `dpl_CJapwNFVPJcm91CUmyPXSvQPmhuK`, became ready at 1:20:11 PM Eastern. No migration. Checkout, payments, payouts, texts, and existing bookings were not changed.

## Checkout can start again (2026-12-02)

Ordinary checkout no longer asks Stripe for incremental card authorization. This Stripe account rejects that feature with `payment_intent_invalid_parameter`, so the payment page never opened. A higher-price driver replacement still tries to raise the existing hold. When that is unavailable, it uses a new manual authorization and does not send the rejected feature. The original hold stays in place until the new one succeeds.

A second tap while checkout is starting shares that attempt for 15 seconds. The button shows "Starting secure checkout..." and ignores another tap until the first one finishes or fails. A saved checkout page is reused. A failure is logged with the booking, attempt, Stripe error type, code, and request id. Card numbers, secrets, and checkout links are not logged. The customer still sees "The card checkout could not be started."

Migration `0160_checkout_claim.sql` is applied. The application is production commit `929f0a6a628612d1daec65433f3d01d0c5f8a015`, deployment `dpl_GfnyHxNvBAFagbCMggQutUn7Ddyj`. It became available at 12:11:26 PM Eastern. The normal two-hour payment window is unchanged. Adeyemi's booking stays assigned to Pariz Evans at $105. Her payment deadline is 2:11:26 PM Eastern on December 2, 2026. No checkout session or card hold was created for her. Pariz's pending $102 payout is unchanged. Booking texts and message texts stay on.

## Adeyemi checkout investigation (2026-12-02)

Read-only. Adeyemi chose Pariz Evans's $100 offer at 11:32 AM Eastern. The booking is assigned and waiting for $105 until 1:32 PM Eastern. Seven checkout attempts reached the server and Stripe created no session, payment intent, or charge. The card was not authorized. Nothing was captured, canceled, or refunded. The checkout error is discarded by the server, so Stripe's exact error code is not in the logs. The checkout request now sends `request_incremental_authorization`, which is not part of the installed Stripe API. No live checkout session has been created since that line was added.

## Message texts (2026-12-02)

A customer message now texts the driver, and a driver message now texts the customer, through the same outbox as booking texts. The first text in a conversation goes out immediately. Another text to the same person in that conversation waits five minutes, and a suppressed text does not move that window. The message itself is saved even if the text cannot be sent. The text does not include the message, a phone number, or an address.

This also covers a conversation with a driver who has an active offer before anyone is booked. An archived conversation, a withdrawn or expired offer, a cancelled request, and a driver who was replaced do not send a text. Each driver only hears about that driver's own conversation.

The 30-minute unread reminder now includes those offer conversations. It still sends once per unread stretch, waits from 9 PM to 8 AM Eastern, and checks the conversation again before it sends. The immediate text does not wait for those quiet hours. Messages saved before this release are not texted and are not reminded.

The old message sender no longer tries to text a message alert, and it no longer marks that alert as sent. In-app alerts stay. Booking, payment, and payout texts are unchanged.

Migration `0159_message_sms.sql` is applied. The application is production commit `aa5a47fd34ebf48f1c9ca9c5fd53cf0103d5570b`, deployment `dpl_DAmcZXSzERyZUVAYYDxRS1vfSCDE`. Message texts were activated at `2026-12-02T15:17:51.697Z` (Dec 2, 2026, 10:17:51 AM EST). No earlier message text was queued. Pariz Evans's pending payout and Adeyemi's open request were not changed.

## Delivery confirmation and the 24-hour payout hold (2026-12-01)

A delivery waiting for the customer now appears at the top of the customer home and at the top of that booking. The customer sees the driver, the request, the delivery time, the drop-off photo, Confirm Delivery, and Report an Issue. Confirming still uses the existing confirmation and capture path. A second click does not confirm again or capture again. Opening the text link does not confirm or capture.

The delivery text links to that booking on pickuplyapp.com. A signed-out customer returns to the same booking after login. Follow-up texts go out at 30 minutes, 2 hours, and 12 hours, only while confirmation is still pending, and they wait for the 9 PM to 8 AM Eastern quiet hours. They stop when the customer confirms, reports an issue, payment is captured, or the 24-hour automatic capture time arrives. The first delivery text does not wait for quiet hours.

A driver with fewer than five completed deliveries waits 24 hours from the later of customer confirmation and payment capture. Stripe's funds date stays separate. One pending 48-hour hold was moved to that 24-hour clock. Its amount, booking, and transfer reference were not changed. No transfer was sent. The completed booking was not reopened.

Migration `0158_confirmation_and_payout_hold.sql` is applied. One pending payout was adjusted. Pickup still continues immediately after the pickup photo. The application is production commit `7bb8c3174962a91c2b827b6f753eadeeb1f26f3c`, deployment `dpl_7T3BvE458FVrXisTpVWoaGG5hkdL`. Reminder schedules were activated at `2026-12-02T02:23:35.092Z`. No earlier reminder was queued.

## Pickup continues after the photo (2026-12-01)

A driver who saves the pickup photo continues to the drop-off. The customer does not have to approve the pickup, and there is no 10-minute wait. The pickup notice remains, without a deadline. The pickup photo stays visible. A problem report still pauses the booking and blocks capture and payout. Payment rules are unchanged. Migration `0157_pickup_continues.sql` is applied. Yvonne Dixon's completed booking was not changed. The application is production commit `06539e263c964ab54047451dc9ef03cbe876f1d7`, deployment `dpl_AXnVBkvjds7mi3CNuHVoiAYRCL4H`.

## Pickup review deadlines (2026-12-01)

A driver marking an item picked up now stores the pickup time and a 10-minute review deadline in the same update. The customer can approve immediately. If the customer does not respond, the existing review close moves the booking on after 10 minutes. An open problem report stops that close and alerts an admin. A review that is missing its deadline is restored from the recorded pickup time, then uses the same close. The card is not captured and no delivery is invented. Migrations `0155_reminder_schedules.sql` and `0156_pickup_review_deadlines.sql` are applied. Reminder texts stay off. Yvonne Dixon's booking `588c21d4-47e1-4ce9-9897-7a1ee9bf6dcf` was restored from its recorded pickup. The driver then recorded the drop-off and delivery. The customer confirmed, the existing capture collected $123.89, and the $102 earning is pending the existing 48-hour new-driver hold. No transfer was sent. The application is production commit `c8ac4b35675fa85f2ede6e625b8dc70fb76ff418`, deployment `dpl_7982gjZcj4ZPhPidZKy2ZJSSdVx3`.

## Reminder texts (2026-12-01)

Offer follow-ups, scheduled driver acknowledgment, pickup reminders, unread booking messages, and support alerts use the existing booking-text outbox. They stay off until `reminder_schedules_enabled_at` is set, so older requests are not texted when this is deployed. Existing offer, driver-selected, and payment-confirmed texts are unchanged. ASAP acknowledgment texts are unchanged. Migration `0155_reminder_schedules.sql` is not applied. No text was sent and no booking was changed.



## Replacement prices and written approval (2026-12-01)

An admin can replace an assigned driver at the same total or a lower total without a new checkout. The same total keeps the current card hold. A lower total updates the customer total, driver earnings, commission, and processing fee, and delivery capture charges only that new total. Stripe releases the unused part of the hold. A higher total requires written customer approval for that booking and that total. The approval is a customer message or a written confirmation with a screenshot, plus the admin's confirmation. Pickuply then tries to increase the existing hold. The driver is assigned only after Stripe authorizes the full revised amount. If the card cannot be increased, the original hold stays and the existing checkout link is used. Nothing is captured during replacement. The old driver conversation is archived and a new one opens for the replacement driver. Migration `0154_replacement_capture_and_approval.sql` is applied. No Stripe environment variable was added. Yvonne's booking was not changed, and no live authorization, capture, transfer, or text was sent. The application is production commit `30e2510602ea94e768f7ab0ea4b3817c1ed9f59f`, deployment `dpl_Av1maAF4qtACM4cvdFtT7y7Cd4Tt`.

## Admin texts, driver replacement, and booking edits (2026-12-01)

An incoming text is stored on the existing admin text inbox, including a reply that is not tied to a booking. A normal reply is not answered automatically. STOP, START, and HELP still record consent and send the same consent replies. A duplicate provider id is stored once. A failed save returns an error so the carrier can try again. Fourteen inbound texts from December 1 were copied into the inbox with their original time, sender, and wording. None of those texts were sent again. Yvonne's booking was not changed.

An admin can replace the assigned driver when the booking is still assigned. The same customer total keeps the existing card authorization. A lower total is refused until capture can charge that lower total. A higher total asks the customer for a new authorization and assigns the replacement only after that authorization is ready to capture. The old authorization stays in place until the new one is attached. Nothing is captured by this step. The old driver conversation is archived for that driver, and the customer and admin still see it. A new conversation is used with the replacement driver.

An admin can edit the booking details. Exact street addresses stay out of an emergency driver text. The text uses the city and ZIP only, and it is sent only when an admin submits it and booking texts are on. Late pickups and driver no-shows appear on Late pickups. A driver cannot move an assigned booking to on the way while it is flagged for a new driver.

Migrations `0151_inbound_sms_save.sql`, `0152_admin_replacement_and_edits.sql`, and `0153_higher_price_replacement.sql` are applied. They do not depend on the unfinished live capture or payout change, and that change was not applied. Stripe environment variables were not changed. No capture, transfer, or new payment authorization was started. The application is production commit `18cc874fd0c95e3f41fe4dd7dc058f3666e12b91`, deployment `dpl_B28mJob4N1tZLX16mAH1q2U8qRgG`.

## Request photos allow 20 (2026-11-30)

A new request accepts 20 item photos. The customer can choose them together or in more than one selection. Photos past 20 are not added, and the form says “You can add up to 20 photos.” After a request exists, one selection accepts 10 photos and says so when more were chosen. Photos are still prepared one at a time, with a pause after every four, so a phone does not decode the whole selection at once. Previews, removal, retry, progress, and the wait before Next or Save are unchanged. File size and storage access are unchanged. Existing requests, bookings, payments, messages, and texts were not changed. The application is production commit `056de6764a728e20f7a5760884d96774ea28a123`, deployment `dpl_FhBh5i3ghXMVkHVrcE5RU8tRJBYn`.

## Request photos stay attached (2026-11-30)

A customer can choose several phone photos, including JPEG, PNG, and HEIC. Each prepared photo shows a preview and can be removed on its own. Next and Save stay unavailable while a photo is still preparing. A photo that fails stays on screen with the reason and can be tried again without choosing the photos that already succeeded. HEIC pictures are reduced on the phone before the server converts them, while conversion is on. The private photo bucket and its access rules are unchanged. No customer request was created for the test, no text was sent, and no Stripe call was made. Unit tests, the type check, and the production build passed. The application is production commit `9309c698c6f3c2cd253bfe62368fcab16ae47d81`, deployment `dpl_Ei1XrHXvopTFTyiTzjhuPsZAU5zh`. Booking texts stayed on and pilot mode stayed off. Driver pictures, bookings, and messages were not changed.

## Offer cards show the driver picture (2026-11-29)

Each offer a customer reviews now shows the same circular profile picture used after a driver is booked, beside the driver's first name. A driver without a picture shows the first letter of their first name. The offer list returns only that profile-picture path. Name, phone, email, and other driver documents stay out of the list. The customer can open the picture only for a driver who sent an active offer on their request, or who is already booked. Choosing an offer, payment, and texts are unchanged. Migration `0150_offer_driver_photo.sql` is applied. The application is production commit `6692bd9673ac9e626be6203d95f2f2f90411bd98`, deployment `dpl_DNzvRDSQ9EDsnHgqdAKR9MmHDUqd`. The Stone Mountain request's four active offers each return a profile picture, and a customer who is not part of those offers cannot see the pictures or the other driver documents. No open offer was missing a picture, so the letter fallback was not shown on a live card. The Canton booking stayed assigned with payment authorized, and its conversation stayed in place. Booking texts stayed on and pilot mode stayed off. No old text was resent and no Stripe call was made.

## Open quotes take offers (2026-11-29)

An open quote stays on the driver list when no payout is saved. Drivers submit offers. A payout copied from an earlier choice does not turn the quote into a claim, and a driver cannot claim it before the customer chooses an offer. Fixed prices still use Accept posted price. Migration `0149` is applied. The application is production commit `bf2957c2285a657833f8fa89462355781edaef1e`, deployment `dpl_2SiK8JRCX5sxTnnjYaiWRvoi3iah`. The two existing open quotes without a payout are on an eligible driver's list. The Stone Mountain request is still cancelled. It will be restored only after the customer confirms. Booking texts stayed on and pilot mode stayed off. No old text was resent and no Stripe call was made.

## Booking texts open the dashboard (2026-11-29)

Driver booking texts link to `/driver`. Customer booking texts link to `/account`. A signed-out person is sent to login and returned to that dashboard. Individual request links are no longer included in those texts. Admin texts still open the request. Payout texts still open earnings. Already sent texts are not replaced. The application is production commit `2eddf81987d3d2d8a9ca662f2c138cf7507bb2bf`, deployment `dpl_Ea3Yy9jLTDqYJYbJJ2QqeyAnwCfs`. Booking texts stayed on and pilot mode stayed off. No old text was resent and no Stripe call was made.

## Driver text chain keeps the carrier pace (2026-11-29)

A new request was writing a driver text only at the moment it was submitted, and the follow-up request was not waited on, so the serverless function could freeze before the next slice started. The five-minute schedule then became the only thing still sending. Eligible drivers are now saved in the text outbox as soon as the request is processed. Each slice submits at the registered four-second pace and the next slice is a separate authenticated request. The five-minute job remains the fallback and does not start a second chain while one is already submitting. Existing rows are left unchanged, so a driver who already has a text is not texted again. Consent, STOP, duplicate keys, and closed-request suppression stay in place. Continuation failures are logged as a reason code only. Unit tests passed, the type check passed, and the production build passed. The application is production commit `a222cfa195ce1431f4c5681674b542c4b886925a`, deployment `dpl_EuTyBkpJXfLAEmcvUxbCcgMNotaE`. Booking texts stayed on and pilot mode stayed off. No old text was resent and no Stripe call was made.

## Customer booking texts follow consent (2026-11-29)

A customer with valid booking-text consent gets request, offer, payment, trip, and cancellation texts even when the optional job-alert setting is off or missing. The request review step records that agreement only when the box is checked, and it does not change the optional setting. Promotional texts keep their own checkbox and the 8:00 AM to 9:00 PM Eastern window. Booking texts have no time window. STOP still blocks the text. A customer without valid consent gets the same update by email when email is allowed. Driver new-job texts, duplicate keys, payment rules, and delivery tracking are unchanged. Migration `0148` is applied. The application is production commit `aa10fe7fd41a19cd13a0c2fad406fbab08927a15`, deployment `dpl_4LDEcBfvxgDLc1zK1jE3Eufe83WE`. Booking texts stayed on, pilot mode stayed off, and the job and text counts were unchanged. A request-consent save was checked and rolled back, so no consent row was added. `RESEND_API_KEY` and `RESEND_FROM` are not set on Production, so the email fallback cannot send until those server-only values are added. No old text was resent and no Stripe call was made.

## Cleanup does not send cancellation texts (2026-11-29)

Delete Request on an old unassigned request was using the same cancelled status as a customer cancellation, so the booking-text pass treated it as one. On November 29 at 6:19–6:21 AM ET, three open unassigned requests were removed. Four texts were delivered: three admin alerts, and one to the Buford customer because that account's role is driver. The wording said he had been assigned. He had not. The other two customer texts were skipped because those customers have texts off. No other driver was texted. Migration `0147_cleanup_does_not_text.sql` keeps removal from creating cancellation alerts, limits a real assigned cancellation to the customer, assigned driver, and admin, and stops unsent new-job texts when a request leaves the open list. The removal payment and driver blocks are unchanged. Booking texts stay on for every eligible recipient, including outside quiet hours, and pilot mode stays off. Local database integration testing was waived by the owner. Migration `0147` is applied on the hosted database. The application is production commit `398e31437f2cf6074e6722436d2791326e0e6830`, deployment `dpl_3MLjPsppGX3rYNh45FutFP6UpCxE`. Job and text counts were unchanged, and booking texts stayed on with pilot mode off. No old text was resent and no Stripe call was made.

## Transactional booking texts (2026-11-26)

Booking texts are on production commit `1f7ef8c56bd4a496d6c81c877b597e891bfe57a4`, deployment `dpl_FMB3ZJjEjsNHgz5FJcYUUB2FsfZ5`. Migration `0146` is applied. Sending stays off, pilot mode stays on, and the outbox is empty. A stored 11-digit phone is converted to `+1` only at send time. Sign-in numbers are not rewritten. Payment, cancellation, selection, and admin alerts go out before new-job texts. New-job texts are submitted at the registered carrier pace and the next batch starts immediately, so 60 drivers are submitted in about four minutes. A request that is no longer open is not texted. A STOP stays in place until the person replies START. Each eligible driver gets one future in-app new-job alert. Older open requests are not alerted again. No text was sent.

## Landing-page load counts (2026-11-21)

Public landing pages add one row to a daily aggregate for every real visitor, whether optional cookies are allowed, rejected, or unanswered. The stored fields are the New York date, the page path, a source category, a campaign label, and the load count. The count is page loads, not people. A visitor id, session id, click id, name, email, phone, and IP address are not stored, and the count is not sent to Meta. Tag Manager and the Meta pixel still load only after Allow, and only for a profile that is not a test profile. A day keeps at most 100 campaign labels; further labels add to Other. More than 600 loads in one minute are ignored. Migration `0145_landing_load_counts.sql` is additive and has not been applied. Nothing was deployed.

## Manual production release command (2026-11-18)

`node scripts/release-manual.mjs` is the manual release path. It deploys only from a clean checkout of the current `origin/main` commit, after the release guard passes and the owner confirms that commit and the current production deployment. It uses Vercel CLI 66.2.0 once. A failed or unfinished deployment is reported and is not retried. The command prints the next `scripts/approved-release.json` only after `pickuplyapp.com` serves the new deployment. It does not write that file. GitHub Actions stays uninstalled. Nothing was deployed.

The command takes an exclusive lock at `~/.pickuply/production-release.lock` after the local checkout checks and before it reads Vercel or deploys. A second run on this computer stops when that file already exists. The lock is removed when the command finishes normally. A crash after the deploy starts leaves the lock in place. This lock covers only this user on this computer. Releases from other machines are outside it. To clear a stale lock, confirm no `node scripts/release-manual.mjs` process is running, inspect the deployment serving `pickuplyapp.com` and the newest production deployments, and investigate any deployment that was created or is still building. An uncertain deployment must be investigated before another release. Then delete the lock file and start the command again.

## Release workflow pins and preflight (2026-11-18)

The draft workflow pins `actions/checkout` to `11d5960a326750d5838078e36cf38b85af677262` (v4.4.0) and uses the installed Vercel CLI 66.2.0. Immediately before the single deploy, it refuses a commit that is already serving production, a live deployment that does not match the approved record, a commit that is no longer the `main` tip, an unfinished production deployment, an existing deployment of the same commit, or another Production release run that is still open. The workflow is still not installed. GitHub's plan for this private repository could not be read because the GitHub CLI is not signed in. Required reviewers cannot be assumed. Nothing was deployed.

## Main release workflow hardened locally (2026-11-18)

The draft workflow still lives only in `docs/release/` and is not installed. A production deploy is attempted once. If it fails or cannot be verified, the job reports every deployment ID it found, reads the deployment currently serving `pickuplyapp.com`, and stops. It does not retry, roll back, or edit `scripts/approved-release.json`. The record check refuses any commit that changes more than that file, and it refuses a record that does not match a ready deployment on `pickuplyapp.com`. A normal release still refuses a record edit. Nothing was deployed.

## Main release workflow drafted (2026-11-18)

GitHub `main` is `e70e85063d38c2b533cead27b9b3435dd2051eec`. Live production is still `58779556a9205a2982ffc7df00a56b223a420491`, deployment `dpl_Bd341qB4V2QPg99QMWJsJParw2h5`. The Vercel Git connection stays disconnected. The draft workflow in `docs/release/` is manual, requires GitHub's production environment, and deploys only the current `main` tip after the release guard passes. It does not update `scripts/approved-release.json`. A later commit that changes only that file can be checked with `node scripts/release-guard.mjs --record`. A normal release still refuses any change to the record. The workflow is not installed under `.github/workflows`. Nothing was deployed.

## Transfer recovery prepared (2026-11-18)

Driver transfers look up an existing Stripe transfer before creating one. A completed empty lookup can start the first send only when that ledger claim has never been submitted. An unknown Stripe result stays unresolved even if a later lookup is empty. A refusal Stripe returned before accepting the transfer is not sent again automatically. `reconcileUnresolvedTransfers` can record a transfer Stripe already created. It is not scheduled. No migration was added. Checkout, capture, webhooks, and payout recording were not changed. Not committed and not deployed.

## Production release guard (2026-11-18)

`scripts/approved-release.json` records the verified production commit `7d125c3f1f3c533791e60bcd6c102beb0464dd7b` and deployment `dpl_C8kdECPddNNgH9nxWzFwZLgWE77G`. The guard reads the live Vercel deployment and accepts it only when that deployment matches this record. It does not copy a new Vercel deployment into the record. A release that changes the record is refused once the parent commit already has it. `RELEASE_MIGRATIONS=approved` does not apply database changes, and new, edited, or deleted migration files block the release. If Vercel or GitHub cannot be verified, the release stops. The GitHub Actions file remains a draft in `docs/release/` and is not enabled. Nothing was deployed. Advancing the record after a future deploy needs a separate reviewed commit; the guard will keep failing closed until that record matches the live deployment.

## One open request crashes the driver detail page (2026-11-18)

Job `97b53a8e-53eb-49aa-aebb-19ad53964972` is an open junk quote from Auburn, 30011, created 2:29 AM Eastern on November 13. Piece count and item size were left empty, which the database allows. The detail page tried to read the empty size and the browser showed “This page couldn’t load.” The page now says the size and quantity are not listed. The job row was not changed. Production commit `a9081ff`, deployment `dpl_ADwKqp3gY6fhhuCUPjQ83GGrMwyh`. A signed-in driver opened the Auburn request successfully.

## Installed app chooses a home on each visit (2026-11-18)

The first `/app` fix stopped the crash, but the signed-out redirect to the homepage was saved and could be reused for a later visitor. `/app` now chooses the destination on the request itself and marks that answer private so it is not shared. A driver still goes to `/driver`, a customer to `/account`, an admin to `/admin`, and a signed-out visitor to the homepage or a safe login return path. Production commit `4c7f513`, deployment `dpl_HFxQQL4cs9pxMXVBLqRQhP2qq92U`. No migration and no payment change. A signed-in driver still has to confirm the installed app.

## Installed app opens again (2026-11-18)

Signed-in drivers opening the installed app hit `/app` and saw “This page couldn’t load.” Session loading used `Date.now()` during prerender. `/app` now waits for the request before reading the session, the same way the driver pages already do. Drivers still go to `/driver`, customers to `/account`, and signed-out visitors to the homepage. Production commit `6b16339`, deployment `dpl_GauXZPsNp5eNNtyPKwTH6QgHDqjF`. No migration. Signed-in use still needs a driver login.

## Admin Texts restored (2026-11-18)

The Texts item and `/admin/sms` are restored on production commit `a9081ff`. The inbox, compose screen, recipient selection, scheduled messages, sent messages, and conversation view are back, with the five-minute scheduler. Payment reminder sending was not restored. Migrations `0135` through `0140` are already recorded, and the existing campaigns and messages were not changed. A signed-in admin still has to open Texts to confirm the screen.

## Visit funnel filters deployed (2026-11-18)

The visit funnel on `/admin/analytics/leads` can be filtered by Eastern date, traffic source, recorded UTM campaign, service, and stage without reloading the rest of the page. A step is counted only when that step was stored. Saved requests and payment totals stay on the page-level filters. Device type is not recorded, so it is not a filter. No new migration. Production commit `a4d680a`, deployment `dpl_9f5C4tBCbfjzkZhZyhiyjLm3XnYG`. Signed-in use of the new filters still needs an admin login.

## Admin lead and conversion dashboard prepared (2026-11-18)

`/admin/analytics/leads` reads saved jobs for requests, checkout, authorization, capture, refunds, delivery, and Stripe transfers. Gross captured revenue, refunded amount, and net captured revenue are separate. Net captured revenue is gross captured payments minus refunds currently recorded on those payments. It is not profit or a bank deposit. Visit steps are stored only after analytics cookies are allowed. A rejected or unanswered choice writes no visit, step, or attribution row. Anonymous granted calls also have to pass length checks and minute, hour, and day rate limits. A click id is never treated as a campaign id. Migration `0144_lead_analytics.sql` is not applied. Not deployed.

## Upload cards restored (2026-11-18)

Photo pickers use the dashed camera card again, and form buttons show a spinner while they save. The current photo field still offers Take photo and Photo library, and it still prepares a JPEG preview. Checkout is unchanged. This restoration is production commit `dc3dd1f`.

## Request email is checked before the save (2026-11-17)

Every service requires an email. A missing or malformed address is shown under the email field, and the field is focused, before the request is sent. Surrounding spaces are removed. The database still rejects an address it cannot store.

## Request save stays successful when analytics fails (2026-11-17)

The success screen appears as soon as the database accepts the request. Analytics and draft cleanup run afterward and cannot turn a saved request into a failure. A rejection shows a short stage and database code. Emails, phone numbers, addresses, and tokens are left out. Checkout, capture, and webhooks are unchanged.

## Live payment selection deployed (2026-11-17)

Checkout, capture, refunds, deadlines, Connect onboarding, and driver transfers follow the Stripe mode. New charges use PAYMENTS_MODE, and an existing payment uses the mode saved on its row. A new live charge requires PAID_BOOKINGS_ENABLED to be exactly true. Production is c05fd8e. No migration.

## Conversion events prepared, not deployed (2026-11-17)

All four services use the same request form and the same checkout. A saved request, a live checkout session, and a verified live card authorization each push one consent-gated dataLayer event. The event id is a hash, not the job id or a Stripe id. A checkout retry gets its own id. The authorization event is named Purchase for Meta and payment_authorized for GA4, because the card is held and not yet captured. The tags for pixel 1129937532824615 are in `gtm/pickuply-conversion-workspace.json` for a new Tag Manager workspace. They are not published. Checkout keeps the live payment selection from production. A test session does not send InitiateCheckout or Purchase. Not deployed.

## Stripe key selection for abandoned-request deletion (2026-11-16)

A live Checkout session was being read with the test secret, so Stripe returned no session and the request stayed open. Verification now uses the livemode saved on the payment row. A live row is read only with STRIPE_LIVE_SECRET_KEY, and a test row uses the test secret. A missing mode or key stops the removal. Checkout, capture, refunds, and payouts are unchanged. No migration.

## Stripe id check for abandoned-request deletion (2026-11-16)

Delete Request stopped before Stripe because a real Checkout id such as `cs_live_…` or `cs_test_…` contains an underscore. The id check now allows that character for Checkout sessions, PaymentIntents, and charges, and still rejects any other shape. Stripe is still retrieved before an abandoned request can be cancelled. An open checkout, a hold, a charge, a refund, or a dispute still blocks it. No migration.

## Abandoned request deletion prepared on the security patch, not deployed (2026-11-16)

The admin request page now says Delete Request. The action cancels an eligible abandoned request, declines every active offer, and keeps the payment and audit rows. An expired unpaid checkout, a failed payment, or a cancelled payment does not block it after Stripe confirms the stored object is inactive. An assigned driver, an active hold, a capture, a refund, a dispute, a ledger row, or a payout still blocks it. Migrations 0142 and 0143 are written and not applied. The 61 database assertions passed on a disposable database. Next.js stays 16.4.5. Not deployed.

## Next.js security patch prepared, not deployed (2026-11-16)

Next.js and eslint-config-next moved from 16.4.2 to 16.4.5, the November 2026 security release. React and React DOM stay at 19.3.0. No application, payment, or database code changed. Not deployed.

## Checkout session lock prepared, not deployed (2026-11-16)

Saving a Checkout session now locks the job first. A cancelled or released request rejects the new session, and a stale attempt cannot replace a newer one. If that save fails, the Checkout page is expired. Migration 0143 is written and not applied. Not deployed.

## Abandoned checkout removal prepared, not deployed (2026-11-16)

An admin can remove an open request when its only money records are an abandoned, failed, or expired checkout, after Stripe confirms each stored object is inactive. Active holds, captures, refunds, disputes, assigned drivers, ledger rows, and payouts still block removal. Payment attempts and ledger rows stay. Migration 0142 is written and not applied. Not deployed.

## Remove from Marketplace restored, not deployed (2026-11-16)

The admin request page again shows Remove from Marketplace. It was in the November 7 release and was left out of later production builds. This commit puts that screen and server action back on production commit 6246c1f. The hosted functions already match that SQL, so no migration was applied. The button cancels an open, unassigned request with no payment, dispute, or payout record. The job, offers, payments, and audit rows stay. Not deployed.

## Customer account count on the admin dashboard, not deployed (2026-11-16)

The admin overview has one new card, Customer accounts. It counts profiles whose role is customer and whose deleted time is empty, in the same test lane as the rest of the dashboard. The number is the registered count plus the unfinished count on the Customers page when search is blank and status is not Deleted. The Customers list itself still opens on completed registrations and shows at most 200 rows. The other dashboard cards are unchanged. Not deployed.

## Driver mobile cards committed, not deployed (2026-11-15)

The driver home uses compact cards. Offer entry is on `/driver/open/[id]`. A card with a stored offer shows that status and amount, and the button says View Request Details. The written description migration is deferred. No payment or image-conversion files are in this commit. Not deployed. A signed-in phone check was not run: local Docker is off, the synthetic driver accounts are not on the hosted project, and a production sign-in would send a text.

## Driver dashboard compact cards, not deployed (2026-11-15)

The driver home lists a short card for each open job: type, cities, trip distance, distance from the driver, pickup time, and Available. The offer box is on `/driver/open/[id]`. That page uses the same `submit_offer` and `claim_job` calls. It shows city and ZIP, item size, request photos, vehicle, people, and stairs. The written description, customer instructions, and street address stay hidden until the driver is assigned. Not deployed.

## Image conversion prepared, not deployed (2026-11-15)

Uploads can be converted to JPEG when the server variable `PHOTO_CONVERSION` is `on`. Any other value keeps the previous browser upload path. This commit does not include the admin offer list. It does not change Stripe, payouts, or stored photos. No migration. Nothing was deployed.

Set `PHOTO_CONVERSION=off` and redeploy this same commit to return to the previous upload path. Redeploying the parent commit `640babe` removes the converter code. Neither rollback rewrites photos already in storage.

## Launch penalty fees validated, not applied (2026-11-15)

Migration `0141_launch_no_penalty_fees.sql` is written and not applied. Production already has `0140_operational_sms_hours`, so the earlier `0132` filename was discarded. Nothing was deployed. No live Stripe charge was created or changed. The database checks ran inside a transaction that was rolled back. Job, user, and ledger counts were unchanged afterward.

Customer cancellation, a rejected item, a customer no-show, and a driver no-show no longer set a $15 or $25 fee. Capture accepts only the agreed total on a delivered booking. The payment-deadline job cancels an uncaptured authorization when Stripe confirms the PaymentIntent is canceled. If no PaymentIntent is stored, the booking stays authorized and an admin is notified. A bank can still take time to drop the pending hold. Completed deliveries still capture the booking total. Already captured amounts and ledger rows are left in place.

The homepage and checkout both say the card is only held and that secure payments are powered by Stripe. Checkout also says the card is authorized when the customer confirms the booking, and the pickup charge is collected after delivery or automatically after 24 hours.

## Payment protection copy, not deployed (2026-11-15)

Customer-facing only. Stripe authorization, capture, refunds, cancellation, and payouts are unchanged.

The homepage now has a payment-protection band directly under the hero. The booking panel shows the same band above the button that opens Stripe Checkout. The card fields stay on Stripe's hosted page, so the band is the last Pickuply screen before card entry.

The requested checkout sentence said the card is authorized when the customer confirms a driver, and that the charge waits for the customer to confirm delivery. That does not match the code. Choosing a driver only starts the payment window. The card is authorized when Stripe Checkout finishes, with manual capture. The booking total is captured when the customer confirms delivery, or 24 hours after delivery if they do not, while the authorization is still valid. The published checkout sentence says that. The homepage still says the card is held and the customer pays after delivery, which matches that booking charge. It does not mention the separate $15 late-cancel capture, the $25 trip fee, or a driver no-show.

## Driver offers stay open during the pilot (2026-11-08)

Migration `0131_offer_stays_open.sql` is recorded as version `0131`. It replaces offer functions only. Offer rows stayed 61, and no offer status, expiry, price, or job payment field changed. Production deployment `dpl_4SyhxSh6Nik3WSzcFmtvAPdXeseR` is aliased to https://pickuplyapp.com. Git HEAD is still `61e913d`, which does not contain this change.

A driver offer no longer expires after 2 hours. It stays active until the customer chooses a driver, the driver withdraws it, or the request leaves the open state. Posted-price acceptances and counteroffers use the same rule. Admin quotes still expire after 24 hours. Prices, commissions, Stripe, and the booking lock are unchanged.

On the Marietta to Atlanta request, five accepts from five drivers are selectable. Two older accepts stay expired because those drivers sent a newer accept. Four offers closed by an unpaid booking on other requests stay expired.

## Customer notification request page deployed (2026-11-08)

Production deployment `dpl_D4iJEeHYwUH7DrAS7oDJippS9j9b` is aliased to https://pickuplyapp.com. No migration. No request, offer expiry, driver assignment, or payment row was changed.

Sade's offer alerts point at `/jobs/c9775caf-2d8b-470c-9e62-5bb8ff3b4fff`. That path is correct. A signed-out visit now goes to login and keeps that request as the return path. A signed-in customer still sees the request when every offer is past the two-hour window, with an explanation instead of an empty Offers tab. A failed offer load shows an error and a retry link. Someone else's account is told the request is not available. Push notification clicks open a full `pickuplyapp.com` address. The two-hour window, prices, and booking rules are unchanged.

## Customer notification request page, not deployed (2026-11-08)

This note is the pre-deploy record. The apply is the section above.

Sade's offer alerts point at `/jobs/c9775caf-2d8b-470c-9e62-5bb8ff3b4fff`. That path is correct. A signed-out visit could not read the request, so the page said it was not available. A signed-in visit with no offer still inside 2 hours opened an empty Offers tab. The request stays visible, expired offers are explained, and a signed-out customer is sent to log in and returned to the request. The two-hour window is unchanged. This is not on https://pickuplyapp.com yet.

## Admin offer display deployed (2026-11-08)

Production deployment `dpl_J7sx1Tg6pcgrGGKS8ytjztYr7V4V` is aliased to https://pickuplyapp.com. Git HEAD is still `b99e8dd`, which does not contain this change. No migration. Offer prices, the two-hour window, and booking are unchanged.

The admin request list and request page now show submitted offers. An offer counts as open only while the customer can still choose it. Expired and declined offers stay visible. The Marietta to Atlanta request shows the Saturday 7:32 PM and Saturday 10:44 PM acceptances as expired, and the Sunday 6:55 AM acceptance as still open. A fourth posted-price acceptance arrived at 8:28 AM and is shown as open. No driver was assigned and no payment was started.

## Admin offer display, not deployed (2026-11-08)

This note is the pre-deploy record. The apply is the section above.

The admin dashboard counted offer rows, but the request list and request page never showed them. An open request with no assigned driver said "No driver yet" even after drivers accepted the posted price. Posted-price acceptances were not filtered out. The customer offer list already includes them, and it hides an offer after its two-hour expiry.

The list and request page now show submitted offers. An offer the customer can still choose counts whether it accepted the posted price, offered, or countered. Expired and declined offers stay visible and are not counted as open. Cancelled requests show those offers as closed. The admin pages refresh on a new offer, and still refresh every 30 seconds. No migration. Offer prices, expiry, and booking are unchanged. This is not on https://pickuplyapp.com yet.

## Remove from Marketplace deployed (2026-11-07)

Migration `0130_remove_from_marketplace.sql` is recorded as version `0130`. It installs functions only. Jobs stayed 52, offers 48, payments 21, refunds 0, audits 108, profiles 89, and cancelled jobs stayed 4. The job fingerprint was unchanged. No production request was removed.

Production deployment `dpl_9LwPwQWURVGZb8ncUZpsJd2pvL8B` is aliased to https://pickuplyapp.com. Git HEAD is still `b99e8dd`, which does not contain this change. The admin request page shows Remove from Marketplace for an open, unassigned request. The button was not used.

The job row is locked before the check. The request is cancelled only while it is still open and unassigned, and open offers are closed after that. A second try records `already_removed` and does not write a second successful removal. A driver, a payment, a refund, or a dispute blocks it. The existing cancel, refund, and dispute tools are unchanged.

## Remove from Marketplace (2026-11-07)

This note is the pre-deploy record. The apply is the section above.

An admin can take a posted request off the driver list when it has no driver and no money record. The request is marked cancelled, open offers are closed, and the row stays. The job is locked first so a claim or a card authorization cannot land in the middle. A driver, a payment, a refund, or a dispute blocks it. The existing cancel, refund, and dispute tools are unchanged.

## Signed-in homepage and admin customer removal deployed (2026-11-07)

Migration `0129_admin_remove_customer.sql` is recorded as version `0129`. Version `0123` is still not applied. The migration installs the function only. Customer count stayed 42, deleted customers stayed 0, and the profile fingerprint was unchanged.

Production deployment `dpl_AHWevtPRKDPJ5SS1GMjkT7Midx8v` is aliased to https://pickuplyapp.com. It was uploaded from the working tree. The homepage and customer-deletion files are committed as `b99e8dd`. No production customer was deleted.

## Signed-in homepage and admin customer removal (2026-11-07)

This note is the pre-deploy record. The apply is the section above.

The homepage had its own header and always showed Sign in. The session-aware header is hidden on `/`, so a signed-in customer looked signed out and could start a second phone code. That second code is what fails: the app and the phone provider still enforce their send limits, and the earlier code is already used. The homepage now waits for the session before showing Sign in. A finished customer sees their first name, My Account, My Requests, and Sign out. An unfinished customer sees Complete your profile. Drivers and admins keep their own homes. Opening sign-in with a live session goes to the existing account and does not request another code.

Migration `0129_admin_remove_customer.sql` is local only. An admin can remove a customer with no requests, payments, refunds, or disputes. The profile stays as Deleted account, the phone is released for a new registration, and the sign-in is disabled. Customers with requests, payments, or an open dispute are left unchanged. Stripe objects are not deleted. The 14-day self-service deletion is unchanged.

`tsc --noEmit` passed. Homepage, access, and removal message tests passed. `supabase/tests/0129_admin_remove_customer.test.sql` passed, 12 tests, and rolled back.

## Registration completion deployed (2026-11-06)

Migration `0128_registration_completion.sql` is recorded as version `0128` on the hosted database. Version `0123` is still not applied. The name-backfill script was not run.

Before the migration: 42 customers, 86 profiles, 51 jobs. 18 customers already had both name parts, 19 had a partial name, and 5 had no name. After it, those counts and the name and phone-verification fingerprints were unchanged. All 18 complete profiles have `registration_completed_at`, equal to that profile's existing `updated_at`, and none of those stamps were written during the apply. The 24 incomplete profiles stayed incomplete. No name was filled in. Jobs were unchanged. The request function now calls `apply_missing_profile_name`, and both profile triggers were enabled again.

The registration app changes are on https://pickuplyapp.com. `/admin/customers` opens on completed registrations. With test accounts hidden: 11 registered and 20 unfinished. With test accounts included: 18 registered and 24 unfinished, 42 rows. Dates are calendar days, not clock times. A customer detail for an unfinished account shows Phone verified with the day and Registration as "Phone verified" with no completion day. The admin test sign-in code still verifies. An unnamed test customer's local code was rejected, so that login was not retried and no request was submitted.

## Registration completion (2026-11-06)

This note is the pre-deploy record. The apply is the section above.

Confirming a phone creates the customer before a name is saved. That is still true. `profiles.created_at` is the phone-verification time. `profiles.registration_completed_at` is set only when both a first and last name are saved, and it is not moved by a later edit. A one-word request name is stored as the first name and does not invent a last name. A request name is written inside `create_customer_request`, so a name that cannot be stored rolls the request back. A profile that already has a name is left alone.

Migration `0128_registration_completion.sql` is required before the new customer list. It does not run the name backfill. `scripts/sql/backfill-unnamed-customers-from-requests.sql` previews counts and rolls back. Hosted customers on 2026-11-06, read only: 42 customers, none deleted. 18 already have both names (7 test). 19 have a one-word name and no last name (3 test). 5 have no name and no jobs (1 test). None of the nameless customers have a request name to copy. Do not invent last names for the 19.

`/admin/customers` defaults to finished registrations. Registration not finished and All customers are separate filters. Phone verification and registration completion are shown as two dates. For people who already had both names, the completion date stored by the migration is the profile's last update time, not a reconstructed typing time.

`npm run typecheck` passed. `npm run test:unit` passed, 226 tests. `npm run build` passed. `supabase/tests/0128_registration_completion.test.sql` passed, 19 tests. `supabase/tests/0122_separate_names.test.sql` passed. The full local database suite was run against the existing local database and failed older quote, fee, message, and driver checks. Those failures are outside this change. The hosted project was not migrated.

## Production remediation applied (2026-11-02)

Production data and database functions were updated. The website was not deployed.

- The 21 open test-customer requests were marked `is_test = true` again and that change was committed. The five open real-customer requests were left alone. A before-state list is in `scripts/sql/restore-open-test-requests-backup-2026-11-02.sql`.
- Migration `0127_customer_timing_and_online.sql` is recorded as version `0127`. Version `0123` is still not applied.
- A database trigger now refuses to turn a test customer's request into a real request.
- Approved drivers can go Online with Driver Terms v2 even when license or insurance is missing or expired. Pending, missing-terms, and suspended drivers stay blocked. Document warnings stay in the local app for admin review.
- Offer acceptance was checked on production inside a transaction that rolled back: ASAP, Anytime, an open window, a future specific time, and a legacy request were accepted. A past time and a passed window were refused. Updating the passed window to ASAP then allowed acceptance. No Stripe charge or payout was created.
- `payments_mode` is still `live`. Paid bookings are not cleared for drivers with missing or expired documents. That review is still waiting.

## Remediation prepared, not applied (2026-11-02)

This note is kept as history. The production apply is the section above. The review copy of the 21-row script still ends in `rollback` so running that file does not change production again.

## Step 1 — Initial project setup (2026-10-21)

## Step 1 — Initial project setup (2026-10-21)

### What was already in the workspace

- Git repository on `main` with no commits.
- Remote `origin`: `https://github.com/joshtutu777/pickuply.git`.
- `origin/main` was gone. The remote had no files to pull.
- `docs/SPEC.md`, `docs/BUILD_PLAN.md`, `docs/PROGRESS.md`, and `.cursor/rules/` were not in the folder.

Nothing was deleted. `.git` was left in place. Next.js was scaffolded in a temporary folder because `create-next-app` will not run in a non-empty directory, then the files were moved in.

### What was built

- Next.js 16.4.2 app (App Router, TypeScript strict, Tailwind CSS 4, ESLint).
- Mobile-first homepage: headline, subheadline, supporting line, Get a price, driver link, four service cards, four how-it-works steps, and the trust strip.
- Shared header and footer. Admin is only in the footer. Terms, Privacy, and Contact are placeholder pages so those footer links do not 404.
- Placeholder routes: `/request`, `/login`, `/account`, `/driver`, `/driver/onboarding`, `/admin`, `/jobs/[id]`.
- `lib/constants.ts` with the four services, empty zones, and fee rules that do not invent dollar amounts.
- PWA manifest at `app/manifest.ts` (name Pickuply, theme color `#145a3a`, placeholder icons). No service worker.
- `.env.local.example` with empty values for Supabase, Stripe manual capture, Twilio SMS, and Web Push. No live services and no real keys.
- Playwright smoke test: homepage shows the tagline, and Get a price opens `/request`.

`docs/SPEC.md` was missing, so zones and the fee schedule are unset, and the env var names follow the services named in the Step 1 brief. Drop the spec in and those can be aligned before later steps.

### Files created

- `app/layout.tsx`, `app/page.tsx`, `app/globals.css`, `app/manifest.ts`, `app/icon.png`
- `app/request/page.tsx`, `app/login/page.tsx`, `app/account/page.tsx`
- `app/driver/page.tsx`, `app/driver/onboarding/page.tsx`
- `app/admin/page.tsx`, `app/jobs/[id]/page.tsx`
- `app/terms/page.tsx`, `app/privacy/page.tsx`, `app/contact/page.tsx`
- `components/site-header.tsx`, `components/site-footer.tsx`, `components/placeholder-page.tsx`
- `lib/constants.ts`
- `public/icons/icon-192.png`, `public/icons/icon-512.png`
- `supabase/migrations/.gitkeep`
- `.env.local.example`, `.gitignore`
- `e2e/homepage.spec.ts`, `playwright.config.ts`
- `package.json`, `package-lock.json`, `tsconfig.json`, `next.config.ts`, `eslint.config.mjs`
- `README.md`, `AGENTS.md` (AGENTS.md is the Next.js scaffold note)

### How to test

```bash
npm install
npx playwright install chromium
npm run lint
npm run typecheck
npm run build
npm run test:e2e
npm run dev
```

Open http://localhost:3000.

Checked on 2026-10-21:

- `npm run lint` passed.
- `npm run typecheck` passed.
- `npm run build` passed. `/jobs/[id]` is a partial prerender. Manifest is `/manifest.webmanifest`.
- `npm run test:e2e` passed (mobile Chrome): homepage tagline is visible, and Get a price goes to `/request`.
- Dev server: http://localhost:3000 and http://127.0.0.1:3000.
- These routes returned 200: `/`, `/request`, `/login`, `/account`, `/driver`, `/driver/onboarding`, `/admin`, `/jobs/demo-123`, `/terms`, `/privacy`, `/contact`, `/manifest.webmanifest`, both icons.
- `.env.local` matches `.gitignore` rule `.env*`. `.env.local.example` is not ignored.

### Not done

- No Supabase, Stripe, Twilio, or other live connection.
- No service worker.

Step 1 was committed and pushed to `origin/main` after this log was written (`77c7d95`, message “Step 1: project setup, homepage, spec, and Cursor rules”).

## Step 2 — Request form on this device (2026-10-21)

The form at `/request` works without Supabase, Stripe, or Twilio. Nothing is sent to drivers. Saving keeps the request in this browser and opens `/jobs/[id]`.

### What was built

- Six steps: Service, Item, Where, Access and when, Contact and price, Review. Back and Next keep what was typed. A progress bar shows the step.
- Homepage service cards open `/request?service=delivery|free_item|junk|construction`.
- Item photos: up to 8, compressed in the browser to a JPEG no wider or taller than 1600px, stored in IndexedDB, with a thumbnail and remove button.
- Three required pricing methods: Get a quote, Name your price (minimum $35), and Set a budget range (minimum at least $35, maximum higher than the minimum). The estimate does not change those amounts. Step 3a removed “Book the first driver who accepts my price.” The customer chooses a driver before anything is booked.
- Estimate uses only the SPEC §7.2 ranges and the $35 minimum. Unknown distance is treated as within 10 miles. Per-mile, extra-stop, and platform-fee amounts are not added. If a required input is missing, the form says “We'll confirm a price after reviewing your request” instead of a number. On a phone, that line stays in a bar at the bottom once a service is chosen.
- 3+ flights are counted as 3. Junk has no stair adder. Free-item pickups use the light-load range and default the date to ASAP. Construction uses the full-service ranges. “Full truck” is the spec row “Full pickup or trailer.”
- Item value over $1,000 is allowed and flagged. The warning is “Items over $1,000 need approval before booking.”
- Pickup city is matched to the spec zones (`west_metro`, `east_gwinnett`). Any other city is stored with no zone. There is no zone picker.
- After Submit, the screen says “Text verification will be added in a later step.” It does not pretend a text was sent. “Save on this device” writes the request and opens the job page, labeled “Demo: saved on this device only. Not sent yet.”
- The job page timeline is Requested → Quoted → Open for drivers → Driver assigned → Picked up → Delivered, with Requested current. The stored status is only `requested`. Step 3a validation removed the misleading “Confirmed” step.
- Drafts stay in `localStorage` except phone, email, and street addresses. Name, city, ZIP, and access notes are in the draft. Returning visitors can continue or start over. Start over deletes photos. After a save, private fields are in a separate `localStorage` key so this device can show them. That is not database row-level security. Any script on this site can read it.

### Files

- `lib/constants.ts`, `lib/types.ts`, `lib/money.ts`, `lib/phone.ts`, `lib/dates.ts`, `lib/pricing.ts`, `lib/estimate.ts`, `lib/draft.ts`, `lib/photos.ts`, `lib/photo-store.ts`
- `lib/validation/request.ts`, `lib/data/requests.ts`, `lib/data/split-job.ts`
- `lib/pricing.test.ts`, `lib/validation/request.test.ts`, `lib/data/split-job.test.ts`
- `components/request/fields.tsx`, `request-wizard.tsx`, `request-form.tsx`, `job-demo.tsx`, `job-view.tsx`
- `app/request/page.tsx`, `app/jobs/[id]/page.tsx`, `app/page.tsx`, `app/globals.css`
- `e2e/request.spec.ts`, `e2e/homepage.spec.ts`, `playwright.config.ts`

### How to test

```bash
npm run lint
npm run typecheck
npm run test:unit
npm run build
npx playwright install webkit
npm run test:e2e
npm run dev
```

Open http://localhost:3000/request. On a phone-width window, pick Junk Removal, fill the steps, and save. The job page should say it was saved on this device only.

Checked on 2026-10-21:

- `npm run lint` passed.
- `npm run typecheck` passed.
- `npm run test:unit` passed (22 tests).
- `npm run build` passed. `/request` and `/jobs/[id]` are partial prerenders.
- Playwright: homepage on Pixel 5 passed. The iPhone 13 request tests passed, including the pricing-method test re-run after a label fix. WebKit had to be installed first. Run the iPhone project with one worker if several WebKit browsers run out of memory.
- In the browser: junk deep link, no drop-off, quarter-truck estimate $90–$130, review (street, phone, $15 late-cancel wording), verification placeholder, then the job page. The public `pickuply.jobs` record did not contain the street, phone, email, or gate note.

### Known limitations

- No live Supabase, Stripe, or Twilio. Phone verification is a placeholder. The request is not sent to drivers and no card is charged.
- The cancellation fee, trip fee, and damage-limit wording need business and legal review before production.
- The demo timeline no longer shows “Confirmed.” Stored status stays `requested`, and the page says the request has not been quoted, booked, or assigned.
- Access notes, including gate codes, are saved in the browser draft. Phone, email, and street addresses are not.
- Email is stored on the local private record. Step 3a also adds `customer_email` to `job_private` in the database migration. That migration has not been applied to the hosted project.
- `docs/BUILD_PLAN.md` Step 6 is the live form with a text code and `POST /api/jobs`. This step is the offline form.
- Cursor rules are in `docs/.cursor/rules/`, not `.cursor/rules/`, so Cursor may not apply them automatically.
- The project rules mention Next.js 15. This app is Next.js 16.4.2.
- Landing-page price ranges from SPEC §4.1 are not on the homepage yet.
- Purchase questions are delivery only, matching SPEC §4.2.
- Size is one choice (small, medium, large, extra large). There is no separate weight field.

## Step 3a — Supabase client, schema, and row-level security (2026-10-21)

The app can reach Supabase with the public URL and anon key. The database rules are written in a migration and covered by pgTAP tests. That migration has not been applied to the hosted project. Nothing was committed or pushed.

### What was built

- Browser and server Supabase clients, using the anon key only. There is no service-role client.
- `proxy.ts` refreshes the session. If Supabase is missing or does not answer within 4 seconds, the page still loads so the on-device form keeps working.
- `GET /api/health` returns only `{ ok: true }` or `{ ok: false }`. It is dynamic, so production build does not call Supabase.
- Migration `supabase/migrations/0001_core.sql`: profiles, zones (`west_metro`, `east_gwinnett`), drivers, vehicles, jobs, job_private (including `customer_email`), job_photos, job_offers, job_events, audit_log, `customer_driver_blocks`, and `job_driver_invitations`.
- Money is integer cents. There is no auto-book column. The customer’s pricing choice cannot be changed after insert, including by an admin.
- Quote price columns (`price_cents`, `driver_pay_cents`, `platform_fee_cents`, `dump_fee_cents`, `quote_expires_at`) can be set only by an admin profile, or by the local migration role when no user is signed in. The service role is not an admin.
- `accept_admin_quote(job_id)` moves the customer’s own quoted quote-job to `open` and does not set `assigned_driver_id`. An admin cannot publish that job with a normal update.
- `driver_job_feed()` takes no driver id. It checks the signed-in driver, role, status, zone, service, level, approved vehicle, customer blocks, and open status. `approved_new` drivers see a job only when `job_driver_invitations` has a row. An invitation is not an assignment.
- The feed returns structured card fields only. It does not return descriptions, notes, addresses, names, phone, email, access notes, listing URLs, or photos. If a pickup has coordinates, the job stays hidden unless the driver’s last location is inside their max miles.
- Private photo bucket `job-photos`. Browsing drivers have no read policy. The customer and the assigned driver can read that job’s photos.
- The form no longer offers “Book the first driver who accepts my price.” Fixed and range jobs say the customer chooses who to book. Get a quote uses the approved review sentence.

### How to apply, test, and roll back

Docker and the Supabase CLI are not installed on this machine, so this was not applied anywhere.

When those are installed, from this repo:

```bash
supabase init
supabase start
supabase test db
```

`supabase init` is only needed because `supabase/config.toml` is not in the repo yet. Keep the existing `supabase/migrations` folder. `supabase start` and `supabase test db` use a local database. Do not run `supabase link` or `supabase db push`.

Nothing is applied on the hosted project, so there is nothing to roll back there. If a local database is created later, `supabase db reset` deletes that local database only. Do not point it at the hosted project. If this migration is ever applied to the hosted project, roll it back with a new migration that drops these policies, functions, and tables. Do not delete hosted data by hand.

### Checked on 2026-10-21

- `npm run lint` passed.
- `npm run typecheck` passed.
- `npm run test:unit` passed (22 tests).
- `npm run build` passed. `/api/health` is dynamic. The proxy is registered.
- Playwright, one worker: homepage on Pixel 5 passed. All 9 iPhone 13 request tests passed after the quote sentence was left on the pricing choice instead of repeated under it. WebKit and Chromium had to be installed into this sandbox cache first.
- `GET /api/health` returned `{ "ok": true }`. That only checks the public auth health endpoint. It does not migrate or write data.
- `supabase/tests/0001_rls.test.sql` was not run. The Supabase CLI, Docker, and a local Postgres install are missing. The tests were not pointed at the hosted project.

### Known limitations and decisions

- `SUPABASE_SERVICE_ROLE_KEY` is not in `.env.local`. The admin client stays deferred.
- The Supabase SQL editor runs as the database owner. That owner can set quote prices when no user id is present. The API service role cannot.
- Customer price columns stay fixed even for an admin. Changing one later needs a new migration.
- `choose_offer` and driver assignment are not functions yet. Marking an offer `chosen` is rejected. Inserting an offer does not assign the job. An admin can still move an open job to `assigned` in a separate update.
- Job descriptions can contain an address. Browsing drivers do not receive the description or photos. The assigned driver can read the job row, which includes the description, along with the private address.
- `profiles` is not publicly readable. A later offer screen needs a small driver card, not the whole profile.
- A job with pickup coordinates is hidden when the driver has no last location. Zone match is not enough in that case.
- The demo job page no longer shows “Confirmed.” The highlighted step is the local `requested` save.
- The $15 / $25 / $250 wording still needs business and legal review.
- Cursor rules remain in `docs/.cursor/rules/`, so Cursor may not apply them automatically.
- `npm install` reported 5 high severity vulnerabilities. They were not changed.

## Step 3b — Phone sign-in, profiles, and protected pages (2026-10-21)

Phone sign-in uses the browser anon client only. There is still no service-role client. Migrations `0001` and `0002` were not edited. The request form, pricing copy, and demo job page were not changed. Nothing was committed, pushed, or applied. The admin promotion SQL was not run.

### What was built

- Safe return paths accept one internal path that starts with a single `/`. After decoding, `//`, `\`, `:`, hosts, whitespace, control characters, `@`, and double-encoding are rejected.
- Access decisions are pure. Customers land on `/account`, drivers on `/driver`, admins on `/admin`. Protected routes are `/account`, `/driver`, `/admin`, and `/login/name` (exact or a trailing subpath; `/administrator` is not `/admin`). Signed-out visitors go to `/login?next=`. A signed-in user with a blank name stays on `/login/name` until the name is saved. `/admin` is admins only. Anyone else is sent to their role home with `?error=forbidden`. `/driver` and `/driver/onboarding` stay open to any signed-in user who has a name. A missing profile fails closed.
- The session helper reads `getUser()`, then `profiles.role` and `full_name` for that id. Role never comes from user metadata. Missing env returns null so the public form still loads.
- The proxy skips static files, `sw.js`, the web manifest, and `icons/`. After the session refresh it applies the access decision and copies Supabase cookie options onto redirects. It does not log.
- `/login` texts a code with `signInWithOtp` (`channel: 'sms'`) and checks it with `verifyOtp` (`type: 'sms'`). Every number gets the same copy. After a successful send the page says exactly `Enter the 6-digit code for (•••) •••-1234`. Provider errors are mapped and never echoed. Resend waits 30 seconds. A good code does a full navigation to `/auth/continue`.
- `/login/name` requires a full name (1–80 characters: letters, spaces, apostrophes, periods, hyphens). The server action updates only `full_name` on the signed-in user's own profile row.
- The header shows Log in when signed out. When signed in it shows the first name (omitted when blank) and Sign out. Sign out clears the browser session and the server cookies, then lands on `/`. Get a price and Drive with us stay. Drive with us still points at `/driver/onboarding`.
- `/account` still says the customer dashboard is not built, and shows “You don't have access to that page.” when `error=forbidden`. `/admin` stays a placeholder for admins. Drivers see the existing driver-home placeholder. Other signed-in roles see a Become a driver message and a link to `/driver/onboarding`.
- `supabase/manual/promote-admin.sql` is a manual script, not a migration. The placeholder `+1XXXXXXXXXX` fails closed. It matches `auth.users.phone` by digits inside a transaction, updates that one profile to `admin`, and raises unless both the user match and the profile update are exactly one row.

### Files

- `lib/auth/safe-return-path.ts`, `lib/auth/access.ts`, `lib/auth/session.ts`, `lib/auth/actions.ts`, `lib/auth/name.ts`, `lib/auth/otp-errors.ts`, `lib/auth/query.ts`
- `lib/phone.test.ts`, `lib/auth/safe-return-path.test.ts`, `lib/auth/access.test.ts`, `lib/auth/otp-errors.test.ts`, `lib/auth/name.test.ts`
- `lib/phone.ts`, `lib/supabase/proxy.ts`, `proxy.ts`
- `app/login/page.tsx`, `app/login/login-form.tsx`, `app/login/name/page.tsx`, `app/login/name/name-form.tsx`, `app/auth/continue/route.ts`
- `app/account/page.tsx`, `app/admin/page.tsx`, `app/driver/page.tsx`, `app/driver/onboarding/page.tsx`, `app/layout.tsx`
- `components/site-header.tsx`, `components/header-session.tsx`, `components/sign-out-button.tsx`, `components/forbidden-alert.tsx`, `components/loading-main.tsx`, `components/placeholder-page.tsx`
- `e2e/auth.spec.ts`, `playwright.config.ts`, `package.json`, `.gitignore`, `.env.local.example`
- `supabase/manual/promote-admin.sql`

### Manual Supabase status

- Hosted public schema from `0001` is already applied. `0002` storage is already applied (private `job-photos` bucket and six policies). Those were not reapplied.
- Still needed: after the admin phone has signed in once, the user runs `supabase/manual/promote-admin.sql` themselves in the SQL editor. This step did not run it and did not connect to the hosted database.
- Local Docker and pgTAP (68 assertions) still have not run. Do not point them at the hosted project.
- Twilio is not the test SMS path. Dashboard test numbers belong only in `.env.local` or `.env.test`.
- Cursor rules now live at `.cursor/rules/` (`project.mdc` and `database.mdc`). Cursor only loads that path. Those files were not edited.

### Checked on 2026-10-21

- `git check-ignore -v .env.local .env.test` matches `.gitignore` rule `.env*`. The gitignore comment names `.env.test`. `.env.local.example` is not ignored. The example file has empty `TEST_PHONE`, `TEST_OTP`, `TEST_ADMIN_PHONE`, and `TEST_ADMIN_OTP` placeholders only.
- `npm run lint` passed.
- `npm run typecheck` passed.
- `npm run test:unit` passed (38 tests). That keeps the pricing, request validation, and split-job tests and adds phone normalize, mask, return URLs, OTP error mapping, name validation, and access decisions.
- `npm run build` passed. `/auth/continue` and `/api/health` are dynamic. The proxy is registered.
- `npm run test:e2e` passed with 14 tests and skipped 8 (one worker, about 59s). Homepage, all 9 iPhone request tests, and the unsigned auth checks passed: login form, invalid phone, signed-out redirects, and PWA files (`/sw.js` may 404; the manifest is 200 and is not sent to login).
- Skipped because `TEST_PHONE` and `TEST_OTP` are unset: wrong code, resend cooldown, sign-in and sign-out, session reload, return through login, external `next`, and the direct profile role update. Skipped because `TEST_ADMIN_PHONE` and `TEST_ADMIN_OTP` are unset: admin browser login. `.env.test` is not present. No test values were printed.
- Browser check while signed out: `/login` shows the phone form. An invalid number shows “Enter a valid US phone number.” and does not claim a text was sent. `/account` redirects to `/login?next=%2Faccount`. `/manifest.webmanifest` loads. No real OTP was typed.

### Not verified

- A real text, a correct code, the name step, sign-out, a surviving reload, the forbidden-admin sentence, the Become a driver pitch, and the role-update rejection were not exercised in a browser. Those tests skip until the dashboard test numbers are in `.env.local` or `.env.test`.
- The admin SQL was not executed.

## Local Docker and pgTAP (2026-10-22)

WSL 2 is running. Docker Desktop created the `docker-desktop` distro, version 2, kernel `6.18.40.1-microsoft-standard-WSL2`. There is no separate Ubuntu distro. Docker Desktop 4.96.2 is installed and the Linux engine answers. Supabase CLI 2.121.0 is installed at `%LOCALAPPDATA%\Programs\supabase` and is on the user PATH. Nothing was committed, pushed, linked, or applied to the hosted project.

### Migration filenames

CLI 2.121.0 accepts `<digits>_<name>.sql`. It applied `0001_core.sql` as version `0001` / name `core`, and `0002_storage.sql` as version `0002` / name `storage`. The tracked empty `supabase/migrations/.gitkeep` is skipped with a warning. The SQL files were not renamed. Hosted migration history was not repaired.

`supabase init` added untracked `supabase/config.toml` and `supabase/.gitignore`. `project_id` is `pickuply`. Those files are not committed.

### Local apply

`supabase start` uses only Docker on this machine. The first apply of `0001_core.sql` failed at `alter table storage.objects enable row level security` with `must be owner of table objects`. On this image, `storage.objects` is already under row level security and is owned by `supabase_storage_admin`. The migration role `postgres` is not a superuser and is not that owner. `0002_storage.sql` already avoids that `ALTER` because hosted Supabase rejects it too.

To apply the existing files on the disposable database only, `postgres` was given superuser for the apply and that privilege was removed afterward. `postgres` is not a superuser now. The image still gives `postgres` bypass-row-security, which it had before this step. Local history is version `0001` and `0002`. A later `supabase db reset` repeats the ownership failure unless that temporary privilege is used again.

### pgTAP

`supabase test db --local` ran `supabase/tests/0001_rls.test.sql` against `127.0.0.1` only. The on-disk `driver_job_feed()` stops on `column reference "id" is ambiguous` because `returns table (id uuid, ...)` creates a variable named `id`. So the suite can finish only 14 assertions, and assertion 12 fails before that error.

On the disposable database only, that one `where` was qualified as `profiles.id`. The file was not edited. With that local copy, 35 assertions ran: 33 passed, and these two failed:

- Assertion 12 expects SQLSTATE `42501` when anon reads `job_private`. Anon has table privileges from the image defaults, row level security returns no rows, and no exception is thrown.
- Assertion 26 expects the duplicate-block insert to report `23505` with the sentence `a customer cannot block the same driver twice`. Postgres reports `23505` with `duplicate key value violates unique constraint "customer_driver_blocks_pkey"`.

The script then stops at the fixture `update public.drivers set status = 'removed'`. `reset role` does not clear the JWT set earlier in the transaction, so `is_migration_session()` is false and `guard_drivers()` raises `only an admin can change driver approval fields`. Assertions 36 through 68 did not run.

### Auth tests

Playwright auth, one worker, Chromium: 4 passed and 8 skipped. The four unsigned checks passed. The sign-in tests and admin login still skip. `.env.local` has `TEST_PHONE` and `TEST_ADMIN_PHONE` set to the placeholder `+1XXXXXXXXXX`, and both OTP values are words with no digits. No code was submitted. `.env.test` is not present. The Playwright config reads `.env.local`.

## One-time correction to 0001 (2026-10-22)

`supabase/migrations/0001_core.sql` was edited after the hosted project had already been given the public schema. Both of these statements were removed:

- `alter table storage.objects enable row level security`
- `alter table storage.buckets enable row level security`

The platform already enables row level security on those tables. The migration role does not own them, so the statements fail with `must be owner of table`. Creating policies and inserting the `job-photos` bucket do not need ownership. No other Storage statement in `0001_core.sql` or `0002_storage.sql` depends on owning those tables. The hosted schema was not changed to match this file edit. Do not run the edited `0001_core.sql` on the hosted project.

The section above describes the first local apply, which used a temporary superuser, and a partial pgTAP run. That temporary privilege was removed. The reset below does not use it.

## Clean local reset and full pgTAP (2026-10-22)

`supabase db reset --local --yes --no-seed` recreated the disposable database and applied `0001` through `0005`. `postgres` is not a superuser (`rolsuper` is false). The image still gives that role bypass-row-security. `supabase/seed.sql` does not exist, so the reset skipped seeding. `.gitkeep` is still skipped with a warning.

`supabase test db --local supabase/tests/0001_rls.test.sql` then ran the full file: `Files=1, Tests=68, Result: PASS`. No assertion failed. Two harmless warnings say no privileges were granted for `grant_pg_net_access` and `grant_pg_cron_access`.

## Hosted apply of 0003–0005 (2026-10-22)

Applied to the hosted database, in order, through the Supabase Management API. `0001_core.sql` and `0002_storage.sql` were not run again. This did not create `supabase_migrations.schema_migrations`.

- `driver_job_feed()` uses `profiles.id = uid`. Calling it returns rows and does not raise the ambiguous-column error.
- Anon has no privileges on `profiles`, `drivers`, `vehicles`, `jobs`, `job_private`, `job_photos`, `job_offers`, `job_events`, `audit_log`, `customer_driver_blocks`, or `job_driver_invitations`. `zones` is still readable.
- `is_migration_session()` requires no user id, an empty JWT role, and empty JWT claims.
- The storage revoke was run and did nothing. Anon still has `DELETE`, `INSERT`, `SELECT`, and `UPDATE` on `storage.objects` and `storage.buckets`. It was not forced. Row level security still hides the private photos.

A read-only comparison after that apply matched the local schema on functions, policies, grants, triggers, row level security, and the `job-photos` bucket (368 fingerprint lines, no differences). The only remaining differences are local platform objects: `storage.iceberg_namespaces`, `storage.iceberg_tables`, and the `enforce_versioning_status_transition` trigger on `storage.buckets`.

## Migration log

`0001` and `0002` were pasted in the SQL editor, so the hosted project has no `supabase_migrations.schema_migrations` table. `0003`, `0004`, `0005`, and `0006` were applied on 2026-10-22 through the Management API and are not recorded in that table either.

| File | Date | Local | Hosted | How it was applied | Deviations |
| --- | --- | --- | --- | --- | --- |
| `supabase/migrations/0001_core.sql` | Hosted before 2026-10-22. Local 2026-10-22. | Applied by `supabase db reset --local`. Version `0001`, name `core`. | Applied earlier in the SQL editor. Not reapplied on 2026-10-22. | Hosted: SQL editor. Local: CLI reset, no superuser. | After the hosted apply, both storage `ENABLE ROW LEVEL SECURITY` statements were removed from the file. See the one-time correction above. The file no longer matches the SQL originally pasted. |
| `supabase/migrations/0002_storage.sql` | Hosted before 2026-10-22. Local 2026-10-22. | Applied by the same reset. Version `0002`, name `storage`. | Applied earlier in the SQL editor. Not reapplied on 2026-10-22. | Hosted: SQL editor. Local: CLI reset. | None. Policies are created only when missing. |
| `supabase/migrations/0003_fix_driver_job_feed.sql` | 2026-10-22 | Applied by the same reset. Version `0003`, name `fix_driver_job_feed`. | Applied. | Local: CLI reset. Hosted: Management API. | None. The only change from the original function is `profiles.id = uid`. |
| `supabase/migrations/0004_revoke_anon_sensitive_grants.sql` | 2026-10-22 | Applied by the same reset. Version `0004`, name `revoke_anon_sensitive_grants`. | Applied. | Local: CLI reset. Hosted: Management API. | Public-table revokes took effect on both. The storage revokes do nothing on either database because `supabase_storage_admin` granted those privileges. |
| `supabase/migrations/0005_migration_session_requires_empty_jwt.sql` | 2026-10-22 | Applied by the same reset. Version `0005`, name `migration_session_requires_empty_jwt`. | Applied. | Local: CLI reset. Hosted: Management API. | Replaces `is_migration_session()` with a stricter check: empty JWT role and empty JWT claims, as well as no user id. |
| `supabase/migrations/0006_create_customer_request.sql` | 2026-10-22 | Applied by `supabase db reset --local --no-seed`. Version `0006`, name `create_customer_request`. | Applied. | Local: CLI reset. Hosted: Management API. Earlier migrations were not run again. | `create_customer_request` runs as the caller and sets `customer_id` to `auth.uid()`. A matching retry does not update the job. `request_id_visibility` is security definer and returns only `absent`, `own`, or `other`. `attach_request_photo` returns the existing row for the same path. Hosted still has no `supabase_migrations.schema_migrations` row for this file. |
| `supabase/migrations/0007_driver_onboarding.sql` | 2026-10-22 | Applied earlier by `supabase migration up --local`. | Applied. | Hosted: Management API. `0001` through `0006` were not run again. | None. Hosted still has no `schema_migrations` row. |
| `supabase/migrations/0008_admin_publish.sql` | 2026-10-22 | Applied earlier by the same local migration. | Applied. | Hosted: Management API, after `0007`. | The settings row uses the defaults: platform 1000 bps with a 1000 cent minimum, service 290 bps plus 30 cents, payment deadline 30 minutes. |
| `supabase/migrations/0009_driver_feed_photos.sql` | 2026-10-22 | Applied earlier by the same local migration. | Applied. | Hosted: Management API, after `0008`. | The request-photo policies in this file call `driver_is_eligible_for_job` directly. `0011` replaces them before the app relies on them. |
| `supabase/migrations/0010_claims_offers.sql` | 2026-10-22 | Applied earlier by the same local migration. | Applied. | Hosted: Management API, after `0009`. | None. |
| `supabase/migrations/0011_request_photo_access.sql` | 2026-10-22 | Applied earlier by the same local migration. | Applied. | Hosted: Management API, after `0010`. | Replaces the `0009` request-photo policies with `request_photo_visible`. |
| `supabase/migrations/0012_quote_expiry.sql` | 2026-10-22 | Applied earlier by the same local migration. | Applied. | Hosted: Management API, after `0011`. | A quote with no expiry can still be accepted. A past expiry is rejected. |
| `supabase/migrations/0013_assignment_documents.sql` | 2026-10-22 | Applied earlier by `supabase migration up --local`. | Applied. | Hosted: Management API, after `0012`. | Assignment, vehicle approval, and document expiry after approval go through the audited paths. |
| `supabase/migrations/0014_sms_consent.sql` | 2026-10-22 | Applied by `supabase migration up --local`. | Not applied. | Local only. Waiting for approval before the hosted project. | Optional SMS consent is a separate unchecked checkbox. A phone number is not consent. |
| `supabase/migrations/0015_job_tracker.sql` | 2026-10-22 | Applied by `supabase migration up --local`. | Not applied. | Local only. Waiting for approval before the hosted project. | Customers see only the assigned driver's first name, profile photo, and vehicle. Notifications move to 0016. |
| `supabase/migrations/0016_notifications.sql` | 2026-10-22 | Applied by `supabase migration up --local`. | Not applied. | Local only. Waiting for approval before the hosted project. | Texting stays off until an admin enables it. |
| `supabase/migrations/0017_messages.sql` | 2026-10-22 | Applied by `supabase migration up --local`. | Not applied. | Local only. Waiting for approval before the hosted project. | Messages cannot contain a phone number or email. |
| `supabase/migrations/0018_proof_reports.sql` | 2026-10-22 | Applied by `supabase migration up --local`. | Not applied. | Local only. Waiting for approval before the hosted project. | A report holds capture and payout. It does not refund a card. |
| `supabase/migrations/0019_notification_dedupe.sql` | 2026-10-22 | Applied by `supabase migration up --local`. | Not applied. | Local only. Waiting for approval before the hosted project. | Fixes an alert insert that blocked saving a new job. |

## Step 3c — save real requests (2026-10-22)

A signed-in customer can save a request from `/request`. If they are signed out, the last step texts a code on that same page and keeps the draft in memory. The save calls `create_customer_request` as that customer. It writes `jobs` (status `requested`), `job_private`, and one `job_events` row from the existing status trigger. Quote, named price, and budget range are all stored. No price, driver pay, platform fee, dump fee, quote expiry, or driver is set. Quote jobs are not published. Fixed and range jobs stay `requested`. Nothing is booked.

Photos go to the private `job-photos` bucket at `{job_id}/request/{photo_id}.jpg`. A retry skips a path that already has a `job_photos` row. The browser keeps one submission id in `sessionStorage` (`pickuply.submission-id`). Phone, email, and street addresses stay out of `localStorage`. The draft is cleared only after the job and every photo succeed. A missing photo can be chosen again without starting a second job.

`/jobs/[id]` reads the signed-in owner or an admin. Anyone else sees "This request isn't available." Photos use signed URLs that last about five minutes. `/account` lists that customer's jobs, newest first. `/admin` lists date, service, pricing method, area, and status, with no street address and no quoting.

Request-creation tests ran on the disposable local database only: `supabase/tests/0001_rls.test.sql` (68) and `supabase/tests/0006_customer_request.test.sql` (51). `Files=2, Tests=119, Result: PASS`.

## Hosted apply of 0006 and smoke test (2026-10-22)

`0006_create_customer_request.sql` was applied to the hosted database through the Management API. `0001` through `0005` were not run again. The three functions are present. `authenticated` can execute them. `anon` and `service_role` cannot. `create_customer_request` and `attach_request_photo` run as the caller. `request_id_visibility` is security definer.

The read-only fingerprint is 374 lines on both sides. Before ignoring carriage returns, older function bodies differed because the local copies still contain Windows line endings. After removing those characters, there were no differences. The comparison still leaves out the local-only platform objects `storage.iceberg_namespaces`, `storage.iceberg_tables`, and the `enforce_versioning_status_transition` trigger.

One hosted smoke request was submitted in the app as the reserved test customer. Description: `TEST delivery smoke request`. Job id: `adfe0035-822a-4600-a753-dcd3f292d8d6`. It is a delivery quote, status `requested`, with no price and no assigned driver. Two photos are in the private `job-photos` bucket and on the job page as signed URLs. The same customer sees it on `/jobs/[id]` and `/account`. The admin sees Pickup & Delivery, quote, Austell, 30106, and Requested on `/admin`, without the street, and can open the description. A second customer, `smoke-other@pickuply.test`, sees "This request isn't available." An active driver session, created only for the check and then deleted, got zero rows from `driver_job_feed()` for this job.


`supabase/config.toml` and `supabase/.gitignore` stay in the workspace. `config.toml` has no embedded secrets or privileged credentials. Secret-like settings use `env(...)` or are comments.

## Auth tests against hosted phone sign-in (2026-10-22)

Phone sign-in was turned off on the hosted project, and no SMS provider credentials were stored. It is now enabled. Sign-in for the Playwright numbers uses Supabase test codes, so those numbers do not send a text. The test-code list expires at 2026-11-21 16:00 UTC. The codes stay in `.env.local` only.

`TEST_PHONE` and `TEST_ADMIN_PHONE` were the same number, and both codes were 4 digits. The project sends 6-digit codes. The customer tests now use the reserved number `+15555550100`. The admin number already in `.env.local` was signed in once and promoted to `admin` with the name `Test Admin`. There were no auth users before that.

The public Supabase URL in `.env.local` included `/rest/v1`. Auth calls then missed `/auth/v1`. The app now strips that suffix, and the saved URL is the project origin.

## Step 4a — driver onboarding (2026-10-22)

Signed-in people can apply at `/driver/onboarding`. The save stays on their account: role remains `customer` and driver status becomes `pending_review`. Documents go in the private `driver-docs` bucket. `/driver/training` is a short static page. `/admin/drivers` lists applications. Approve, request changes, decline, pause, and remove run through `review_driver`, which checks `is_admin()` and writes `audit_log`. Approval is what sets role `driver`. This migration is local only.

## Step 4b — admin review and fees (2026-10-22)

`/admin/requests/[id]` shows the request, photos, and contact details. An admin sets the zone, service level, and vehicle, then publishes a fixed or range job or sends a quote. High-value and specialty items need a confirmation checkbox. Quote acceptance rejects an expired quote and does not charge a card. `/admin/settings` stores the platform percent, platform minimum, service-fee percent, service-fee fixed cents, and payment deadline. `lib/fees.ts` and `price_breakdown` use the same integer half-up math. A ready-to-copy message replaces SMS. Local migration only. The workflow is not launch-ready until Step 5 payments.

## Step 4c — driver feed (2026-10-22)

Approved drivers use `/driver` to go Online or Offline and to browse `driver_job_feed`. Online requires an approved status, unexpired license and insurance, and an approved vehicle. Browsing works while Offline. `approved_new` drivers only see invited jobs. Request-stage photos are readable only when `driver_is_eligible_for_job` is true. An admin can invite a driver from the open request. Local migration only.

## Step 4d — claims, offers, and payment status (2026-10-22)

A driver claims an open quote job, or a customer chooses one fixed or range offer. Either step assigns one driver and sets `payment_status` to `awaiting_payment` with `payment_due_at`. Nothing is charged. The original posted price or range stays. Stored cents are driver earnings, platform fee, service fee, and customer total, and they add up to the total. Work cannot move to `en_route` until payment is `authorized` or `paid`. The assigned driver can open the street address. Everyone else cannot.

**This workflow is not launch-ready until Step 5 payments.** Step 5 still has to collect the card, release an unpaid assignment when `payment_due_at` passes, and capture after delivery. Service-fee wording and card-surcharge rules need a review before launch.

Local pgTAP: `0001` 68, `0006` 51, `0010_step4` 32. Files=3, Tests=151, Result: PASS. The old pickup-photo assertion now checks pickup photos only, because eligible drivers can read request-stage photos. Migrations `0007` through `0012` are local only. They were not applied to the hosted project.

One cent on the written $35 example: half-up rounding of 2.9% of 3500 cents is 102, not 101. The posted $35 stays $35. Driver earnings are $23.68, the platform fee is $10.00, and the service fee is $1.32. The $150, $60, and $120 examples match the written figures.

## Step 4 verification (2026-10-22)

Local Playwright ran against local Supabase through gitignored `.env.test.local`. `.env.local` was not changed. Placeholder 555 numbers were used for the local OTP check and then removed from `supabase/config.toml`.

The browser walk covered driver application, admin approval, a published fixed-price job, an offer, customer selection, and a quote that the customer accepted and one driver claimed. The assigned driver saw the street. The other online driver did not see the job or the street. Both assigned jobs were `awaiting_payment` with `payment_due_at` set and no Stripe id. A direct driver update to `en_route` did not change the row.

Migration `0013_assignment_documents.sql` closes the gaps found in review: document expiry after approval, vehicle approval, and assignment now go through audited admin functions. Concurrent claims and concurrent offer choices each left one assigned driver. pgTAP is now 192 assertions (the original 151 plus 41).

## Hosted apply of 0007–0013 (2026-10-22)

`0007` through `0013` were applied to the hosted database through the Management API, one file at a time, in order. `0001` through `0006` were not run again. None of the seven calls failed.

## SMS consent for Twilio review (2026-10-22)

`/login` and driver onboarding show the SMS disclosure, links to `/privacy` and `/terms`, and an unchecked optional checkbox. Entering a phone number does not opt anyone in. A checked box calls `record_sms_consent` after sign-in or after the application is saved, and the row stores the profile, time, disclosure version `2026-10-22`, and source `login` or `driver_onboarding`. Existing phone OTP is unchanged, and no SMS is sent from this step.

`supabase/migrations/0014_sms_consent.sql` is written and applied locally only. It has not been applied to the hosted project.

`platform_settings` id 1 is present with platform 1000 bps, platform minimum 1000 cents, service 290 bps, service fixed 30 cents, and a 30 minute payment deadline.

The read-only fingerprint matched on columns (166), constraints (56), indexes (27), functions (43), function grants (78), table grants (226), policies (41), triggers (22), row level security (15), enums (61), and the `job-photos` and `driver-docs` buckets. Digests were identical. The comparison still leaves out the local-only platform objects `storage.iceberg_namespaces`, `storage.iceberg_tables`, and the `enforce_versioning_status_transition` trigger.

## Admin operations dashboard (2026-10-22)

`/admin` is now the operations dashboard. Summary cards, the needs-action list, driver counts, and the latest 25 job and audit events come from the signed-in admin's Supabase session. Existing request review, quotes, publishing, invitations, assignment, driver review, and settings stay on their current pages. `/admin/requests` is the searchable list. Jobs & Assignments opens that list on open and in-progress jobs. Payments is labeled "Coming in Step 5" and is not a link. Customers is omitted. No new migration. This is local only and has not been applied or deployed to the hosted project.

## Step 6a — job tracker (2026-10-22)

The request page, each active account card, and the assigned driver's job page share one progress list: request received, price confirmed, driver confirmed, payment confirmed, heading to pickup, arrived, item checked, picked up, delivered, and completed. Junk jobs say "Load picked up" and "Hauled away", and add "Disposal receipt uploaded" when a dump fee is stored. Cancelled and disputed jobs say so. A rescheduled or reassigned event would show that label, but those workflows are not built. Once a driver is assigned, the customer sees that driver's first name, profile photo, and vehicle through `assigned_driver_card`. The driver moves the job with `advance_job`. Item pickup still waits for the customer, and payment still cannot be collected until Step 5.

`0015_job_tracker.sql` is local only. Notifications, messages, and proof are planned as `0016`, `0017`, and `0018` because this tracker function had to come first. `0014` remains local only.

## Step 6b — notifications (2026-10-22)

Each person gets an in-app alert list with an unread count in the header. A database trigger writes the alert when a request, quote, offer, assignment, payment, or job step changes. Online drivers in the job's zone are told about a new open job. Admins are told about new requests, driver applications, no offers after 20 minutes, and a missed payment deadline. The 20-minute and payment checks run from `/api/cron/notifications` every five minutes and require `CRON_SECRET`. Push uses a service worker and VAPID keys. Email uses Resend when `RESEND_API_KEY` and `RESEND_FROM` are set. Texting has a Twilio path, but `sms_enabled` defaults to off and an admin has to turn it on. The copy-ready admin text on a request is unchanged. No-show alerts are not part of this step.

`0016_notifications.sql` is local only.

## Step 6c — messages (2026-10-22)

A job conversation opens when a driver is assigned and closes 24 hours after the job is completed. The customer, the assigned driver, and an admin can read and post. The screen checks for a phone number or email and will not send one. Drivers get four quick replies. Contact support on a job, the account page, and the driver job page opens one support thread and shows the support phone and email from settings when those are saved. The admin dashboard lists open threads with unread counts. New messages create an in-app alert that does not include the message text.

`0017_messages.sql` is local only. Proof and reports are planned as `0018`.

## Step 6d — proof and disputes (2026-10-22)

Drivers add pickup, drop-off, and receipt proof from the job page. Photos are redrawn in the browser before upload, which drops the original location data. A video has to be 30 seconds or less and is re-recorded in the browser for the same reason. Proof cannot be deleted or replaced. Approximate location stays off unless an admin turns it on, the driver checks the box, and the stored point is rounded to two decimals. Only an admin can read that point.

A problem report during the job, or within 7 days after completion, marks the job disputed and holds capture and payout creation. It does not change a payment that is already captured, and it does not create a Stripe refund. An admin records the outcome, amount, reason, and whether the holds come off. A driver pause is one of those outcomes. Strikes are not built. Cancellation fees, rescheduling, no-shows, and reassignment are still waiting until after Step 5 payments.

`0018_proof_reports.sql` is local only. `0014` through `0019` are not on the hosted project. `0019` only renames the way an alert is inserted after an argument name blocked a new job from being saved. Local pgTAP `0018_proof_reports.test.sql` passed 12 tests: proof counts differ by service, a report leaves a completed capture alone, and a dispute blocks a new capture, a new payout, and deleting a photo. A customer cannot read the rounded proof location.

## Local verification before Step 5 (2026-10-22)

The local database was reset and migrations `0001` through `0019` were applied in order. The full pgTAP suite passed: 6 files, 210 tests. That is the earlier 192 assertions plus SMS consent (6) and proof/reports (12). Lint, typecheck, 63 unit tests, and the production build passed.

Local Playwright passed 23 tests. One hosted admin sign-in test was skipped because those credentials stay in `.env.local`. The local walk signed in with the placeholder numbers, chose a driver, confirmed the tracker through payment, blocked a phone number in chat, exchanged a message, and filed a problem report that left the job disputed. The admin dashboard suite passed against the same local database.

A claimed job now shows up in the driver's assigned list without a manual reload. The job page waits for a request-time render before formatting dates, so prerender no longer stops on the current time. "Last update" and whether a conversation is closed are read in the browser.

## Untested edge cases

- Hosted pages still use the hosted database, so the new tracker, alerts, messages, proof, and reports were not clicked through in the hosted browser. The same walk passed on the local database.
- Push delivery needs VAPID keys, and email delivery needs Resend. Those sends were not exercised.
- Texting stays off. The Twilio call was not made.
- The iPhone Home Screen hint is shown only on an iPhone browser, which was not opened here.
- A video re-record depends on the browser supporting capture of a playing video.
- Two reports on one job keep the holds on, and a resolution that releases only one hold leaves the other.
- Step 5 calls the capture hold before it captures a card. A refund outcome on a dispute starts the Stripe refund before the holds come off. The signed-in Stripe test walk, including a real transfer, has not been run.

## Step 5 — payments (2026-10-22)

Local only. Not pushed, and not applied to the hosted database. Migrations `0020` through `0024` are applied on the local database.

Drivers start Stripe Express payout setup from the driver home and the earnings page. The app stores the Connect account id and status fields only. Saving that row uses the service role because a driver must not be able to mark payouts as enabled. That is the only new use of the service role outside webhooks and cron.

After a driver is assigned, the customer sees the driver, the subtotal, the service fee, the total, and a countdown, then pays with Checkout. The card is authorized, not captured. If fewer than 30 minutes remain, Checkout uses Stripe's 30-minute minimum, and an authorization that arrives after the job was reopened or reassigned is released. The payment-deadline cron reopens an unpaid job. Quote jobs stay at the same driver pay. A chosen offer expires.

The customer approves or rejects the pickup photo. Rejection records the trip fee and captures only that amount. "Got it", or 24 hours after delivery, captures the full authorization if it is still inside `capture_before`. A cancel before work starts is free before payment and releases the whole hold after authorization. The $15 late-cancel fee is not built. When it is, it will be one partial capture on this same authorization.

Driver earnings are one ledger line. A junk disposal estimate is not added. Transfers wait for the payout delay, a finished Connect account, no dispute hold, and `available_on`. The transfer idempotency key is the ledger id. A transfer is not a bank payout. Admins can record an outside payment, refund, reverse a transfer, or deduct a named future earning. None of those happen by themselves.

Manual cron checks, with `CRON_SECRET` from the environment: `/api/cron/payment-deadlines` every five minutes, `/api/cron/auto-complete` and `/api/cron/transfers` every fifteen minutes.

Not run in the first pass: the Stripe test-card walk. That walk is recorded below.

## Step 5 verification (2026-10-22)

Local only. Not pushed, and not applied to the hosted database. Migrations `0025`, `0026`, and `0027` are applied on the local database after `0001` through `0024`.

`0025` adds a seconds payout delay for tests, card-dispute rows, dispute outcomes, and the ledger and refund alerts. `0026` fixes refund recording: the refund id argument had the same name as the column, so Postgres rejected the update. `0027` fixes the same kind of bug on authorization: the charge id was not saved, the webhook returned 500, and the job stayed unpaid.

This Stripe test account uses Accounts v2 with Managed Risk. Stripe collects the losses, so a new payout account is an Express dashboard merchant with card payments requested. The customer's card is still charged on the platform account. The connected account is only there to receive a transfer. A recipient account for separate charges and transfers was rejected until the platform accepts loss liability in the Dashboard. Express terms cannot be accepted through the API, and the hosted form is behind a captcha, so payouts stayed off in the automated walk. The transfer cron ran and left the ledger `held_until_onboarding` with no transfer id.

Checkout's hosted pay button was covered by a verification modal. The test opens the real Checkout page, then confirms that same session with Stripe's test card token: `tok_visa` for 4242, `tok_chargeDeclined` for the declined card, and `tok_createDispute` for the chargeback card.

`stripe listen` on this machine needs `--all-snapshot`. The Connect webhook secret was not in `.env.local`. The test server used the listener secret for both webhook endpoints. Receipt email was not sent because Resend is not configured. The receipt on the job page was shown.

Full local pgTAP: 8 files, 230 tests, pass. Lint, typecheck, 77 unit tests, and the production build passed. Playwright against the local database passed 12 payment tests, including the three crons called with `CRON_SECRET`.

## Shorter request and driver application (2026-10-22)

Local only. Not pushed, and not applied to the hosted database. Migrations `0028` through `0031` are on the local database.

A customer request is four screens. Size, pieces, item value, purchase questions, junk materials, and store info are optional. Junk load size is shown and optional; without it the estimate says the price is confirmed after review. The estimate sentence ends with "Final price confirmed after review." A signed-in customer skips name, phone, and the code. The draft still omits phone, email, and street addresses.

An admin can ask for a checklist of missing details. Quote and publish stay blocked until the customer answers and the request returns to review.

A driver can submit a short application. Approval does not allow Online, a claim, an offer, or an invited job until insurance, an approved vehicle, services, the agreement, and training are done. Payout setup stays optional for claiming. `/admin/funnel` counts those steps. Raw events are deleted after 90 days and do not store names, phones, emails, or addresses.

## Mobile home refresh (2026-10-22)

Local UI only. No schema, pricing, payment, or eligibility changes. Customers get a home dashboard, an all-requests list, and a messages list that opens only threads that already exist. Drivers get the same card language, and earnings are split from the ledger into completed, pending transfer, and transferred. A card authorization is not counted. The phone bar is hidden on the request form, login, quick apply, and the readiness checklist. On a phone it sits in the page flow, with the raised New button inside that band, so the first screen and the last form scroll clear of it.

## Communications and the installable app (2026-10-24)

`/admin/communications` sends one-way announcements through in-app alerts, push, and text. Texting stays off. Push is not marked as shown on a phone. Private conversations stay in Messages. The manifest can be installed, and `/app` sends a signed-in person to the right home. Local migration `0062_admin_announcements.sql` is not on the hosted database. Phone installation was not run on a device.

## Customer records and phone recovery (2026-10-24)

`/admin/customers` lists people and `/admin/customers/[id]` shows the profile, phone, jobs, payments, reviews, help, messages, suspension history, deletion status, and audit history. A missing phone-protection secret no longer blocks sign-up or deletion. It is skipped, audited, and shown as a red banner on `/admin`. A quiet phone of 12 months asks "Is this your account?" after the code. Dispute photos stay 365 days after the dispute is resolved. Keep two admins. `scripts/promote-admin.sql` is the last-resort recovery script and is not a migration. Local migration `0063_account_followups.sql` is not on the hosted database.

## Account policy rules (2026-10-24)

The nine approved account rules are now in the spec. A suspended driver can finish a job that is already in transit. An assigned job that has not started is flagged for an admin and is not cancelled or refunded. Suspension does not hold earnings by itself. Delete Account waits 14 days and can be cancelled during that time. Stop Driving is separate from Delete Account. Contact support on a restriction notice opens the existing help form. The last active admin cannot be removed. Local phone protection uses Vault, not a committed secret. Migration `0061_account_policy.sql` is local only. Customer records are now at `/admin/customers`. Suspension also stays on the request page and the accounts list.

## Account suspension and deletion (2026-10-24)

Admins suspend and reinstate customers and drivers from the driver page, the request page, and `/admin/accounts`. Suspension is its own record. It is not Offline and it is not the driver Paused status. Open requests with no accepted offer are paused. Unaccepted offers are closed. Accepted jobs and payment rows stay. A person can still sign in and sees a restriction notice. Delete Account is at the bottom of Profile. Eligible accounts are anonymized. Accounts with an open job or open money stay pending. Restricted-phone blocking needs the database setting `pickuply.phone_hmac_secret`, which is not stored in the migration. Local migration `0060_account_suspension.sql` is not on the hosted database. The pass is in `docs/TEST_REPORT.md`.

## Reviews, new-driver hold, and self-dealing (2026-10-24)

Completed jobs can be reviewed by the customer and the assigned driver. Reviews stay hidden until both are in or 14 days pass. Drivers with fewer than five completed jobs wait 48 hours before a transfer can become ready. A person cannot browse or offer on their own request. Driver document and chat photos are re-encoded to JPEG before upload so GPS data is not stored. Finance date windows use America/New_York midnight, including the 2026 daylight-saving change. Local migrations `0058_job_reviews.sql` and `0059_payout_hold_and_self_deal.sql` are not on the hosted database. The full pass is in `docs/TEST_REPORT.md`.

## Admin payments report (2026-10-24)

`/admin/finance` is the Payments item in the admin menu. It reads jobs, payments, the ledger, disputes, and reports. It does not change capture, refund, or transfer rules. Stripe fees stay unavailable when the balance transaction was not stored. Late-cancel fees are not tracked. A bank payout is not stored on the job, so that column says Not tracked. Admin quotes are not stored separately from Get offers. Saved filters are in local migration `0057_admin_finance_views.sql`, which is not on the hosted database. The older Payments and Payouts pages remain, and payout actions stay on Payouts.

## Landing page (2026-10-24)

The public home page follows `design-reference/pickuply-landing-updated/index.html`. That folder is gitignored. The four service drawings are copied to `public/images/landing/`. No photographs were in the reference folder, so the cards use those drawings plus the original icons. Post a pickup opens `/request`. Drive with us and Apply to drive open `/drive`. Sign in opens `/login`. The app header and footer, including the Admin link, are not shown on the home page. Step 2 says customers can name a price, set a budget, or get offers, and then choose. A Georgia outline says Serving Georgia and has no driver locations.

## Payment lifecycle check (2026-10-24)

Local only. Not pushed, and not applied to the hosted database. No payment rule, fee, capture, refund, or transfer rule was changed.

The Stripe Playwright suite ran against the local database with Stripe test cards. `stripe listen` forwarded test webhooks to the local app. The listener secret stayed in a temp file. `.env.local` and `.env.test.local` were not edited. The service role used by that test server is the local Supabase key injected by `playwright.stripe.config.ts`. The normal dev server still has an empty `SUPABASE_SERVICE_ROLE_KEY`, so Checkout there still stops with "Service role is not configured."

Fourteen tests passed. Eleven passed in one run. The 24-hour and expired-authorization tests failed in that run because `jobs_guard` sets `updated_at` to now on every update, so a plain backdate did not stick. The rerun sets the role to replica for that one update, and both passed. The refund-before-transfer test missed "I've arrived" once and passed on the rerun. That was a timing miss, not a second charge.

Verified in Stripe test mode: a fixed-price request opened, the assigned test driver accepted the posted price, the customer chose that driver, Checkout authorized `tok_visa` without capturing, the driver moved the job through pickup and delivery, "Got it" captured once and stored the Stripe fee, and the transfer cron left one ledger row `held_until_onboarding` with no transfer id. The same capture happened from `/api/cron/auto-complete` after a delivered job was 25 hours old, and a second cron call did not capture again. An authorization with `capture_before` in the past stayed `authorized` on the same PaymentIntent, created no ledger row, and notified admin. A declined card stayed failed. A late authorization after the payment window was released. Rejecting the item captured only the $25 trip fee. A problem report blocked capture. An admin refund before capture canceled the hold. A refund before transfer reduced the ledger. A refund after a recorded transfer created a recovery and did not deduct the ledger. A test dispute held the ledger. An expired Checkout session could be started again.

Not verified: a Stripe transfer to a finished Connect account, a bank payout, an insufficient-funds card as its own case, a forced failed capture other than the expired hold, a duplicate live webhook, a driver or customer cancel before pickup, and one driver opening another driver's job. Database test `0025_payments.test.sql` still covers the ledger, dispute hold, and refund rules. It is not a card charge. Express payout setup still stops at Stripe's hosted test form, so a transfer id was not created. A transfer would not be a bank deposit anyway.

Paid bookings are not launch-ready. The four frequent cron routes are not scheduled. Stripe still refuses any key that is not `sk_test_`.

## Ask for details on a published request (2026-10-24)

A published request stays `open` when an admin asks for details. Drivers can still send offers unless the admin pauses it. Only an admin quote waits for the answer. A paused request is hidden, and a new offer is rejected by the database. The question goes to Pickuply Support and to the customer's alerts, with an Add details button that opens `/jobs/{id}/edit`. Pause until updated is optional. A customer update publishes a paused request again and tells drivers who already offered to review the offer. Local migration `0066_published_details.sql` is not on the hosted database.

## Beta feedback (2026-10-23)

The header shows a Beta badge while `NEXT_PUBLIC_BETA_MODE` is not `false`. Customers and drivers send feedback at `/feedback` from the desktop menu and from Profile. The phone bar is unchanged. The form stores type, subject, details, the signed-in user, role, route, version, and a short device string. Screenshots are deferred because there is no private attachment path yet. Local migration `0056_beta_feedback.sql` is applied here and is not on the hosted database. Admin notes are a separate table. Only an admin can list every report, change status, or read notes. Duplicate reports in a 10-minute window are rejected, and a person can send at most eight in an hour. `/admin/feedback` shows the counts and filters. No text or email is sent.

## Launch readiness pass (2026-10-23)

`/privacy` and `/terms` follow the Word documents in `docs/legal/`. The Word files stay untracked. The terms section on offers and payment was aligned with the current code: an offer is not a booking, the customer chooses the driver, the card is authorized at confirm, and capture is after delivery or 24 hours later. Arbitration, liability caps, and a published cancellation fee were not added.

## Published legal pages (2026-10-23)

The public Privacy Policy and Terms no longer say that lawyer approval is required or that the pages are drafts. The effective date stays October 22, 2026. The operator name is Pickuply and the contact is info@pickuplyapp.com, matching the source documents. Insurance, cancellation, damage, and dispute wording was not given new dollar amounts, arbitration, or a liability cap. A later legal review can still be done, and it is not a launch requirement. `/terms/driver` remains a placeholder.

`/signup` redirects to phone sign-up. `/driver/apply` redirects to the driver application. The optional SMS checkbox is separate, unchecked, and worded for customers and drivers. Consent version `2026-10-23` turns on that person's optional texts. STOP is recorded by `POST /api/twilio/sms` and turns them off. Local migration `0055` is applied here and is not on the hosted database.

`/drive` reads the session inside Suspense so the production build can prerender the public page. The help-route type errors cleared once Next regenerated `.next/types` with `/help` included. No type check was disabled.

Vercel Hobby cannot run the five-minute and fifteen-minute crons. Those four routes were removed from `vercel.json` and are documented for `pg_cron` in `docs/SCHEDULER.md`. They are not scheduled on the hosted database. Paid bookings are not ready until that scheduler or Vercel Pro is running. Checkout still fails in this dev process when `SUPABASE_SERVICE_ROLE_KEY` is empty. That variable was not added to a secret file from here. Stripe still refuses any key that is not `sk_test_`.

## Booking confirmation (2026-10-23)

The assigned-job payment panel is headed Confirm Your Booking. The button says Confirm Booking & Payment. It lists the selected driver's offer, the service fee, additional charges (none at booking), and the customer total. The note says the card is authorized at confirm, charged after delivery is confirmed or 24 hours later, and is not charged if the authorization expires first. Checkout, capture, refunds, and payouts are unchanged.

## Customer offer counts (2026-10-23)

My Requests shows how many active offers a request has and how many of those the customer has not viewed. An open request with none says "Waiting for driver offers." Cards with new offers are highlighted, and the Requests menu shows that number on desktop and on the phone bar. An offer is marked viewed only when its card is on screen in the offer list. The time is stored in `offer_views`, so another device sees the same state. Withdrawn, expired, declined, and chosen offers stay in history and are left out of the counts. Local migration `0054` is applied. It is not on the hosted database.

## Driver offer form (2026-10-23)

The driver offer form has one field, Offer Amount ($), and one Submit Offer button. It does not show a customer total or a fee breakdown. The server still stores the customer total from the existing fee schedule. Submitting an offer does not assign the driver. Settings can change the minimum offer: $35 for pickup and delivery, $50 for junk removal, $35 for store delivery, and $35 for free-item pickups. There is no twice-the-price maximum, and a counter no longer needs a written reason. A job can have five active offers. A driver can offer on more than one job. When both stair counts are zero, the card says "No stairs reported." Local migration `0053` is applied. It is not on the hosted database.

## Desktop navigation (2026-10-23)

At 768px and wider, a signed-in customer or driver sees Home, Requests or Jobs, Messages, Alerts, and Profile in the header. The phone bar stays under that width and uses the same destinations. Admin keeps a side menu from 768px up: Dashboard, Requests, Drivers, Messages, Alerts, and Settings. The logo still opens the current mode home and does not switch modes. The service worker does not cache pages.

## Driver feed sections (2026-10-23)

The open driver feed was one list that polled every 25 seconds. An unassigned driver cannot read `jobs` under row-level security, so a subscription on that table would not wake the feed. A new signal row carries only a time. The signed-in driver refetches Matched for You and All Georgia Requests, and a late response cannot replace a newer one. The screen also refreshes on focus, reconnect, a manual button, a pull down, and a 20-second fallback while the tab is visible. Local migration `0052` is applied. It is not on the hosted database.

## Waves stay off (2026-10-23)

Settings has Waves enabled, and it starts off. While it is off, an open request is not held for a wave or an invitation. A job can have five active offers. A driver can offer on more than one job. Online drivers whose Areas I cover match get a new-job alert, and Offline drivers with Job alerts while Offline on get one too. Turning waves on follows `docs/WAVES.md`. Visibility uses the time the request opened.

## Requests publish on submit (2026-10-23)

A valid customer request is `open` as soon as it is saved. Get Offers, fixed price, and budget range no longer wait for an admin to approve them. Drivers send an offer on a Get Offers job, and the customer chooses it. Claim still assigns only an optional admin quote that already has driver pay. The admin request screen no longer asks for a zone or an approval. Pause, invite a driver, and an optional admin quote stay, and each one is audited. Local requests that were still `requested` were published and written to `audit_log`. Request photos can still be attached while that request is open.

## Navigation homes (2026-10-23)

A person with a driver record lands on /driver after login unless they used Switch to customer. Drive with us and Quick Apply send an existing applicant to the driver home. The logo goes to that same home. Signed-out visitors still open the public landing page.

## Google Maps (2026-10-23)

Browser maps use the Maps JavaScript API. MapLibre and MapTiler are removed after tiles rendered on desktop and an iPhone-sized screen. Unassigned drivers still see one-mile circles around pickup ZIP centroids. Exact pins stay on the customer job, the assigned driver job, and the admin request. The request form previews verified pickup and drop-off pins and moves the pin when the address changes. A typed address stays unverified and does not invent a pin. Places latitude and longitude are limited to a 30-day cache by Google's current terms. Place IDs can be stored. Active jobs keep their coordinates so the map can still open. The Routes API is not enabled. OpenRouteService is unchanged and is not called from the new map. A job page can still draw a straight line between its own pins.

## Current Driver Terms (2026-10-23)

Online now requires `driver-terms-v1`, not an older agreement timestamp. Driver home shows a review-and-accept card. The Online error links to Review. Accepting stores the version and the time and does not happen automatically.

## Messages inbox (2026-10-23)

An admin document request was posted on the support thread, but Messages only listed job chats and the alert opened Driver home. The inbox now includes Pickuply Support. The alert opens that conversation. Admin, driver, and customer lists use a bold title and an unread dot. Seen appears on the sender's last message after the other person opens the thread. Admin Messages shows unread counts, driver and customer chats, and open help cases. Upload now opens the matching document page. A saved document notifies admin. Chat files stay private.

## Approve anyway (2026-10-23)

An admin who approves a driver with a missing license, insurance file, or vehicle sees the missing item, an insurance warning, and must check Approve anyway. The audit row stores the admin, the time, the missing list, and the confirmation. Approval still leaves the driver Offline. A missing insurance upload does not block Online. An insurance date that is already past does. Paid work without verified coverage can conflict with the driver's own policy and with commercial auto or cargo insurance. This override does not make that coverage optional under those rules.

## Three-item checklist (2026-10-23)

Get Ready to Drive is Vehicle, Insurance, and Training. License and Driver Terms stay on Quick Apply. Services and equipment are on the driver profile. A car or SUV starts with Pickup & Delivery and Store Delivery. Other vehicles also start with Junk Removal. The driver can change those services.

## Address search (2026-10-23)

The Duluth house was dropped because MapTiler ZIP context ids do not start with `postal`, and “Use this address anyway” did not keep a typed street. Search now uses Google Places when `GOOGLE_PLACES_API_KEY` is set. A typed Georgia street, city, and ZIP can be saved without a match. Unverified addresses store no coordinates. ZIP 30097 is in the Georgia table.

## Driver signup terms (2026-10-23)

Quick Apply no longer asks for a service area. The home ZIP picks the nearest zone. The driver must check the Driver Terms box. The accepted version is `driver-terms-v1`, stored with the time. The box starts unchecked. Signup icons sit beside the text labels.

## Maps and addresses (2026-10-23)

Quick Apply now asks for a Georgia home address. The street stays on a private record. The ZIP is what coverage and unassigned distances use. Trip length is stored to the nearest half mile, as driving miles when a routing key is set and as a labeled straight line otherwise. The feed can show one-mile circles around pickup ZIP centers. An address that was not matched is flagged for admin. Missing coordinates show “—”.

## West Metro fallback (2026-10-23)

Drivers with no home ZIP are measured from Austell 30106 in West Metro, and from Lawrenceville 30043 in East Gwinnett. Five local drivers had no home ZIP. Each got an audit row for that fallback. Their saved 25-mile coverage was left in place.

## Areas I cover (2026-10-23)

Drivers save one coverage preference: Georgia cities, ZIP codes, and a radius, combined with OR. The feed uses it unless Show all Georgia jobs is on. Alerts ignore that switch and follow coverage only. Unassigned distances are ZIP-centroid miles, rounded to the nearest mile. Existing local drivers were backfilled to 25 miles from home, or from the zone center when they had no home ZIP.

## Claim race (2026-10-23)

A second claim said the driver could not claim because eligibility ran before the job was checked. The driver was still eligible; the job was already assigned. `claim_job` now locks the job and reports it taken before eligibility. The driver home shows “Sorry, another driver just took this job.” The database test uses two eligible drivers: one wins, the other gets “job already taken.”

## Georgia feed (2026-10-23)

Pickup and drop-off ZIP codes must be in the Georgia centroid table. Drivers see every open job, including outside their zone, and can filter the feed. Accepting requires an active driver, Online, and a matching vehicle. A job that has been open for 20 minutes with no driver is marked for admin.

## Back navigation (2026-10-23)

Every Get Ready to Drive step has “← Get Ready to Drive” at the top and in a bar at the bottom. Saving a step returns to the checklist and shows Saved. Customer, driver, admin, and help detail pages have a back link to their parent.

## Online switch (2026-10-23)

The Driver home control is a switch. It stays Offline or Online until the server confirms the change. A failed check is written under the switch and links to the checklist. A newly approved driver sees the approval prompt until the first time they go Online, or until they dismiss it. After that, Offline says they will not get new job alerts.

## Help requests (2026-10-23)

Customers use `/help` instead of starting a chat with admin. A request gets a case number (HR-####), a status of Open, Waiting on you, or Resolved, and an optional private photo. The person sees their own requests. An admin sees the queue at `/admin/help`, replies, changes the status, and can open the related job. Replies and status changes are audit-logged. Drivers also get driver topics and still have Pickuply Support.

## Driver review and messages (2026-10-23)

Local only. Approve driver marks the vehicle eligible, leaves the driver Offline, and sends an in-app notice. Request documents flags checklist items and posts the note in Pickuply Support. Customers cannot start that thread. Job chat closes when the job is completed or cancelled. The original chat text stays available to admin; everyone else sees phone numbers and emails replaced.

## Driver readiness (2026-10-23)

Local only. Quick Apply already stored the license photo and vehicle type, but the checklist ignored both and Online still demanded a separately approved vehicle. The checklist now reads those same rows. License is its own line. Payout setup is a card, not a step. A removed driver contacts support. Only an admin can reopen that application. Existing local `approved_new` drivers were moved to `active` and left Offline, with an audit row.

## Pending driver mode (2026-10-23)

Local only. The profile mode button already calls the server action directly in 19d773f. A pending applicant who switches to driving stays on driver home and sees the application status plus the Get Ready to Drive checklist. Checklist steps under `/driver/ready` stay open to that applicant. Paused and removed drivers see that status in plain language. Earnings, alerts, and payout setup stay limited to the driver role, so a pending or removed applicant does not get them.

## Profile, mode, and four-step job actions (2026-10-22)

Local only. Profile keeps Sign out and adds the masked phone, mode switch, Help, Terms, and Privacy. The Online switch is the first control on driver home and follows the server result. A cookie remembers customer or driver mode and does not change the role. New signups enter a first name. Fresh local phones 555-555-0201 through 0205 stay unused by tests. Their codes are gitignored. The customer and driver job screens share four milestones, and Driver Confirmed stays current until the trip starts.

## Customer tracking (2026-10-22)

Local UI only. The customer job page shows four milestones: Request & Price, Driver Confirmed, Pickup, and Delivered. Driver Confirmed stays incomplete until the job is assigned and the card is authorized. The old ten-step list is under View activity history. Driver screens still use the detailed tracker.

## Test account isolation (2026-10-24)

Local only. Profiles and jobs carry `is_test`. Test and real accounts cannot book each other. Feeds, offers, alerts, feed signals, messages, and announcements stay in one lane. A test admin cannot read or change real rows. Admin totals hide test rows unless Include test data is on. `/admin/test-data` previews counts and retires test rows after a confirmation phrase. Payments, ledger lines, messages, and the audit log stay. Test earnings are excluded from transfers, and a test job cannot store a live Stripe payment. A fresh local database applied `0001` through `0071` and the full database suite passed, 32 files and 553 tests. `0060` creates the phone-restriction function before the function that calls it, and `0071` does not grant drivers a direct call to the eligibility function. Refund and card-dispute lists on `/admin/payments` follow the same test-data filter as the rest of admin. Include test data is a normal link, so the filter change loads as its own page. The suite was run again after that change and passed, 32 files and 553 tests.

## Hosted migrations (2026-10-24)

Project `uyhithfdmphilleusiom`. Versions `0001` through `0013` were recorded as already applied and were not run again. Versions `0014` through `0071` were applied from this working tree, one file at a time. The history table has 71 versions and no gaps. Every public table has row level security. The original three accounts, one job, one private row, two photos, two zones, and one settings row are still there. `0049` published that job from `requested` to `open` and wrote one audit row, `publish_waiting_request`. There is a second job event. `pg_cron` and `pg_net` are still off. The phone protection secret is not in Vault yet. The site was not deployed.

## Deployed test roster (2026-10-24)

Local only. Thirteen synthetic 555 numbers, 0301 through 0313, exist on local Supabase with roles, jobs, one held ledger row, and one dispute. The provision script marks them `is_test`. No Stripe ids and no payouts are enabled. The production project behind pickuplyapp.com was not changed. Sign-in codes are not in git. Using that project for these accounts is approved in principle and still needs a separate OK before any hosted write. See `docs/DEPLOYED_TEST_ACCOUNTS.md`.

## Walkthrough UX (2026-10-24)

Local only. Address search works before sign-in. An authorization sends one notice to the customer and one to the driver. The pay button says Confirm booking. Before approval, phones show Get Ready above a read-only job feed. After Got it, “Delivery confirmed — thanks!” stays above the review. Closed chat links to Help and Report a problem. Earnings say held until payout setup, then the 48-hour send time, and Scheduled once payouts are ready. Announcement Reply opens Pickuply Support. Suspension defaults to no end date, with 24 hours, 3 days, 7 days, 30 days, and a custom Eastern date. iPhone Safari gets an Add to Home Screen panel.

## Untested after Step 5

- A transfer that Stripe actually creates, and the driver's bank payout after that. This sandbox cannot finish Express terms without a person passing the captcha.
- Receipt email. Resend is not configured.
- The 24-hour auto-complete path on a delivered job. The cron was called and returned ok.
- A customer cancel click. The release-before-capture refund was tested.
- Hosted deploy. Do not apply `0014` through `0027` or deploy until that is approved.

## Live test site (2026-10-24)

`https://pickuplyapp.com` is the testing site. Production on the Vercel project `pickuply` was already Ready and serving that domain. The address, phone, and coverage fixes were already committed and pushed as `2765d42`. No secret values were copied into Vercel from this pass.

Checked on the live site: street search returns house numbers and fills street, city, and ZIP on desktop and a phone-sized screen. The signed-in test customer sees a formatted phone. Signed-out profile and admin pages redirect away. The Areas I cover dropdown on driver application loads 629 Georgia cities and can select more than one, on desktop and a phone-sized screen. The application was not submitted. Messages opens and shows no conversations for that account. Google Places stays server-only. The browser map still uses the text fallback because Vercel has `GOOGLE_MAPS_API_KEY` and the app reads `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`. Stripe, Twilio, Resend, push, driving miles, and the cron secret are not on Vercel. Stripe keys in `.env.local` are test keys. The local webhook secret must not be reused for the hosted endpoint.

## Offer commission (2026-10-24)

Local only. A driver offer is the customer price. Pickuply keeps 15% of that offer and the driver receives the other 85%, rounded half up. The customer pays the offer plus card processing. Pickuply does not absorb that processing fee, and there is no extra service fee. Offer floors stay $35, and $50 for junk removal. The rate is stored on the offer and copied to the job. Older rows keep the cents already saved. Migration `0073` is applied on the local database only. The hosted database was not changed, and the site was not deployed.

## Pricing clarification (2026-10-25)

Local only. Pickuply's commission stays 15% of the customer-facing offer and is deducted from that offer. The driver receives the other 85%, rounded half up. The customer pays the offer plus the card processing fee. Pickuply does not absorb that fee, and there is no extra platform or service fee. Offer floors stay $35, and $50 for junk removal. Drivers see the commission and estimated earnings before they confirm an offer. Checkout lists the stored offer and the stored card processing fee on separate lines when those amounts add up to the stored total. A stored total that does not match is charged as one line, so older jobs are not repriced. Migration `0073` already had this split. Its header now states that stored cents are left alone. The posted-price floor was in that file but missing from the local database, so `0074` installs the same guard here. It does not rewrite stored cents. The hosted database was not changed, and the site was not deployed. Card-network rules for charging this fee, including on debit and prepaid cards, still need a review before live payments. `npm run typecheck` passed. `npm run test:unit` passed, 156 tests. `supabase test db` passed, 34 files and 589 tests.

## Profile email (2026-10-25)

Local only. Customers can enter an optional email on a new quote, and drivers can enter one on the application. The same `profiles.email` value is prefilled and can be changed in customer or driver profile settings. A blank value does not erase a saved address. The address is not marked verified, phone sign-in is unchanged, and outbound email stays off. Checkout passes a saved email to Stripe and still starts when there is none. Migration `0075` is local only. Hosted accounts were not provisioned, and the site was not deployed. `npm run typecheck` passed. `npm run test:unit` passed, 158 tests. `supabase test db` passed, 35 files and 597 tests. The hosted booking walk was not run.

## Release blockers (2026-10-25)

Local only. The junk seed budget is $50, and a junk budget of $40 is rejected by the database test. The quote-to-booking test passed: an admin sends a $60 offer in West Metro, the customer accepts, one eligible driver claims it, and the other driver is told the job was taken. The assigned driver sees the street and awaiting payment. The other driver does not see the street. The admin review form now asks for a zone, which sending a quote already required.

The hosted dump from 2026-10-25 was restored into the disposable local database `pickuply_backup_check` and was not applied back to the hosted project. That copy has migrations 0001 through 0072, pricing settings 1000 / 1000 / 290 / 30, 9 profiles, 4 jobs, no payment or ledger rows, and 76 public policies. It has no storage file bytes and no grants. A separate hosted provision script and OTP merge script stay refused unless the exact project flag is passed. Neither was run. The current local provision script still refuses the hosted project.

`npm run typecheck` passed. `npm run test:unit` passed, 167 tests. `supabase test db` passed, 35 files and 598 tests. Hosted migrations were not applied, hosted accounts were not created, OTP settings were not changed, and the site was not deployed.

The hosted provision script marks only an empty new customer profile. A roster phone that already has a name, another role, or any job stops the script before the fixture changes it. The backup limits and the database rollback are written in `docs/DEPLOYMENT.md`.

## Pricing and email release (2026-10-25)

Production is the GitHub merge `0024ea7` on `main`, which contains release commit `3fd8d6f`. Vercel deployment `dpl_Cikgg3dwNid5J98NLDysrQZBBPL6` is Ready and serves pickuplyapp.com. The previous production deployment `dpl_DhujmB6sEyHz5pXMvuN2wg9A67se` (`2765d42`, dirty CLI upload) is still available for an application rollback. The 2026-10-25 hosted dump remains outside the repo and was not restored onto the hosted database.

Hosted project `uyhithfdmphilleusiom` now has versions `0073`, `0074`, and `0075` recorded after `0072`. Settings are 1500 / 0 / 290 / 30. A $50 offer breaks down to $42.50 driver earnings, $7.50 commission, $1.80 card processing, and $51.80 customer total. The four existing jobs are unchanged: price 7755, driver pay 6500, platform fee 1000, service fee 255, and no stored commission rate. Stripe webhook `we_1UUPtZD5IFQdbLkyQz2rWJv2` is enabled, test mode, and pointed at `https://pickuplyapp.com/api/stripe/webhook`. An unsigned post to that route returns 400. The temporary pricing hold was removed after those checks. A new quote and a driver offer were not created on the live site: the existing hosted phones are not the 555 test roster, and sending a code would text a real phone. The hosted test roster and OTP merge were not run.

## UAT fixes (2026-10-25)

Local only. Migration `0076` is applied on the local database and is not applied to hosted project `uyhithfdmphilleusiom`. The site was not deployed.

A synthetic admin can no longer read a real `job_private` row, a real job photo row, or the photo file in storage. The older storage read policy had still allowed the file. A real admin still can. Customers and the assigned driver keep their own access. A Get a quote request is saved as `requested` and stays off the driver feed until an admin sends a price and the customer accepts it. Name your price and budget range still open immediately. Driver completion shows held, pending, or available earnings and does not call held money an immediate payout. Both review screens have a Not now link that leaves the page without submitting a review. Stripe rejected a static card list and also rejected combining allowed and excluded methods. Checkout now excludes every non-card method and hides Link as a wallet. A separated 7-digit phone is rejected in chat. Synthetic fixture commission labels follow the stored cents. Real job cents are not rewritten.

Pre-deployment checks on 2026-10-25: `npm run typecheck` passed. `npm run test:unit` passed, 169 tests. `supabase test db` passed, 36 files and 630 tests. The headless request wizard passed, 9 tests. The driver feed refresh test passed, 1 test. The local walkthrough passed, 1 test, with steps 01 through 07 and 09 through 10 passing. Email verification is still not built. A Stripe test Checkout page showed only Card, charged $62.10, and created a manual-capture authorization that was then canceled. `scripts/sql/0076-rollback.sql` was applied inside a transaction and then rolled back, so the local database stayed on 0076. Running that rollback restores the private-data hole, so a Vercel rollback alone is not a safe recovery. Hosted project `uyhithfdmphilleusiom` still does not have 0076. The site was not deployed.

## License date (2026-10-24)

A license or uploaded insurance date stays valid through the end of that calendar day in Georgia (`America/New_York`). `set_driver_online`, license upload, insurance upload, and quick apply compare that date with `georgia_today()` instead of UTC `current_date`. Approval, Driver Terms, suspension, and test-data isolation are unchanged. A genuinely expired license still blocks Online and names the date. Missing insurance still does not block Online. The full database suite passed, 33 files and 570 tests. Hosted project `uyhithfdmphilleusiom` now has version `0072`. No driver rows were changed, and the site was not redeployed.

## Release (2026-10-25)

Merged to main: `7b6b3ad` (quote stays hidden until the customer accepts, and the card is held until delivery), `b017119` (Quick Apply requires an email), and `aacce33` (admin health records each scheduled job). Live production deployment `dpl_5VVLWVJb9ujfQtgfptMm3N5U6KPV` on https://pickuplyapp.com. Hosted migrations `0077` and `0078` are applied.

Manual profiles ending 0201, 0202, 0203, 0204, and 0205 are `is_test`, with an audit row for each profile and for the three jobs those customers owned. Job `cb4549a4-88fb-4866-85a5-0adcce9796cb` was released and is open with no driver and no payment. Job `594edd98-bc38-46fe-bebe-99c0c9d2b95c` was released, then that job and `da26863c-05d3-490e-af44-dc7985a97978` were retired. Audit history and the synthetic accounts were kept.

`pg_cron`, `pg_net`, and Vault are on. `CRON_SECRET` was missing in Vercel, so a production secret was created and the same value was stored in Vault as `pickuply_cron_secret`. The public site URL is `pickuply_app_url`. The schedule commands read Vault when they run and do not contain the secret. Stripe test mode held: the payment-deadline run calls Stripe only after the key passes the `sk_test_` check, and that run succeeded. The first health rows, all succeeded, finished at 2026-10-26 02:21 UTC: funnel cleanup 02:21:10, driver transfers 02:21:11, notifications 02:21:25, delivery capture 02:21:30, and payment deadlines 02:21:31. Two overdue test assignments were released. No real assignment was overdue, and there was nothing ready to capture or transfer.

Fresh signup numbers 555-555-0401, 0402, and 0403 have no profile yet. Migration `0079` marks a new 555-555 profile as `is_test` when the code is confirmed. The person still enters a name. Existing profiles are unchanged.

A test driver application notifies test admins only. It no longer fails with “test accounts cannot change real account data” when a real admin also exists. Migration `0080` is applied on the hosted project. The local database test passed, 1 file and 3 tests.

Delivery keeps the existing statuses. Start trip, Arrived at pickup, Item loaded, Arrived at drop-off, and Delivered are the driver buttons, one at a time. A missing delivery photo now says to add the photo. It no longer says the step is unavailable. The pickup review lasts 10 minutes. The notifications schedule still closes expired reviews, up to 5 minutes late. After the deadline, the driver's next step also closes an eligible review on the server. A reported problem still blocks that step. Migration `0083` records a deadline for an existing pickup review from the pickup event, skips disputes, rejections, and decisions already made, and flags an unclear record. It does not change a job's status. A junk job needs a disposal receipt when it has a dump fee or the receipt flag. A junk job that is not a disposal does not. Migrations `0082` and `0083` are local only.

Driver Jobs is a direct list of available, assigned, active, awaiting-payment, completed, and closed jobs. The phone scroll panel resets when a new screen opens. The active role badge sits in the header. Report a problem lives under Help, and stays on the pickup review and delivery confirmation. Contact preferences moved to Profile. Driver amounts show the job amount and estimated earnings. Confirm booking sits under the job summary. The $250 damage-refund sentence was removed from the app screens. The product spec still states a $250 damage limit, and the Terms do not set a payout. Those legal sentences need a review before they change. A Get a quote request stays hidden from drivers until the customer accepts the admin price. After acceptance the job is open and a driver claims it. Migration `0081` is applied on the hosted project and makes an unaccepted quote visible. Migration `0084` is local only and puts that request back off the driver feed. A real admin Payments page leaves synthetic captures out until Include test data is on. The full local database suite passed: 41 files, 689 tests.

On a delivered job, Drop-off Review sits under the customer status. It shows the drop-off photo, Confirm Delivery, and Report a Problem. Confirm Delivery still uses the existing capture. A problem report still pauses capture. The 10-minute pickup review is unchanged. The driver sees gray “Awaiting customer confirmation,” then green “Delivery complete.”

Customer account navigation lists Offers immediately before Help on the phone header, the desktop customer menu, and Profile. Offers opens the existing requests list. Customer and driver job screens keep the status and the one next action at the top. Job details, route history, photos, and messages start collapsed. Addresses and map links stay open for the driver. Payment, proof, dispute, and delivery steps are unchanged. This is local only and is not deployed.

Customer My Deliveries uses Requests, Active, and History. Each saved status, including disputed and retired jobs, is in one list. A job page uses Progress, Offers, and Details, with the current review or payment action above those tabs. Driver Jobs keeps Available, My Jobs, Active, Awaiting Payment, Completed, and Closed, with a count on each. Proof thumbnails open a larger preview. Dates display in the Georgia time zone. Pickup and drop-off contact fields, item-size classes, and two-person rules were not added.

The public blog is at /blog and /blog/[slug]. Only published articles are listed, searched, or included in the sitemap. Drafts stay private, including their images in the private blog-images bucket. Admins create, preview, publish, unpublish, and delete articles at /admin/blog. The homepage shows the three newest published articles and hides that section when there are none. Migration 0085 is local only and has not been applied to the hosted database. A later local migration, 0086, keeps the old address of a published article working after an admin changes it, and published images are not stored in a shared cache.

The public support form is at /contact. Signed-in visitors can read replies to their own requests. Logged-out replies are emailed only when email delivery succeeds. A guest reply stays Open and says the email was not sent until that delivery succeeds. Admins manage requests at /admin/support, including internal notes. Migrations 0087 and 0088 are local only. The existing job problem report and signed-in support chat stay in place. No articles were invented.

Optional analytics stay off until a visitor allows cookies. Google Tag Manager GTM-WJ6GFSH4 is the only tag script. Google Analytics and the Meta pixel are not added in the app. A Meta purchase event is prepared only after a live full capture, never for a card hold, a test charge, or a synthetic account. The Tag Manager container still needs those tags configured before they send anything. Cookie settings can withdraw that choice and clear analytics cookies. A new offer is recorded once. A driver application, a driver registration, and a driver approval are separate events. Booking confirmed is only the card hold. Purchase is only a live captured charge. The cookie bar is inside a Suspense boundary so the production build can prerender pages that read the current path.

An offline approved driver sees “You're currently offline. Go online to submit an offer.” at the top of the offer form, with Go Online. Going online keeps the typed amount and does not send the offer. The database still rejects an offer from an offline driver. An unapproved driver does not get that Go Online button. All Georgia Requests counts only eligible open jobs outside the driver's saved areas, so a count of 0 means those jobs are already under Matched for You, or there are no other open requests. The empty text says which. New in-app alerts play one short sound and show a banner. Refresh and a second tab do not play that alert again. Sounds, new-job alerts, messages, and delivery updates are device settings on Profile. Background push still uses the existing opt-in and is not sent for synthetic accounts. This is local only and is not deployed.

Blog and Contact stay on the public header and footer. Signed-in customer and driver menus keep Help and do not list Blog or Contact. Admin keeps Blog and Support Inbox. `/blog`, `/contact`, and `/support` still open directly.

A regular delivery no longer waits for the customer after Item loaded. The driver goes on to the drop-off, adds the drop-off photo, and marks Delivered. The customer then sees “Does everything look good?” and can confirm or report an issue. Junk removal uses one completion photo and Junk removed. It does not ask for a customer drop-off. A disposal receipt is still required when that job already needs one. Confirmation and the 24-hour clock start at that service’s finish, which is the existing `delivered` status. A dispute still blocks capture. Migration `0089` is local only and has not been applied to the hosted database. Existing job rows were not rewritten.

The admin request page now has a Delivery proof section. It shows pickup and drop-off proof for a delivery, the removal completion photo for junk, and a disposal receipt when one is required or already uploaded. Request photos stay in their own section. The photos use the existing private bucket and short-lived signed links. Database permissions were not changed. This is local only and is not deployed.

## Approved drivers and an expired license (2026-11-02)

An approved driver can go Online and submit an offer after the license date has passed. The live Online check still requires Driver Terms version 2 and, for a real driver, an insurance card. It no longer returns “Your license expired…”. Migration `0124` is applied on the local database and on hosted project `uyhithfdmphilleusiom`. The approved driver named john is Online. A missing license photo, missing insurance for a real driver, Driver Terms that are not accepted, an expired insurance card, a pending application, and a paused or removed account still block Online.

Live offers were blocked by “Finish payout setup before accepting jobs” because payments are in live mode and that driver has no Stripe payout account. Migration `0125` removes that block from `assert_driver_can_take_job` on the local database and on the hosted project. Payout setup still holds earnings until it is finished. It does not block an offer. The site was not redeployed. A job that asks for a different vehicle still cannot be offered.

Existing open requests can take an offer without a pickup time. The customer's timing stays on the request. A date or window is checked only when the driver sends one. Open requests that were still marked as test are regular requests now, so approved drivers can see them and offer. Migration `0126` is on the local database and the hosted project. No offer was left behind by the check. The site was not redeployed.

## Admin sign out (2026-11-04)

The admin menu now has Sign out. On a phone it sits on the Menu row. On a wider screen it sits at the top of the admin sidebar. It uses the same sign-out action as the header: the server session and the browser session are cleared, then the person lands on `/`. The header Sign out button is unchanged. This is local only and is not deployed.
