# Privacy and recruitment readiness release

Prepared December 29, 2026 on `maintenance/privacy-and-recruitment-readiness`, from `main` at `b866b5c`. Everything here was built and tested locally. Nothing was merged into `main`, deployed, applied to the hosted database, configured in production, published, or sent. Dallas remains locked in production.

Production baseline: commit `215c847`, DigitalOcean deployment `fb1aaf95-945c-4305-9aac-769bc07e36ab`, schema `0189`. That deployment replaced `d7c05aeb` at 2026-12-29T12:40:12Z through the separately coordinated configuration update. Commit `3496966` records it.

## 1. Security findings and remediation

| Finding | Remediation | Migration |
| --- | --- | --- |
| An assigned driver could read the whole `job_private` row, including customer phone and email, with no time limit | Only the customer and admins read `job_private`. The assigned driver gets operational fields from `driver_job_details()` | `0190` |
| `/jobs/[id]` loaded and could display that contact data to the assigned driver | The server checks ownership or admin status before requesting private fields. Drivers are sent to `/driver/jobs/[id]` | app |
| Driver access to addresses never ended | Access ends 24 hours after completion. A dispute starts the same clock and cannot extend or reopen it. Afterwards the driver is pointed to support | `0190` |
| Contact typed into addresses, names, or notes reached drivers | Phone numbers and email addresses in those fields are hidden | `0190` |
| Drivers could read event payloads with payment ids and internal reasons | Drivers read plain status history. `driver_job_timeline()` returns type, time, and status only | `0190` |
| Drivers could read the customer's written complaint | Drivers read only their own reports | `0190` |
| Reviews and inbox labels could carry contact details | Reviews are filtered. Driver inbox labels use the redacted description | `0190` |
| Signed-in users could rewrite their own phone, account age, and hold fields through the API | A trigger refuses direct edits of those fields | `0190` |
| Anyone could call `backfill_profile_names()` | Access revoked | `0190` |
| Drivers could write their own terms acceptance through the API | Only the acceptance functions can write it | `0192` |
| Suspended accounts could still receive job texts and the older feed | Suspension is checked there too | `0194` |
| Admin release or removal of an account could clear a phone restriction | Refused until the restriction is lifted | `0191` |

### Historical exposure review (read-only)

- 12 real jobs were exposed: 11 completed between November 12 and December 24, and 1 disputed since December 21. They involve 6 drivers and 11 customers. All 12 held a phone number and an email address. No real job was active during the review.
- 8 more real jobs, now cancelled, were assigned at some point, so their drivers had the same access for a time. 3 of those had payment authorized. 19 test jobs were also assigned.
- No records were changed.

**Whether anyone accessed contact data cannot be determined.** The database logs only schema changes (`log_statement = ddl`), `pgaudit.log` is `none`, and there are no auth audit rows. Query statistics since December 4 show 2,919 reads in the shape the shared customer and admin page uses and 305 in the shape the driver page uses, which omits contact fields. The statistics carry no user identity, and a driver opening `/jobs/[id]` would have produced the same shape as a customer. The one other matching query was this investigation's own count. Nothing before December 4 is covered.

No customer phone or email was found in messages, texts, or notifications sent to drivers. One support match was unrelated. One access note containing contact details belonged to a cancelled job that was never assigned. One replacement notice on December 1 contained an address. This is neither evidence of a breach nor proof that none occurred. Counsel should decide whether any notice duty applies.

### Remaining exposure
- After expiry the assigned driver can still read the `jobs` row (description, notes, listing link, store order number, admin note, detail request, Stripe payment id) and job photos. Closing that needs a wider change to how drivers read jobs. On real assigned jobs, 7 have notes, 1 has a listing link, 1 has a payment id, and none of the notes or descriptions matched the contact filter.
- Five messages contain a pickup address typed by a participant. Messages are kept.
- The contact filter catches common formats only.

### Authorization results

Each row was checked in the database (`0190`), through the REST API with that person's own token, and through the app routes, including the server-rendered payload.

| Who | Phone and email | Addresses and notes | Result |
| --- | --- | --- | --- |
| Unassigned driver | Denied | Denied | Pass |
| Assigned driver, active booking | Denied | Allowed | Pass |
| Assigned driver, just after completion | Denied | Allowed, with expiry shown | Pass |
| Assigned driver, over 24 hours after completion | Denied | Denied, support link shown | Pass |
| Driver in a dispute | Denied | First 24 hours only, then support | Pass |
| Unrelated customer | Denied | Denied | Pass |
| Authorized customer | Allowed | Allowed | Pass |
| Authorized administrator | Allowed | Allowed | Pass |
| Signed-out visitor | Denied | Denied | Pass |

Delivery, confirmation, capture, earnings, tips, refunds, cancellation, disputes, support replies, and messaging all passed with these rules in place.

## 2. Phone protection

`0191` separates declined applications from disciplinary removal. Declines, missing documents, unfinished onboarding, and voluntary deletion create no restriction. Suspensions and disciplinary removals do, with a category, reason, end date, and audit record. Admins use the new Disciplinary removal section on the driver page.

Setup, backup, recovery, and rotation are in "Phone protection secret" in `docs/DEPLOYMENT.md`. `scripts/sql/configure-phone-hmac.sql` has the database generate 32 random bytes and store them in Vault. It returns only two booleans and a count. Each restriction records a non-reversible check of its key, so a lost or replaced secret raises a warning and holds newer accounts. Locally, the admin warning disappeared after setup.

Production today has no secret, no restrictions, and one suspended account. Between `0191` and setup, that account's deletion would wait.

## 3. Terms

Drafts for owner and legal review, unpublished:
- `docs/legal/CUSTOMER_TERMS_DRAFT.md`
- `docs/legal/DRIVER_TERMS_DRAFT.md`

The drafts match the database: 5% service fee on top of the offer, 15% commission, no tax collected, and $0 cancellation and trip fees. A $50 offer totals $52.50 and pays the driver $42.50. No pricing code changed.

`0192` makes the single published row in `driver_terms_versions` authoritative. `driver-terms-v2` stays current and `driver-terms-v3` is a hidden draft. The page, onboarding, and dashboard show a document only when its version and content hash match. Acceptance must name the current version. History in `driver_terms_acceptances` is append-only and keeps original times. In production, 88 drivers have v2 and will not be prompted. The 7 with v1 or no version will be asked once.

To publish v3 after approval: finalize `lib/legal/driver-terms.ts`, deploy it, compute the hash with the command in `0192`, and run `select public.publish_driver_terms('driver-terms-v3', '<hash>', '<who approved and why>');`.

## 4. Google Places

- Production street suggestions work again. No key was changed by this work and the browser Maps key is untouched.
- The server key has an API restriction: legacy Places, Geocoding, Time Zone, Static Maps, and Routes are all refused. Confirming that Places API (New) is the only allowed API needs the Google Cloud console.
- Billing and quota could not be read because no Google Cloud credentials were available.
- Failures log one line with operation, category, and status codes. Keys, queries, addresses, and error text are never logged.
- With several markets searchable, a ZIP, state, known city, or nearby ZIP narrows the search to one market. The drop-off search uses the pickup ZIP and driver signup uses the home ZIP. A search with no clue still calls Google once per market.
- Debounce (450 ms), the 3-character minimum, session tokens, and the quota pause were reviewed and kept. A failed details lookup now starts a new session and falls back to manual entry.

Live checks: Duluth 30096, Atlanta 30303, Dallas GA 30132, Dallas TX 75201, Irving 75060, and Garland 75040 resolved correctly. Plano 75074 and Arlington 76010 were refused. Google offered no Austin result, and the Ferris, TX result it offered was refused. A bare "Dallas" offered both cities.

## 5. Markets, registration, and coverage

- Every market uses the same site, `/drive`, `/login?next=/driver/onboarding&intent=driver`, sign-in, and application.
- Applicants type a ZIP. City and state fill in and the database assigns the market. Campaign parameters and forged fields have no effect.
- Coverage offers the whole area, a radius, cities, and ZIP codes, with search boxes limited to that area. Existing Georgia preferences stay in `driver_feed_filters`. Each additional market has its own row in `driver_market_coverage`. Applicants can save preferences without gaining access. General browsing still ignores preferences, as before.
- Customer accounts are not tied to a market. The pickup ZIP decides each request's market.

### Homepage wording
Wording now comes from market configuration and refreshes within about 5 minutes. If markets cannot be read, the server logs `service_area_markets_unavailable`, shows today's wording, and retries after a minute. While Georgia is the only active market the page reads exactly as before, which keeps current search text.

| Place | Today | With more markets |
| --- | --- | --- |
| Badge | Early access · Serving Georgia | Early access · Serving {open markets} |
| Footer | Serving Georgia · Early access | Serving {open markets} · Early access |
| Area card | Serving Georgia. Pickup and delivery across Georgia. | Serving {open markets}. Pickup and delivery in {open markets}. |
| Area card, new | none | Coming soon to {recruiting markets}. We're recruiting drivers there now. |
| Artwork | Georgia outline | Neutral pin once another market is open |
| Heading | Local Pickup & Delivery in Metro Atlanta | ...in Metro Atlanta and {open markets} |
| Description | ...with Pickuply in Georgia. | ...with Pickuply in {open markets}. |
| Example route | Smyrna, GA to Austell, GA | Seller's location to Your home |

### Pre-launch recruitment
A `dfw_` campaign on `/drive` shows "Pickuply is coming to Dallas. Apply to join our driver network ahead of our launch." and "Work and earnings are not guaranteed." Other visitors keep the Georgia page. After signup the wording follows the driver's actual market across the application, confirmation, dashboard, checklist, insurance step, and notifications. Waiting drivers get no Online switch, feed, or job alerts.

### Launch stages
Unlocking a market allows recruitment only. `driver_approval`, `customer_requests`, and `paid_bookings` each need `select public.set_market_stage_authorization('<slug>', '<stage>', true, '<reason>');` from the database owner. No API role can run it. Each change is audited, and legal and insurance clearance still applies. Georgia is unaffected.

### Admin
Driver SMS campaigns require one or more markets, a status, a reviewed audience and count, and confirmation. The database enforces the filters and removes duplicates. On phones the admin header scrolls away.

## 6. Test results

| Check | Result |
| --- | --- |
| Database tests (`node scripts/isolated-db.mjs test`) | 1,771 assertions passed across 78 files. All 504 new assertions passed: `0190` 60, `0191` 106, `0192` 85, `0193` 83, `0194` 107, `0195` 63. 16 older files fail in the same way on schema `0189` |
| Unit and integration (`npm run test:unit`) | 833 passed, 1 skipped, 0 failed |
| Browser (`e2e maintenance.spec`) | 9 of 9 passed |
| Browser (`e2e market`) | 3 of 3 passed |
| Migration rehearsal | 18 of 18 passed |
| Typecheck (`npm run typecheck`) | Passed |
| Production build (`next build`) | Passed. `/` stays partially prerendered and refreshes every 5 minutes |
| Lint on changed files | No new findings. 4 errors and 4 warnings predate this work |

"DB" is a `supabase/tests` file. "Browser" is `e2e-local/maintenance.spec.ts` or `markets.spec.ts`. Browser tests ran at 1280×900 and 390×844, and the admin header was also checked at 360×640 and 820×1000.

| Scenario | Expected | Actual | Where |
| --- | --- | --- | --- |
| 30096, 30303, 30132 | Georgia | Georgia | DB 0194, browser |
| 75201, 75060, 75040 | Dallas | Dallas | DB 0194, browser |
| 78701, 75074, 76010, 37402 | Refused as unsupported | Refused | DB 0194, browser |
| Incomplete or invalid ZIP | Specific message | Shown | Browser, unit |
| All 952 Georgia ZIPs | Recruit, cover, and take jobs in Georgia | 952 of 952 | DB 0194 |
| Shared registration | Same link and form in both markets | Same | Browser |
| Dallas campaign with 30132 | Assigned to Georgia | Georgia | DB 0194, browser |
| Google available | Fills the address | Filled | Browser (stand-in), live module check |
| Google failing | Manual entry works | Works | Browser, unit |
| New applicant | Pending, preferences saved, no work | As expected | DB 0194, browser |
| Existing Georgia driver | Access and coverage unchanged | Unchanged | Rehearsal, DB 0194 |
| Home ZIP change | No new market access | None | DB 0194 |
| Two memberships | Separate coverage per market | Separate | DB 0194, browser |
| Radius, city, ZIP, whole area | Match inside the market only | Inside only | DB 0194, browser |
| Forged coverage or membership | Refused | Refused | DB 0194, browser |
| Pending, paused, removed, suspended | No unauthorized access | None | DB 0187, 0194 |
| Feed, alerts, texts, offers | Isolated by market | Isolated | DB 0187, 0193, 0194 |
| Recruitment activation | Recruitment only, audited | As expected | DB 0193, rehearsal, browser |
| Approval before authorization | Refused | Refused | DB 0193, browser |
| Closed customer requests | Refused with message | Refused | DB 0187, 0193, browser |
| Paid bookings restricted | Refused | Refused | DB 0185, 0193, browser |
| Georgia and Dallas requests, one account | Each in its pickup market | As expected | DB 0187, browser |
| Cross-market request | Refused | Refused | DB 0187, browser |
| Pre-launch messaging | No job or Online prompts | None | DB 0193, browser, unit |
| Pause and rollback | Applications kept | Kept | DB 0193, browser |
| SMS audiences | Isolated, deduplicated, confirmed; suspended and opted-out excluded | As expected | DB 0195, browser |
| Contact privacy | See section 1 | Pass | DB 0190, browser, unit |
| Terms acceptance | Once per version, history kept, stale refused | As expected | DB 0192, browser |
| Phone restrictions and Vault | Only discipline and suspension; warning clears | As expected | DB 0191, browser |
| Admin header | Scrolls on phones, pinned on desktop, focus visible | As expected | Browser |
| Inbound webhook | Malformed signed input gets 400; other handling kept | As expected | Unit |

### Georgia regression

| Area | Result | Where |
| --- | --- | --- |
| ZIP codes, memberships, coverage | Pass | DB 0185, 0186, 0041, 0194, rehearsal |
| Driver registration and approval | Pass | DB 0030, 0194, browser |
| Customer requests, offers, selection | Pass | DB 0053, 0170, 0190, browser |
| Authorization, capture, cancellation, refunds | Pass | DB 0025, 0073, 0190 |
| Tips | Pass | DB 0180, 0190 |
| Transfers and payouts | Pass | DB 0165–0169, `historical_allocation` |
| Messaging | Pass | DB 0017, 0047, 0190, browser |
| SMS, consent, opt-out | Pass | DB 0055, 0195, unit |
| Admin operations | Pass | DB 0057, 0060, 0062, 0129, browser |
| Historical records and pricing | Unchanged | Rehearsal |

### How to try it locally
Run `node scripts/isolated-db.mjs start`, `reset`, `seed`, and `dev`, then open http://127.0.0.1:3011. Sign in as admin `5555550126` (code `101126`), driver `5555550124` (`101124`), or a new applicant `5555550199` (`101199`).

## 7. Migrations

| Version | Purpose |
| --- | --- |
| `0190_customer_contact_privacy` | Contact privacy and 24-hour expiry |
| `0191_phone_restrictions` | Disciplinary removals and key checks |
| `0192_driver_terms_versions` | Terms versions and acceptance history |
| `0193_launch_stages` | Owner authorization per launch stage |
| `0194_driver_coverage` | Coverage per market |
| `0195_sms_market_filters` | SMS market filters |

Each has `supabase/rollbacks/<version>_rollback.sql`. Hosted history ends at `0189`. All functions these migrations patch match the local copy.

Rehearsal (`node scripts/isolated-db.mjs reset --through 0184`, then `rehearse-maintenance`) passed all 18 checks on a populated database: a tampered record or a failure undoes everything, records, access, coverage, and pricing are unchanged, a repeat run is refused, the guard accepts the result, rollback restores `0189`, and the Dallas and Vault procedures work. The read-only comparison queries took about 2 seconds on production.

## 8. Production release procedure

Every step that touches production needs the owner's explicit approval. Release when no real job is active, because the current app cannot show drivers addresses between steps 7 and 10.

1. Fetch `origin/main`. If it moved, bring it into this branch, confirm `0190`–`0195` are free, and rerun the tests. If production was redeployed again, record the new deployment in its own commit that changes only `scripts/approved-release.json`, followed by another commit.
2. With approval, fast-forward `main` to the candidate and push. Automatic deploys must be off.
3. From a clean `main` checkout run `npm run preflight` and `node scripts/digitalocean-credentials.mjs`.
4. Run `node scripts/release-guard.mjs`. Only the six unapplied migrations should be refused.
5. Run `npm run test:unit`, `npm run typecheck`, and `npm run build`.
6. Confirm a recent backup. Run `node scripts/hosted-market-check.mjs verify` and `node scripts/hosted-market-check.mjs monitor`, and confirm no real job is active.
7. `node scripts/apply-maintenance-migrations.mjs` prints the plan. Then run `node scripts/apply-maintenance-migrations.mjs --confirm-sha <commit>`. One transaction applies all six, checks them, and compares every existing row. Writes pause for a few seconds. Any error undoes all six.
8. Run `node scripts/hosted-market-check.mjs maintenance`. Expect Georgia all on and Dallas all off and locked.
9. Run `node scripts/release-guard.mjs`. It must pass.
10. Run `node scripts/release-deploy.mjs --confirm-sha <commit> --confirm-deployment fb1aaf95-945c-4305-9aac-769bc07e36ab`.
11. With approval, run `scripts/sql/configure-phone-hmac.sql` in the Supabase SQL editor after replacing the placeholder. Expect `true, true, 0`.
12. Check `/admin/health`, `/admin/markets`, `/admin/drivers`, `/admin/requests`, `/admin/payouts`, and `/admin/sms/compose` (do not send). Check `/terms/driver` shows v2, `/request` suggests a Georgia address, and a test driver sees the feed without a repeated terms prompt.
13. Monitor for 30 minutes with the checklist in `docs/MULTI_MARKET.md`, using `maintenance` in place of `verify`. Then record the new deployment in `scripts/approved-release.json` and run `node scripts/release-guard.mjs --record`.

Dallas stays locked and the revised terms stay unpublished.

## 9. Production rollback

1. If Dallas recruitment is open, run the Dallas rollback below first.
2. Prefer fixing forward. Rolling back the app to `fb1aaf95` while keeping `0190` leaves drivers without addresses. The previous app otherwise works with `0191`–`0195`: it can submit applications and accept v2, and its driver campaigns reach Georgia only.
3. With no active jobs, roll back the app in DigitalOcean (app `89598ad1-65d8-47cf-8ace-3950e4ba3434`, Activity, Rollback on `fb1aaf95-945c-4305-9aac-769bc07e36ab`). The app must go back before the schema, because the new app calls functions that the schema rollback removes.
4. To roll back the schema, with the owner's approval run the files in `supabase/rollbacks/` from `0195` down to `0191` in one transaction (`psql -1 -v ON_ERROR_STOP=1`), adding `delete from supabase_migrations.schema_migrations where version between '0191' and '0195';`. Export `driver_terms_acceptances` and `driver_disciplinary_removals` first. Waiting filtered campaigns are cancelled. `0192` cannot be rolled back once a version newer than v2 is current.
5. `0190_rollback.sql` reopens driver access to customer phone and email. Run it only on the owner's explicit instruction, removing `0190` from the history in the same transaction.
6. Check health and `monitor`, record the deployment, and revert `main` through review before another release.

## 10. Dallas recruitment activation

Only after this release is live and the owner separately approves, having considered section 1 of `docs/legal/TEXAS_COMPLIANCE_CHECKLIST.md`.

1. Run `node scripts/hosted-market-check.mjs maintenance`.
2. Copy `scripts/sql/dallas-recruitment-open.sql` into the Supabase SQL editor, replace the placeholder with who approved and why, and run it. It unlocks Dallas, opens recruitment only, and writes audit rows.
3. Run `scripts/sql/dallas-recruitment-verify.sql`. Expect Georgia on/on/on and Dallas on/off/off with no later stage authorized.
4. On `/admin/markets`, Dallas recruitment is on and the other two switches are disabled.
5. After about 5 minutes, reload `/` twice. Expect "Serving Georgia" and "Coming soon to Dallas." `/?utm_campaign=dfw_<name>` leads to the pre-launch `/drive` page. Land campaigns on `/` so attribution is recorded.
6. Confirm `/request` refuses 75201. Rerun the verify script daily during the first week.

### Pause or roll back
- Pause: turn off Driver recruitment open on `/admin/markets`. Applications are kept.
- Roll back: run `scripts/sql/dallas-recruitment-rollback.sql`. It relocks Dallas, revokes any stages, keeps applications, and is safe to repeat. Applicants keep seeing pre-launch status.

## 11. Outstanding requirements and limits

Before publishing terms:
- Counsel review of both drafts.
- App screens, the Stripe line item, receipts, help text, `lib/fees.ts`, and parts of `docs/SPEC.md` still call the 5% fee a card processing fee. The amounts are right. This was left alone to avoid touching payment code.
- The app cannot refund the service fee.
- Admins can assign a driver without in-app acceptance, and refunds reduce driver earnings regardless of fault. The drafts' review notes list further questions.

Before later Dallas stages:
- Independent legal and insurance review. Texas delivery network rules likely require a permit, background and driving checks, and an age check for store deliveries. None exists today.
- Sales tax on junk removal, and mover and waste rules.
- SMS sending hours follow Eastern time, and "revoke" and "opt out" are not handled as opt-out words.

Owner decisions: refusing admin release of restricted accounts; allowing fraud, abuse, and safety removals for applicants; counting earlier removals as disciplinary only when records show a removal and a prior approval; the 24-hour window during a dispute.

Limits:
- Google billing, quota, and the full list of allowed APIs are unverified.
- Browser tests used stand-in Google responses. Payments were tested in the database and unit tests, without Stripe.
- If a launched new market later closes requests, its drivers see pre-launch wording.
- In-app announcements have no market picker, though waiting drivers are left out of group sends. Applicants remain in the customer SMS audience.
- A new state shows its two-letter code until added to `stateName`, and city-based Places routing needs a city list for each new market.

Separate tasks, unchanged: recover the 47 missing historical migration files and complete disaster recovery; replace the overly broad `DIGITALOCEAN_DEPLOY_TOKEN`.
