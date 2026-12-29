# Multi-market plan and checklist

Updated 2026-12-28. Branch `feat/multi-market`, based on `main` at `2c75f21`. Production runs `4f8fd27` on hosted schema `0184`.

Everything here is local. No hosted migration, production change, Dallas activation, notification, live payment, merge, or deploy has happened. The seven amendments from the owner's approval are mandatory release acceptance criteria.

## Milestones

Work moves forward on completed code and passing tests. The earlier 9–11 week estimate is not a schedule.

| Id | Milestone | Depends on | Needed for | Status |
| --- | --- | --- | --- | --- |
| M0 | Atlanta regression tests | None | Recruitment | Done. Written and passed before any behavior change |
| M1 | Additive schema, seeded flags, clearance gate (A1, A4) | M0 | Recruitment | Done locally |
| M2 | Reconciliation and Georgia backfill (A2) | M1, reconciliation | Recruitment | Done locally. Hosted counts still needed |
| M3 | ZIP lookup, Places, mandatory `market_id` (A3) | M1, M2 | Recruitment | Done locally. Live Google Places not exercised |
| M4 | Isolation and per-market credentials (A2, A5) | M2, access check | Recruitment | Done locally |
| M5 | Market time zones and DST (A7) | M2 | Recruitment | Done for bookings, notices, and quiet hours |
| M6 | Shared website and market detection | M3 | Customer requests | Partly done. ZIP detection and closed-market messages exist. Landing copy is unchanged |
| M7 | Admin Markets section (A4, A5) | M1 | Recruitment | Done locally |
| M8 | Campaign market separate from delivery market | M1 | Paid advertising | Columns only |
| M9 | Dallas seed and recruitment path | M3, M4, M5, M7 | Recruitment | Done locally. Flags off |
| M10 | Dallas customer requests | M6, M9, M11 readiness, driver coverage | Customer requests | Code path tested locally. Not opened |
| M11 | Paid Dallas bookings | M5, M9, recorded clearance | Paid bookings | Gate built and tested. Clearance and a Stripe test-mode run outstanding |
| M12 | DigitalOcean release, rollback, monitoring (A6) | Each release | Every release | Procedure written. Not run |
| M13 | Wider boundary, more markets, extra reports | Stable paid Dallas | Later | Adding ZIPs by configuration works |

## Database design

All new tables have row level security. No API role, including `service_role`, can write them directly. Writes go through audited functions.

| Object | Purpose |
| --- | --- |
| `markets` | Time zone, three independent flags, Places box, legacy transition state |
| `market_zips` | One market per ZIP, with centroid. 952 Georgia and 90 Dallas ZIPs |
| `market_settings` | Reserved. Every market uses `platform_settings` |
| `driver_markets` | Membership of one driver account in one market |
| `market_compliance_clearances` | Legal and insurance status, document references, reviewer, approval, expiry, revocation, notes. Newest row counts |
| `market_document_requirements` | Credentials a market requires |
| `driver_market_credentials` | Per-market review of a credential, pointing at the existing upload |
| `driver_market_history` | Approval and credential history |
| `jobs.market_id`, `jobs.market_review_needed` | Market from the pickup ZIP. Null only for unresolved history |
| `drivers.home_market_id`, `drivers.location_review_needed` | Home market and review flag |
| `campaign_market_id` on `lead_visits` and `job_attribution` | Reserved for M8 |
| `ga_zip_centroids`, `zones` | Unchanged, for the current production app |

### Migrations

| File | Contents |
| --- | --- |
| `0185_markets_foundation.sql` | Tables, seed, clearance gate, audited Georgia transition |
| `0186_georgia_backfill.sql` | Fills only the new columns and adds Georgia memberships |
| `0187_job_market_and_isolation.sql` | Job market trigger, membership sync, access check, isolation |
| `0188_market_recruitment_and_admin.sql` | Recruitment by market and admin functions |
| `0189_market_time_zones.sql` | Scheduling, date groups, and labels by market |

Apply each file in one transaction, in order, in one sitting. `0187`–`0189` edit installed functions and stop if the expected text is missing. `0185` was free on every branch when checked. Check again before release.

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
The branch includes the reusable credential workflow and does not change release tooling. See the release procedure below.

### A7. Daylight saving time
The 2026 tests remain. Tests cover 2026-03-08, 2026-11-01, 2027-03-14, and 2027-11-07 in both zones: quiet hours, scheduling, Today/Tomorrow, booking dates, timestamps, payment deadlines, skipped and repeated times, UTC conversion, and fixed-length deadlines. Skipped times are refused and repeated times use the later occurrence. Tests: `lib/time/zone.test.ts`, `0189_market_time_zones`.

Still on Eastern time: admin SMS campaigns, admin reports and reminder panels, earnings and payout dates, account restriction dates, and the account-level `document_is_current` check.

## Admin interface

- `/admin/markets`: totals per market, drivers waiting, three activation switches, clearance status, recording, revocation, history, ending the Georgia transition, extra credentials, adding ZIPs, and locations to review.
- `/admin/drivers/[id]`: membership and credential review per market, with history.
- `/driver/profile`: memberships and requests to join another market. Hidden while only Georgia applies.

## Dallas boundary

`scripts/validate-dallas-zips.mjs` uses Census 2020 ZCTA county overlap and internal points with GeoNames place names. A ZIP qualifies when most of its land is in Dallas County, or when it is a named close-in city in a neighboring county within 30 miles of downtown. Evidence for all 90 ZIPs and the exclusions is in `docs/dallas-zip-validation.json`. Fort Worth, Arlington, Plano, and Frisco can be added later from `/admin/markets`.

## Test results (2026-12-28)

- [x] Atlanta regression: 17 passed before and after the migrations.
- [x] New SQL tests: 249 passed (`0185` 67, `0186` 35, `0187` 79, `0189` 68).
- [x] Existing SQL suite: identical results before and after. 21 files already failed on `0184`.
- [x] Rehearsal on a populated `0184` copy: records unchanged, no driver's access changed, late records caught, and the abort guard stopped isolation.
- [x] Unit tests: 742 passed, 1 skipped, including 66 new.
- [x] Typecheck and production build passed. Lint found only issues that predate this branch.
- [x] Browser tests: 2 passed in `e2e-local/markets.spec.ts`.
- [x] Backward compatibility: every existing function signature, grant, column, and policy is unchanged. The production app code created a Georgia request, showed the feed, prepared checkout, loaded admin pages, and accepted a driver application on the migrated database.
- [ ] Hosted reconciliation counts reviewed.
- [ ] Live Google Places search in Dallas.
- [ ] Stripe test-mode checkout for a Dallas booking.
- [ ] Independent Texas legal, regulatory, and insurance review.

Five older SQL tests and three test scripts had ZIPs added to their fixtures because new jobs now require one.

## Release procedure (M12)

Each step that touches production needs the owner's explicit approval.

1. Bring in the latest approved `main`. Confirm the DigitalOcean tooling and that `0185`–`0189` are still free. Renumber and rerun the tests if not.
2. Run `npm run preflight`.
3. Run `node scripts/digitalocean-credentials.mjs`. Keep the read-only and deploy tokens separate. Stop if it fails.
4. Run `node scripts/release-guard.mjs` from the approved checkout.
5. Run `scripts/sql/market-reconciliation.sql` read-only on the hosted database and review the counts with the owner.
6. Register `0185`–`0189` in `scripts/release-guard.mjs` as reviewed migrations, the way `0184` was registered. The guard refuses unregistered migrations.
7. Run the release tests, typecheck, and production build.
8. With approval, apply `0185`–`0189` in order. The app reads the new columns, so migrations go first.
9. Run `scripts/sql/market-verify.sql`. Stop if it fails.
10. Deploy with `node scripts/release-deploy.mjs --confirm-sha <commit> --confirm-deployment <id>`. Keep automatic deploys off. Do not use Vercel scripts as release authority.
11. Monitor for 30 minutes, including Georgia requests, the driver feed, and checkout. Then update `scripts/approved-release.json`.
12. Open Dallas recruitment only with separate owner approval.

### Rollback
Leave the schema in place and roll the app back with the approved DigitalOcean rollback. Before rolling back after Dallas recruitment has opened, turn off all Dallas flags. The older app cannot serve Dallas applicants, and the database keeps them out of Georgia jobs. Do not drop the market tables once Dallas records exist.

## Before paid Dallas bookings
Independent review should cover Texas entity registration, sales tax, TxDMV household-goods and motor-carrier rules, any delivery-network rules, city permits, and commercial auto and cargo insurance. Also confirm enough approved drivers, run a Stripe test-mode Dallas booking, and decide whether admin SMS campaigns need market targeting and Central time.
