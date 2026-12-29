import { inspectCheckout } from "./dev-preflight.mjs";
import { loadDotEnv, readReleaseGuardToken } from "./digitalocean-credentials.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export { loadDotEnv };

const here = dirname(fileURLToPath(import.meta.url));
const shaPattern = /^[0-9a-f]{40}$/;
const deploymentPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const appPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const projectPattern = /^prj_[A-Za-z0-9]+$/;
const scopePattern = /^[a-z0-9-]+$/;

export function loadReleasePolicy() {
  return JSON.parse(readFileSync(join(here, "release-policy.json"), "utf8"));
}

export function databaseChangesAllowed() {
  return false;
}

export function repositoryName(remoteUrl) {
  const match = String(remoteUrl ?? "").match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/);
  return match ? `${match[1]}/${match[2]}` : null;
}

export function checkRepository(remoteUrl, policy) {
  const name = repositoryName(remoteUrl);
  if (name !== policy.repository) return [`repository is ${name ?? "unknown"}, expected ${policy.repository}`];
  return [];
}

export function checkBranch(branch, policy) {
  if (branch !== policy.productionBranch) {
    return [`branch is ${branch || "detached"}, production branch is ${policy.productionBranch}`];
  }
  return [];
}

export function checkClean(porcelain) {
  if (String(porcelain ?? "").trim()) return ["working tree has uncommitted changes"];
  return [];
}

export function readApprovedRelease(text) {
  try {
    const value = JSON.parse(text);
    const approved = {
      repository: value.repository,
      branch: value.branch,
      sha: value.sha,
      deploymentId: value.deploymentId,
    };
    if (!shaPattern.test(approved.sha ?? "")) return null;
    if (!deploymentPattern.test(approved.deploymentId ?? "")) return null;
    if (typeof approved.repository !== "string" || typeof approved.branch !== "string") return null;
    return approved;
  } catch {
    return null;
  }
}

export function loadApprovedRelease() {
  try {
    return readApprovedRelease(readFileSync(join(here, "approved-release.json"), "utf8"));
  } catch {
    return null;
  }
}

export function checkProductionRecord(record, policy) {
  if (!record) return ["production deployment could not be verified"];
  const failures = [];
  if (!shaPattern.test(record.sha ?? "")) failures.push("production deployment has no commit SHA");
  if (record.readyState !== "READY") failures.push("production deployment is not READY");
  if (record.target !== "production") failures.push("deployment is not a production target");
  if (!(record.aliases ?? []).includes(policy.productionHost)) {
    failures.push(`deployment is not serving ${policy.productionHost}`);
  }
  if (!deploymentPattern.test(record.deploymentId ?? "")) failures.push("production deployment id is missing");
  return failures;
}

export function checkApprovedAgreement(approved, record, policy) {
  if (!approved) return ["approved production release record is missing"];
  const failures = [];
  if (approved.repository !== policy.repository || approved.branch !== policy.productionBranch) {
    failures.push("approved production release record does not match this repository");
  }
  if (!record || !shaPattern.test(record.sha ?? "") || !deploymentPattern.test(record.deploymentId ?? "")) {
    return failures;
  }
  if (record.sha !== approved.sha) {
    failures.push("production deployment SHA does not match the approved release record");
  }
  if (record.deploymentId !== approved.deploymentId) {
    failures.push("production deployment id does not match the approved release record");
  }
  return failures;
}

export function evaluateRecordAdvance(input) {
  const failures = [
    ...checkProductionRecord(input.record, input.policy),
    ...checkApprovedAgreement(input.approved, input.record, input.policy),
  ];
  const previous = input.previousApproved;
  const approved = input.approved;
  if (!previous) failures.push("previous approved production record is missing");
  if (previous && approved) {
    if (previous.repository !== approved.repository) failures.push("approved production repository changed");
    const unchanged =
      previous.sha === approved.sha &&
      previous.deploymentId === approved.deploymentId &&
      previous.branch === approved.branch;
    if (unchanged) failures.push("approved production record did not advance");
    if (previous.sha !== approved.sha && input.containsPrevious !== true) {
      failures.push("new production commit does not contain the previous production commit");
    }
  }
  const paths = (input.changedPaths ?? []).map((path) => String(path).replaceAll("\\", "/")).sort();
  if (paths.length !== 1 || paths[0] !== "scripts/approved-release.json") {
    failures.push("production record update changes more than the approved release record");
  }
  return { ok: failures.length === 0, failures };
}

export function checkBaselineUnchanged(previousApproved, approved) {
  if (!previousApproved) return [];
  if (
    !approved ||
    previousApproved.sha !== approved.sha ||
    previousApproved.deploymentId !== approved.deploymentId ||
    previousApproved.repository !== approved.repository ||
    previousApproved.branch !== approved.branch
  ) {
    return ["approved production baseline changed"];
  }
  return [];
}

export function checkAncestry(containsBaseline) {
  if (containsBaseline === true) return [];
  if (containsBaseline === false) return ["release does not contain the current production commit"];
  return ["production ancestry could not be verified"];
}

export const reviewedLandingMigration = "supabase/migrations/0145_landing_load_counts.sql";
export const reviewedTransactionalMigration = "supabase/migrations/0146_transactional_sms.sql";
export const reviewedQuoteOfferMigration = "supabase/migrations/0149_open_quotes_take_offers.sql";
export const reviewedOfferPhotoMigration = "supabase/migrations/0150_offer_driver_photo.sql";
export const reviewedInboundSmsMigration = "supabase/migrations/0151_inbound_sms_save.sql";
export const reviewedReplacementEditsMigration = "supabase/migrations/0152_admin_replacement_and_edits.sql";
export const reviewedHigherPriceMigration = "supabase/migrations/0153_higher_price_replacement.sql";
export const reviewedReplacementCaptureMigration = "supabase/migrations/0154_replacement_capture_and_approval.sql";
export const reviewedReminderSchedulesMigration = "supabase/migrations/0155_reminder_schedules.sql";
export const reviewedPickupReviewMigration = "supabase/migrations/0156_pickup_review_deadlines.sql";
export const reviewedPickupContinueMigration = "supabase/migrations/0157_pickup_continues.sql";
export const reviewedConfirmationPayoutMigration = "supabase/migrations/0158_confirmation_and_payout_hold.sql";
export const reviewedMessageSmsMigration = "supabase/migrations/0159_message_sms.sql";
export const reviewedCheckoutClaimMigration = "supabase/migrations/0160_checkout_claim.sql";
export const reviewedListingTextMigration = "supabase/migrations/0161_driver_listing_text.sql";
export const reviewedPayoutWaitMigration = "supabase/migrations/0162_remove_payout_wait.sql";
export const reviewedMessageControlsMigration = "supabase/migrations/0163_admin_message_controls.sql";
export const reviewedConversationHistoryMigration = "supabase/migrations/0164_admin_conversation_history.sql";
export const reviewedBankPayoutsMigration = "supabase/migrations/0165_driver_bank_payouts.sql";
export const reviewedPayoutReturnsMigration = "supabase/migrations/0166_payout_returns.sql";
export const reviewedReturnedFundsMigration = "supabase/migrations/0167_confirm_returned_funds.sql";
export const reviewedPayoutPilotMigration = "supabase/migrations/0168_payout_pilot_restriction.sql";
export const reviewedPayoutRolloutMigration = "supabase/migrations/0169_payout_rollout.sql";
export const reviewedBookingConversionMigration = "supabase/migrations/0170_booking_conversion.sql";
export const reviewedReleaseClearsPriceMigration = "supabase/migrations/0171_release_clears_price.sql";
export const reviewedPaymentReminderClaimMigration = "supabase/migrations/0172_payment_reminder_claim.sql";
export const reviewedReliableTripMilesMigration = "supabase/migrations/0177_reliable_trip_miles.sql";
export const reviewedMessageFilePathMigration = "supabase/migrations/0178_message_file_path.sql";
export const reviewedMessageFilePathReadyMigration = "supabase/migrations/0179_message_file_path_ready.sql";
export const reviewedPostDeliveryTipsMigration = "supabase/migrations/0180_post_delivery_tips.sql";
export const reviewedTipReceiptNoticeMigration = "supabase/migrations/0181_tip_receipt_notice.sql";
export const reviewedPostDeliveryTipsReadyMigration = "supabase/migrations/0182_post_delivery_tips_ready.sql";
export const reviewedRestoreDeferredMigration = "supabase/migrations/0183_restore_deferred_reenroll.sql";
export const reviewedExpiredPaymentNoticeMigration = "supabase/migrations/0184_expired_payment_notice_claim.sql";
export const reviewedMultiMarketMigrations = [
  "supabase/migrations/0185_markets_foundation.sql",
  "supabase/migrations/0186_georgia_backfill.sql",
  "supabase/migrations/0187_job_market_and_isolation.sql",
  "supabase/migrations/0188_market_recruitment_and_admin.sql",
  "supabase/migrations/0189_market_time_zones.sql",
];
export const reviewedMaintenanceMigrations = [
  "supabase/migrations/0190_customer_contact_privacy.sql",
  "supabase/migrations/0191_phone_restrictions.sql",
  "supabase/migrations/0192_driver_terms_versions.sql",
  "supabase/migrations/0193_launch_stages.sql",
  "supabase/migrations/0194_driver_coverage.sql",
  "supabase/migrations/0195_sms_market_filters.sql",
  "supabase/migrations/0196_driver_job_privacy.sql",
  "supabase/migrations/0197_sms_optout_and_time_zones.sql",
  "supabase/migrations/0198_release_safeguards.sql",
  "supabase/migrations/0199_sms_opt_out_enforcement.sql",
];

export function compareMigrations(baseline, release, options = {}) {
  const failures = [];
  const base = new Map(baseline.map((entry) => [entry.path, entry.oid]));
  const next = new Map(release.map((entry) => [entry.path, entry.oid]));
  for (const [path, oid] of base) {
    if (!next.has(path)) failures.push(`migration removed: ${path}`);
    else if (next.get(path) !== oid) failures.push(`migration rewritten: ${path}`);
  }
  const added = [...next.keys()].filter((path) => !base.has(path)).sort();
  const unexpected = added.filter(
    (path) =>
      path !== reviewedLandingMigration &&
      path !== reviewedTransactionalMigration &&
      path !== reviewedQuoteOfferMigration &&
      path !== reviewedOfferPhotoMigration &&
      path !== reviewedInboundSmsMigration &&
      path !== reviewedReplacementEditsMigration &&
      path !== reviewedHigherPriceMigration &&
      path !== reviewedReplacementCaptureMigration &&
      path !== reviewedReminderSchedulesMigration &&
      path !== reviewedPickupReviewMigration &&
      path !== reviewedPickupContinueMigration &&
      path !== reviewedConfirmationPayoutMigration &&
      path !== reviewedMessageSmsMigration &&
      path !== reviewedCheckoutClaimMigration &&
      path !== reviewedListingTextMigration &&
      path !== reviewedPayoutWaitMigration &&
      path !== reviewedMessageControlsMigration &&
      path !== reviewedConversationHistoryMigration &&
      path !== reviewedBankPayoutsMigration &&
      path !== reviewedPayoutReturnsMigration &&
      path !== reviewedReturnedFundsMigration &&
      path !== reviewedPayoutPilotMigration &&
      path !== reviewedPayoutRolloutMigration &&
      path !== reviewedBookingConversionMigration &&
      path !== reviewedReleaseClearsPriceMigration &&
      path !== reviewedPaymentReminderClaimMigration &&
      path !== reviewedReliableTripMilesMigration &&
      path !== reviewedMessageFilePathMigration &&
      path !== reviewedMessageFilePathReadyMigration &&
      path !== reviewedPostDeliveryTipsMigration &&
      path !== reviewedTipReceiptNoticeMigration &&
      path !== reviewedPostDeliveryTipsReadyMigration &&
      path !== reviewedRestoreDeferredMigration &&
      path !== reviewedExpiredPaymentNoticeMigration &&
      !reviewedMultiMarketMigrations.includes(path) &&
      !reviewedMaintenanceMigrations.includes(path),
  );
  if (unexpected.length > 0) failures.push(`new migration files block the release: ${unexpected.join(", ")}`);
  if (added.includes(reviewedLandingMigration) && options.landingLoadApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedLandingMigration}`);
  }
  if (added.includes(reviewedTransactionalMigration) && options.transactionalSmsApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedTransactionalMigration}`);
  }
  if (added.includes(reviewedQuoteOfferMigration) && options.quoteOfferApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedQuoteOfferMigration}`);
  }
  if (added.includes(reviewedOfferPhotoMigration) && options.offerPhotoApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedOfferPhotoMigration}`);
  }
  if (added.includes(reviewedInboundSmsMigration) && options.inboundSmsApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedInboundSmsMigration}`);
  }
  if (added.includes(reviewedReplacementEditsMigration) && options.replacementEditsApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedReplacementEditsMigration}`);
  }
  if (added.includes(reviewedHigherPriceMigration) && options.higherPriceApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedHigherPriceMigration}`);
  }
  if (added.includes(reviewedReplacementCaptureMigration) && options.replacementCaptureApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedReplacementCaptureMigration}`);
  }
  if (added.includes(reviewedReminderSchedulesMigration) && options.reminderSchedulesApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedReminderSchedulesMigration}`);
  }
  if (added.includes(reviewedPickupReviewMigration) && options.pickupReviewApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedPickupReviewMigration}`);
  }
  if (added.includes(reviewedPickupContinueMigration) && options.pickupContinueApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedPickupContinueMigration}`);
  }
  if (added.includes(reviewedConfirmationPayoutMigration) && options.confirmationPayoutApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedConfirmationPayoutMigration}`);
  }
  if (added.includes(reviewedMessageSmsMigration) && options.messageSmsApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedMessageSmsMigration}`);
  }
  if (added.includes(reviewedCheckoutClaimMigration) && options.checkoutClaimApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedCheckoutClaimMigration}`);
  }
  if (added.includes(reviewedListingTextMigration) && options.listingTextApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedListingTextMigration}`);
  }
  if (added.includes(reviewedPayoutWaitMigration) && options.payoutWaitRemoved !== true) {
    failures.push(`new migration files block the release: ${reviewedPayoutWaitMigration}`);
  }
  if (added.includes(reviewedMessageControlsMigration) && options.messageControlsApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedMessageControlsMigration}`);
  }
  if (added.includes(reviewedConversationHistoryMigration) && options.conversationHistoryApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedConversationHistoryMigration}`);
  }
  if (added.includes(reviewedBankPayoutsMigration) && options.bankPayoutsOff !== true) {
    failures.push(`new migration files block the release: ${reviewedBankPayoutsMigration}`);
  }
  if (added.includes(reviewedPayoutReturnsMigration) && options.payoutReturnsApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedPayoutReturnsMigration}`);
  }
  if (added.includes(reviewedReturnedFundsMigration) && options.returnedFundsApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedReturnedFundsMigration}`);
  }
  if (added.includes(reviewedPayoutPilotMigration) && options.payoutPilotApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedPayoutPilotMigration}`);
  }
  if (added.includes(reviewedPayoutRolloutMigration) && options.payoutRolloutApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedPayoutRolloutMigration}`);
  }
  if (added.includes(reviewedBookingConversionMigration) && options.bookingConversionApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedBookingConversionMigration}`);
  }
  if (added.includes(reviewedReleaseClearsPriceMigration) && options.bookingConversionApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedReleaseClearsPriceMigration}`);
  }
  if (added.includes(reviewedPaymentReminderClaimMigration) && options.bookingConversionApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedPaymentReminderClaimMigration}`);
  }
  if (added.includes(reviewedReliableTripMilesMigration) && options.reliableTripMilesApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedReliableTripMilesMigration}`);
  }
  if (
    (added.includes(reviewedMessageFilePathMigration) || added.includes(reviewedMessageFilePathReadyMigration)) &&
    options.messageFilePathApplied !== true
  ) {
    if (added.includes(reviewedMessageFilePathMigration)) {
      failures.push(`new migration files block the release: ${reviewedMessageFilePathMigration}`);
    }
    if (added.includes(reviewedMessageFilePathReadyMigration)) {
      failures.push(`new migration files block the release: ${reviewedMessageFilePathReadyMigration}`);
    }
  }
  if (
    (added.includes(reviewedPostDeliveryTipsMigration) ||
      added.includes(reviewedTipReceiptNoticeMigration) ||
      added.includes(reviewedPostDeliveryTipsReadyMigration)) &&
    options.postDeliveryTipsApplied !== true
  ) {
    if (added.includes(reviewedPostDeliveryTipsMigration)) {
      failures.push(`new migration files block the release: ${reviewedPostDeliveryTipsMigration}`);
    }
    if (added.includes(reviewedTipReceiptNoticeMigration)) {
      failures.push(`new migration files block the release: ${reviewedTipReceiptNoticeMigration}`);
    }
    if (added.includes(reviewedPostDeliveryTipsReadyMigration)) {
      failures.push(`new migration files block the release: ${reviewedPostDeliveryTipsReadyMigration}`);
    }
  }
  if (added.includes(reviewedRestoreDeferredMigration) && options.restoreDeferredApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedRestoreDeferredMigration}`);
  }
  if (added.includes(reviewedExpiredPaymentNoticeMigration) && options.expiredPaymentNoticeApplied !== true) {
    failures.push(`new migration files block the release: ${reviewedExpiredPaymentNoticeMigration}`);
  }
  // The five multi-market migrations ship together, with Georgia open and Dallas locked.
  const markets = reviewedMultiMarketMigrations.filter((path) => added.includes(path));
  if (markets.length > 0 && (markets.length !== reviewedMultiMarketMigrations.length || options.multiMarketReady !== true)) {
    for (const path of markets) failures.push(`new migration files block the release: ${path}`);
  }
  // The ten maintenance migrations ship together, with Dallas still closed.
  const maintenance = reviewedMaintenanceMigrations.filter((path) => added.includes(path));
  if (maintenance.length > 0 && (maintenance.length !== reviewedMaintenanceMigrations.length || options.maintenanceReady !== true)) {
    for (const path of maintenance) failures.push(`new migration files block the release: ${path}`);
  }
  return failures;
}

export function landingMigrationApplied(probe) {
  return probe?.tableStatus === 200
    && probe?.tableIsArray === true
    && probe?.specStatus === 200
    && probe?.functionExposed === true
    && probe?.minuteTableExposed === true;
}

export function quoteOfferMigrationApplied(probe) {
  return probe?.openQuoteVisible === true && probe?.expiredQuoteHidden === true && probe?.fixedPriceVisible === true;
}

export function transactionalMigrationApplied(probe) {
  const anonDenied = probe?.anonStatus === 401 || probe?.anonStatus === 403;
  return probe?.tableStatus === 200
    && probe?.tableIsArray === true
    && probe?.privateStatus === 200
    && probe?.privateIsArray === true
    && probe?.settingsStatus === 200
    && probe?.enabledAt === null
    && probe?.pilotOnly === true
    && anonDenied
    && probe?.claimExposed === true;
}


export function offerPhotoMigrationApplied(probe) {
  return probe?.photoReady === true;
}

export async function readOfferPhotoApplied(env) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const key = env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!url || !key) return false;
  try {
    const response = await fetch(`${url}/rest/v1/rpc/offer_card_has_photo`, {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    const text = await response.text();
    return offerPhotoMigrationApplied({ photoReady: response.status === 200 && text.trim() === "true" });
  } catch {
    return false;
  }
}

async function readReadyFunction(env, name) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const key = env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!url || !key) return false;
  try {
    const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    const text = await response.text();
    return response.status === 200 && text.trim() === "true";
  } catch {
    return false;
  }
}

export function readInboundSmsApplied(env) {
  return readReadyFunction(env, "inbound_sms_save_ready");
}

export function readReplacementEditsApplied(env) {
  return readReadyFunction(env, "replacement_edits_ready");
}

export function readHigherPriceApplied(env) {
  return readReadyFunction(env, "higher_price_replacement_ready");
}

export function readReplacementCaptureApplied(env) {
  return readReadyFunction(env, "replacement_capture_approval_ready");
}

export function readReminderSchedulesApplied(env) {
  return readReadyFunction(env, "reminder_schedules_ready");
}

export function readPickupReviewApplied(env) {
  return readReadyFunction(env, "pickup_review_deadlines_ready");
}

export function readPickupContinueApplied(env) {
  return readReadyFunction(env, "pickup_continue_ready");
}

export function readConfirmationPayoutApplied(env) {
  return readReadyFunction(env, "confirmation_payout_ready");
}

export function readMessageSmsApplied(env) {
  return readReadyFunction(env, "message_sms_ready");
}

export function readCheckoutClaimApplied(env) {
  return readReadyFunction(env, "checkout_claim_ready");
}

export function readListingTextApplied(env) {
  return readReadyFunction(env, "listing_text_ready");
}

export function readPayoutWaitRemoved(env) {
  return readReadyFunction(env, "payout_wait_removed");
}

export function readMessageControlsApplied(env) {
  return readReadyFunction(env, "message_controls_ready");
}

export function readBookingConversionApplied(env) {
  return readReadyFunction(env, "booking_conversion_ready");
}

export function readReliableTripMilesApplied(env) {
  return readReadyFunction(env, "reliable_trip_miles_ready");
}

export function readMessageFilePathApplied(env) {
  return readReadyFunction(env, "message_file_path_ready");
}

export function readPostDeliveryTipsApplied(env) {
  return readReadyFunction(env, "post_delivery_tips_ready");
}

export async function readRestoreDeferredApplied(env) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const key = env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!url || !key) return false;
  try {
    const response = await fetch(`${url}/rest/v1/`, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Accept: "application/openapi+json",
      },
    });
    if (!response.ok) return false;
    const spec = await response.json();
    return Boolean(spec?.paths?.["/rpc/note_payout_restore_failure"]);
  } catch {
    return false;
  }
}

export async function readExpiredPaymentNoticeApplied(env) {
  const password = env.SUPABASE_DB_PASSWORD ?? "";
  if (!password) return false;
  try {
    const output = execFileSync(
      "docker",
      [
        "exec",
        "-e",
        "PGPASSWORD",
        "supabase_db_pickuply",
        "psql",
        "host=aws-1-us-west-2.pooler.supabase.com port=5432 user=postgres.uyhithfdmphilleusiom dbname=postgres sslmode=require",
        "-tAc",
        "select position('reminder_type is distinct from ''expired''' in pg_get_functiondef('public.claim_due_payment_reminder()'::regprocedure)) > 0 and exists (select 1 from supabase_migrations.schema_migrations where version = '0184')",
      ],
      {
        encoding: "utf8",
        windowsHide: true,
        env: { ...process.env, PGPASSWORD: password },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return output.trim() === "t";
  } catch {
    return false;
  }
}

// Read-only. Any failed expectation in market-verify.sql raises an error and blocks the release.
export function multiMarketProbeSql() {
  const verify = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "sql", "market-verify.sql"), "utf8");
  return `set default_transaction_read_only = on;
set statement_timeout = '60s';
${verify}
select case when count(*) = 5 then 'multi-market-ready' else 'multi-market-missing' end
from supabase_migrations.schema_migrations where version in ('0185', '0186', '0187', '0188', '0189');
`;
}

// Read-only. Any failed expectation in maintenance-verify.sql raises an error and blocks the release.
export function maintenanceProbeSql() {
  const verify = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "sql", "maintenance-verify.sql"), "utf8");
  return `set default_transaction_read_only = on;
set statement_timeout = '60s';
${verify}
select case when count(*) = 10 then 'maintenance-ready' else 'maintenance-missing' end
from supabase_migrations.schema_migrations where version in ('0190', '0191', '0192', '0193', '0194', '0195', '0196', '0197', '0198', '0199');
`;
}

export async function readMultiMarketReady(env) {
  return hostedProbe(env, multiMarketProbeSql, "multi-market-ready");
}

export async function readMaintenanceReady(env) {
  return hostedProbe(env, maintenanceProbeSql, "maintenance-ready");
}

function hostedProbe(env, probe, expected) {
  const password = env.SUPABASE_DB_PASSWORD ?? "";
  if (!password) return false;
  try {
    const output = execFileSync(
      "docker",
      [
        "exec",
        "-i",
        "-e",
        "PGPASSWORD",
        "supabase_db_pickuply",
        "psql",
        "host=aws-1-us-west-2.pooler.supabase.com port=5432 user=postgres.uyhithfdmphilleusiom dbname=postgres sslmode=require",
        "-X",
        "-qAt",
        "-v",
        "ON_ERROR_STOP=1",
      ],
      {
        input: probe(),
        encoding: "utf8",
        windowsHide: true,
        env: { ...process.env, PGPASSWORD: password },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    return output.trim().split(/\r?\n/).at(-1) === expected;
  } catch {
    return false;
  }
}

export function stageOneReleaseApplied(probe) {
  return {
    conversationHistoryApplied: probe?.historyExposed === true,
    bankPayoutsOff: probe?.settingsStatus === 200 && probe?.automatedPayoutsEnabled === false,
    payoutReturnsApplied: probe?.returnsStatus === 200 && probe?.returnsIsArray === true,
    returnedFundsApplied: probe?.returnedFundsExposed === true,
    payoutPilotApplied: probe?.pilotStatus === 200 && probe?.pilotFunctionExposed === true,
    payoutRolloutApplied: probe?.rolloutStatus === 200 && probe?.rolloutMode === "disabled" && probe?.rolloutFunctionExposed === true && probe?.automatedPayoutsEnabled === false,
  };
}

export async function readStageOneApplied(env) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const key = env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  const absent = stageOneReleaseApplied({});
  if (!url || !key) return absent;
  try {
    const headers = { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" };
    const settings = await fetch(
      `${url}/rest/v1/platform_settings?select=automated_payouts_enabled&id=eq.1`,
      { headers },
    );
    const settingsText = await settings.text();
    let automatedPayoutsEnabled = undefined;
    try {
      const rows = JSON.parse(settingsText);
      if (Array.isArray(rows) && rows.length === 1) {
        automatedPayoutsEnabled = rows[0].automated_payouts_enabled === true;
      }
    } catch {
      automatedPayoutsEnabled = undefined;
    }
    const returns = await fetch(
      `${url}/rest/v1/driver_bank_payouts?select=failure_balance_transaction,previous_status&limit=1`,
      { headers },
    );
    const returnsText = await returns.text();
    let returnsIsArray = false;
    try {
      returnsIsArray = Array.isArray(JSON.parse(returnsText));
    } catch {
      returnsIsArray = false;
    }
    const spec = await fetch(`${url}/rest/v1/`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/openapi+json" },
    });
    const specText = await spec.text();
    return stageOneReleaseApplied({
      historyExposed: spec.status === 200 && specText.includes('"/rpc/admin_conversation_history"'),
      settingsStatus: settings.status,
      automatedPayoutsEnabled,
      returnsStatus: returns.status,
      returnsIsArray,
      returnedFundsExposed: spec.status === 200 && specText.includes('"/rpc/confirm_returned_funds"'),
      pilotStatus: (await fetch(`${url}/rest/v1/platform_settings?select=payout_pilot_driver_id&id=eq.1`, { headers })).status,
      pilotFunctionExposed: spec.status === 200 && specText.includes('"/rpc/set_payout_pilot"'),
      rolloutStatus: (await fetch(`${url}/rest/v1/platform_settings?select=payout_operating_mode&id=eq.1`, { headers })).status,
      rolloutMode: await (async () => {
        const response = await fetch(`${url}/rest/v1/platform_settings?select=payout_operating_mode&id=eq.1`, { headers });
        try {
          const rows = JSON.parse(await response.text());
          return Array.isArray(rows) && rows.length === 1 ? rows[0].payout_operating_mode : null;
        } catch {
          return null;
        }
      })(),
      rolloutFunctionExposed: spec.status === 200 && specText.includes('"/rpc/set_payout_operating_mode"'),
    });
  } catch {
    return absent;
  }
}

export async function readQuoteOfferApplied(env) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const key = env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!url || !key) return false;
  try {
    const headers = {
      apikey: key,
      Authorization: `Bearer ${key}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    };
    async function visible(body) {
      const response = await fetch(`${url}/rest/v1/rpc/quote_visible_to_drivers`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      const text = await response.text();
      if (response.status !== 200) return null;
      if (text.trim() === "true") return true;
      if (text.trim() === "false") return false;
      return null;
    }
    const openQuote = await visible({ method: "quote", driver_pay: null, quote_expires: null });
    const expiredQuote = await visible({
      method: "quote",
      driver_pay: null,
      quote_expires: "2000-01-01T00:00:00.000Z",
    });
    const fixedPrice = await visible({ method: "fixed", driver_pay: null, quote_expires: null });
    return quoteOfferMigrationApplied({
      openQuoteVisible: openQuote === true,
      expiredQuoteHidden: expiredQuote === false,
      fixedPriceVisible: fixedPrice === true,
    });
  } catch {
    return false;
  }
}

export async function readLandingLoadApplied(env) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const key = env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!url || !key) return false;
  try {
    const headers = { apikey: key, Authorization: `Bearer ${key}` };
    const table = await fetch(`${url}/rest/v1/landing_load_counts?select=counted_on&limit=1`, {
      headers: { ...headers, Accept: "application/json" },
    });
    const tableText = await table.text();
    let tableIsArray = false;
    try {
      tableIsArray = Array.isArray(JSON.parse(tableText));
    } catch {
      tableIsArray = false;
    }
    const spec = await fetch(`${url}/rest/v1/`, {
      headers: { ...headers, Accept: "application/openapi+json" },
    });
    const specText = await spec.text();
    return landingMigrationApplied({
      tableStatus: table.status,
      tableIsArray,
      specStatus: spec.status,
      functionExposed: specText.includes('"/rpc/record_landing_load"'),
      minuteTableExposed: specText.includes("landing_load_minutes"),
    });
  } catch {
    return false;
  }
}

export async function readTransactionalSmsApplied(env) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const key = env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  const anon = env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
  if (!url || !key || !anon) return false;
  try {
    const headers = { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" };
    const table = await fetch(`${url}/rest/v1/transactional_sms?select=id&limit=1`, { headers });
    const tableText = await table.text();
    let tableIsArray = false;
    try {
      tableIsArray = Array.isArray(JSON.parse(tableText));
    } catch {
      tableIsArray = false;
    }
    const privateTable = await fetch(`${url}/rest/v1/booking_text_private?select=id&limit=1`, { headers });
    const privateText = await privateTable.text();
    let privateIsArray = false;
    try {
      privateIsArray = Array.isArray(JSON.parse(privateText));
    } catch {
      privateIsArray = false;
    }
    const settings = await fetch(
      `${url}/rest/v1/platform_settings?select=transactional_sms_enabled_at,transactional_pilot_only&id=eq.1`,
      { headers },
    );
    const settingsText = await settings.text();
    let enabledAt = undefined;
    let pilotOnly = false;
    try {
      const rows = JSON.parse(settingsText);
      if (Array.isArray(rows) && rows.length === 1) {
        enabledAt = rows[0].transactional_sms_enabled_at ?? null;
        pilotOnly = rows[0].transactional_pilot_only === true;
      }
    } catch {
      enabledAt = undefined;
    }
    const anonRead = await fetch(`${url}/rest/v1/transactional_sms?select=id&limit=1`, {
      headers: { apikey: anon, Authorization: `Bearer ${anon}`, Accept: "application/json" },
    });
    await anonRead.text();
    const spec = await fetch(`${url}/rest/v1/`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/openapi+json" },
    });
    const specText = await spec.text();
    return transactionalMigrationApplied({
      tableStatus: table.status,
      tableIsArray,
      privateStatus: privateTable.status,
      privateIsArray,
      settingsStatus: settings.status,
      enabledAt,
      pilotOnly,
      anonStatus: anonRead.status,
      claimExposed: specText.includes('"/rpc/claim_transactional_sms"'),
    });
  } catch {
    return false;
  }
}

export function missingRoutes(files, policy) {
  const present = new Set(files);
  return policy.requiredRoutes
    .filter((route) => !present.has(route.file))
    .map((route) => `missing route ${route.route} (${route.file})`);
}

export function combineRelease(releaseResult, safeguards) {
  const releaseFailures = releaseResult?.failures ?? [];
  if (!safeguards || safeguards.ok !== true) {
    return {
      ok: false,
      failures: [...releaseFailures, ...(safeguards?.failures ?? ["development safeguards were not evaluated"])],
    };
  }
  return releaseResult ?? { ok: false, failures: ["release check was not evaluated"] };
}

export function evaluateRelease(input) {
  const policy = input.policy;
  const migrationFailures =
    input.baselineMigrations == null
      ? ["production migration history could not be read"]
      : compareMigrations(input.baselineMigrations, input.releaseMigrations ?? [], {
          landingLoadApplied: input.landingLoadApplied === true,
          transactionalSmsApplied: input.transactionalSmsApplied === true,
          quoteOfferApplied: input.quoteOfferApplied === true,
          offerPhotoApplied: input.offerPhotoApplied === true,
          inboundSmsApplied: input.inboundSmsApplied === true,
          replacementEditsApplied: input.replacementEditsApplied === true,
          higherPriceApplied: input.higherPriceApplied === true,
          replacementCaptureApplied: input.replacementCaptureApplied === true,
          reminderSchedulesApplied: input.reminderSchedulesApplied === true,
          pickupReviewApplied: input.pickupReviewApplied === true,
          pickupContinueApplied: input.pickupContinueApplied === true,
          confirmationPayoutApplied: input.confirmationPayoutApplied === true,
          messageSmsApplied: input.messageSmsApplied === true,
          checkoutClaimApplied: input.checkoutClaimApplied === true,
          listingTextApplied: input.listingTextApplied === true,
          payoutWaitRemoved: input.payoutWaitRemoved === true,
          messageControlsApplied: input.messageControlsApplied === true,
          conversationHistoryApplied: input.conversationHistoryApplied === true,
          bankPayoutsOff: input.bankPayoutsOff === true,
          payoutReturnsApplied: input.payoutReturnsApplied === true,
          returnedFundsApplied: input.returnedFundsApplied === true,
          payoutPilotApplied: input.payoutPilotApplied === true,
          payoutRolloutApplied: input.payoutRolloutApplied === true,
          bookingConversionApplied: input.bookingConversionApplied === true,
          reliableTripMilesApplied: input.reliableTripMilesApplied === true,
          messageFilePathApplied: input.messageFilePathApplied === true,
          postDeliveryTipsApplied: input.postDeliveryTipsApplied === true,
          restoreDeferredApplied: input.restoreDeferredApplied === true,
          expiredPaymentNoticeApplied: input.expiredPaymentNoticeApplied === true,
          multiMarketReady: input.multiMarketReady === true,
          maintenanceReady: input.maintenanceReady === true,
        });
  const failures = [
    ...checkRepository(input.remoteUrl, policy),
    ...checkBranch(input.branch, policy),
    ...checkClean(input.status),
    ...checkProductionRecord(input.record, policy),
    ...checkApprovedAgreement(input.approved, input.record, policy),
    ...checkBaselineUnchanged(input.previousApproved, input.approved),
    ...(input.githubFailures ?? ["GitHub branch could not be verified"]),
    ...checkAncestry(input.ancestor),
    ...migrationFailures,
    ...missingRoutes(input.files ?? [], policy),
  ];
  if (input.migrationsApproved === true || databaseChangesAllowed()) {
    failures.push("RELEASE_MIGRATIONS does not authorize production database changes");
  }
  return { ok: failures.length === 0, failures };
}

export function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function commitContains(cwd, ancestor, descendant) {
  if (!shaPattern.test(ancestor ?? "") || !shaPattern.test(descendant ?? "")) return null;
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], {
      cwd,
      stdio: "ignore",
    });
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    return null;
  }
}

export function verifyGithubBranch(cwd, branch, approvedSha, headSha) {
  if (!/^[A-Za-z0-9._/-]+$/.test(branch ?? "") || branch.includes("..")) {
    return ["GitHub branch could not be verified"];
  }
  if (!shaPattern.test(approvedSha ?? "") || !shaPattern.test(headSha ?? "")) {
    return ["GitHub branch could not be verified"];
  }
  let remoteTip = "";
  try {
    const output = git(cwd, ["ls-remote", "origin", `refs/heads/${branch}`]).trim();
    remoteTip = output.split(/\s+/)[0] ?? "";
  } catch {
    return ["GitHub branch could not be verified"];
  }
  if (!shaPattern.test(remoteTip)) return ["GitHub branch could not be verified"];
  if (commitContains(cwd, approvedSha, remoteTip) !== true) {
    return ["approved release is not on the GitHub branch"];
  }
  if (commitContains(cwd, remoteTip, headSha) !== true) {
    return ["GitHub branch has diverged from this release"];
  }
  return [];
}

function parseTree(text) {
  return text
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf("\t");
      const oid = line.slice(0, tab).split(" ")[2];
      return { oid, path: line.slice(tab + 1).replaceAll("\\", "/") };
    });
}

export function readCommit(cwd, sha) {
  try {
    const resolved = git(cwd, ["rev-parse", "--verify", `${sha}^{commit}`]).trim();
    const files = git(cwd, ["ls-tree", "-r", "--name-only", resolved])
      .split(/\r?\n/)
      .filter(Boolean)
      .map((path) => path.replaceAll("\\", "/"));
    const migrations = parseTree(git(cwd, ["ls-tree", "-r", resolved, "supabase/migrations"]));
    return { sha: resolved, files, migrations };
  } catch {
    return null;
  }
}

export function approvedReleaseAt(cwd, sha) {
  if (!/^[A-Za-z0-9^~._/-]+$/.test(sha ?? "") || sha.includes("..")) return null;
  try {
    return readApprovedRelease(git(cwd, ["show", `${sha}:scripts/approved-release.json`]));
  } catch {
    return null;
  }
}

function decodeApi(buffer) {
  const text = (buffer.includes(0) ? buffer.toString("utf16le") : buffer.toString("utf8")).replace(/^\uFEFF/, "");
  const start = text.search(/[\[{]/);
  if (start < 0) throw new Error("production deployment response was not JSON");
  return text.slice(start);
}

export function vercelBin() {
  const entry = join(here, "..", "node_modules", "vercel", "dist", "vc.js");
  if (!existsSync(entry)) throw new Error("pinned Vercel CLI 66.2.0 is not installed");
  return entry;
}

function digitalOceanToken() {
  return readReleaseGuardToken(process.cwd());
}

function digitalOceanApi(appId, path) {
  if (!appPattern.test(appId ?? "")) throw new Error("unsafe app");
  if (path !== `/v2/apps/${appId}` && path !== `/v2/apps/${appId}/deployments?page=1&per_page=20`) {
    throw new Error("unsafe path");
  }
  const token = digitalOceanToken();
  if (!token) throw new Error("missing token");
  const script =
    'const token=process.env.PICKUPLY_DO_TOKEN; const url=process.env.PICKUPLY_DO_URL; const res=await fetch(url,{headers:{Authorization:"Bearer "+token}}); if(!res.ok) process.exit(2); process.stdout.write(await res.text());';
  const buffer = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "buffer",
    windowsHide: true,
    env: {
      ...process.env,
      PICKUPLY_DO_TOKEN: token,
      PICKUPLY_DO_URL: `https://api.digitalocean.com${path}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(decodeApi(buffer));
}

function deploymentPhase(phase) {
  if (phase === "ACTIVE" || phase === "SUPERSEDED") return "READY";
  if (phase === "ERROR") return "ERROR";
  if (phase === "CANCELED") return "CANCELED";
  return phase || "";
}

function deploymentSha(deployment) {
  const services = Array.isArray(deployment?.services) ? deployment.services : [];
  const sha = services.map((service) => service?.source_commit_hash).find((value) => shaPattern.test(value ?? ""));
  return sha ?? "";
}

export function productionRecordFromDigitalOcean(app, policy) {
  if (policy.productionProvider !== "digitalocean") return null;
  if (app?.id !== policy.digitaloceanAppId) return null;
  const active = app?.active_deployment;
  if (!active || active.phase !== "ACTIVE") return null;
  const deploymentId = deploymentPattern.test(active.id ?? "") ? active.id : "";
  const sha = deploymentSha(active);
  const aliases = (Array.isArray(app.domains) ? app.domains : [])
    .filter((domain) => domain?.phase === "ACTIVE")
    .map((domain) => domain?.spec?.domain ?? domain?.domain ?? "")
    .filter(Boolean);
  if (!deploymentId || !shaPattern.test(sha) || !aliases.includes(policy.productionHost)) return null;
  return {
    deploymentId,
    sha,
    readyState: "READY",
    target: "production",
    aliases,
  };
}

export function productionDeploymentsFromApi(list) {
  const deployments = Array.isArray(list?.deployments) ? list.deployments : null;
  if (!deployments) return null;
  const rows = [];
  for (const item of deployments) {
    if (!deploymentPattern.test(item?.id ?? "")) return null;
    rows.push({
      deploymentId: item.id,
      sha: deploymentSha(item),
      readyState: deploymentPhase(item.phase),
      target: "production",
    });
  }
  return rows;
}

export function loadProductionDeployments(policy = loadReleasePolicy()) {
  if (policy.productionProvider !== "digitalocean" || !appPattern.test(policy.digitaloceanAppId ?? "")) return null;
  try {
    const list = digitalOceanApi(policy.digitaloceanAppId, `/v2/apps/${policy.digitaloceanAppId}/deployments?page=1&per_page=20`);
    return productionDeploymentsFromApi(list);
  } catch {
    return null;
  }
}

export function loadProductionRecord(policy = loadReleasePolicy()) {
  if (policy.productionProvider !== "digitalocean" || !appPattern.test(policy.digitaloceanAppId ?? "")) return null;
  try {
    const body = digitalOceanApi(policy.digitaloceanAppId, `/v2/apps/${policy.digitaloceanAppId}`);
    return productionRecordFromDigitalOcean(body.app ?? body, policy);
  } catch {
    return null;
  }
}

export function releaseSnapshot(cwd, sha, status = "") {
  const commit = readCommit(cwd, sha);
  if (!commit) return null;
  let remoteUrl = "";
  let branch = "";
  try {
    remoteUrl = git(cwd, ["remote", "get-url", "origin"]).trim();
    branch = git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  } catch {
    return null;
  }
  return { remoteUrl, branch, status, ...commit };
}

function runCaptured(command, args, cwd) {
  execFileSync(command, args, { cwd, stdio: "inherit", windowsHide: true });
}

export function runFullChecks(cwd, policy = loadReleasePolicy()) {
  const tests = policy.regressionTests ?? [];
  if (tests.some((file) => !/^[A-Za-z0-9._/-]+\.test\.tsx?$/.test(file))) {
    throw new Error("release refused: regression test path is not safe");
  }
  runCaptured(process.execPath, ["--import", "tsx", "--test", ...tests], cwd);
  runCaptured(process.execPath, [join(cwd, "node_modules/typescript/bin/tsc"), "--noEmit", "--pretty", "false"], cwd);
  runCaptured(process.execPath, [join(cwd, "node_modules/next/dist/bin/next"), "build"], cwd);
}

function recordAdvanceMain() {
  if (process.argv.includes("--full")) {
    console.error("release refused: the record check does not deploy");
    process.exit(1);
  }
  const cwd = process.cwd();
  const policy = loadReleasePolicy();
  const status = git(cwd, ["status", "--porcelain"]);
  const clean = checkClean(status);
  if (clean.length > 0) {
    for (const failure of clean) console.error(`release refused: ${failure}`);
    process.exit(1);
  }
  const head = git(cwd, ["rev-parse", "HEAD"]).trim();
  let parent = null;
  try {
    parent = git(cwd, ["rev-parse", `${head}^`]).trim();
  } catch {
    parent = null;
  }
  const approved = approvedReleaseAt(cwd, head);
  const previousApproved = parent ? approvedReleaseAt(cwd, parent) : null;
  const changedPaths = parent
    ? git(cwd, ["diff", "--name-only", parent, head])
        .split(/\r?\n/)
        .filter(Boolean)
    : [];
  const result = evaluateRecordAdvance({
    policy,
    previousApproved,
    approved,
    record: loadProductionRecord(policy),
    containsPrevious:
      previousApproved?.sha && approved?.sha ? commitContains(cwd, previousApproved.sha, approved.sha) : false,
    changedPaths,
  });
  if (!result.ok) {
    for (const failure of result.failures) console.error(`release refused: ${failure}`);
    process.exit(1);
  }
  console.log(`production record ok ${approved.sha} (${approved.deploymentId})`);
}

function productionJsonMain() {
  if (process.argv.includes("--full") || process.argv.includes("--record") || process.argv.includes("--production-list")) {
    console.error("release refused: production lookup does not deploy");
    process.exit(1);
  }
  const record = loadProductionRecord(loadReleasePolicy());
  if (!record) {
    console.log("null");
    process.exit(2);
  }
  console.log(JSON.stringify(record));
}

function productionListMain() {
  if (process.argv.includes("--full") || process.argv.includes("--record") || process.argv.includes("--production-json")) {
    console.error("release refused: production lookup does not deploy");
    process.exit(1);
  }
  const rows = loadProductionDeployments(loadReleasePolicy());
  if (!rows) {
    console.log("null");
    process.exit(2);
  }
  console.log(JSON.stringify(rows));
}

async function main() {
  if (process.argv.includes("--record")) {
    recordAdvanceMain();
    return;
  }
  if (process.argv.includes("--production-json")) {
    productionJsonMain();
    return;
  }
  if (process.argv.includes("--production-list")) {
    productionListMain();
    return;
  }
  const cwd = process.cwd();
  const policy = loadReleasePolicy();
  const full = process.argv.includes("--full");
  const record = loadProductionRecord(policy);
  const head = git(cwd, ["rev-parse", "HEAD"]).trim();
  const status = git(cwd, ["status", "--porcelain"]);
  const snapshot = releaseSnapshot(cwd, head, status);
  const approved = approvedReleaseAt(cwd, head);
  let parent = null;
  try {
    parent = git(cwd, ["rev-parse", `${head}^`]).trim();
  } catch {
    parent = null;
  }
  const previousApproved = parent ? approvedReleaseAt(cwd, parent) : null;
  const baselineSha = approved?.sha && record?.sha === approved.sha ? approved.sha : record?.sha;
  const baseline = baselineSha ? readCommit(cwd, baselineSha) : null;
  const env = loadDotEnv(cwd);
  const landingLoadApplied = await readLandingLoadApplied(env);
  const transactionalSmsApplied = await readTransactionalSmsApplied(env);
  const quoteOfferApplied = await readQuoteOfferApplied(env);
  const offerPhotoApplied = await readOfferPhotoApplied(env);
  const inboundSmsApplied = await readInboundSmsApplied(env);
  const replacementEditsApplied = await readReplacementEditsApplied(env);
  const higherPriceApplied = await readHigherPriceApplied(env);
  const replacementCaptureApplied = await readReplacementCaptureApplied(env);
  const reminderSchedulesApplied = await readReminderSchedulesApplied(env);
  const pickupReviewApplied = await readPickupReviewApplied(env);
  const pickupContinueApplied = await readPickupContinueApplied(env);
  const confirmationPayoutApplied = await readConfirmationPayoutApplied(env);
  const messageSmsApplied = await readMessageSmsApplied(env);
  const checkoutClaimApplied = await readCheckoutClaimApplied(env);
  const listingTextApplied = await readListingTextApplied(env);
  const payoutWaitRemoved = await readPayoutWaitRemoved(env);
  const messageControlsApplied = await readMessageControlsApplied(env);
  const stageOne = await readStageOneApplied(env);
  const bookingConversionApplied = await readBookingConversionApplied(env);
  const reliableTripMilesApplied = await readReliableTripMilesApplied(env);
  const messageFilePathApplied = await readMessageFilePathApplied(env);
  const postDeliveryTipsApplied = await readPostDeliveryTipsApplied(env);
  const restoreDeferredApplied = await readRestoreDeferredApplied(env);
  const expiredPaymentNoticeApplied = await readExpiredPaymentNoticeApplied(env);
  const multiMarketReady = await readMultiMarketReady(env);
  const maintenanceReady = await readMaintenanceReady(env);
  const result = combineRelease(evaluateRelease({
    policy,
    remoteUrl: snapshot?.remoteUrl,
    branch: snapshot?.branch,
    status,
    files: snapshot?.files ?? [],
    baselineMigrations: baseline?.migrations ?? null,
    releaseMigrations: snapshot?.migrations ?? [],
    migrationsApproved: process.env.RELEASE_MIGRATIONS === "approved",
    landingLoadApplied,
    transactionalSmsApplied,
    quoteOfferApplied,
    offerPhotoApplied,
    inboundSmsApplied,
    replacementEditsApplied,
    higherPriceApplied,
    replacementCaptureApplied,
    reminderSchedulesApplied,
    pickupReviewApplied,
    pickupContinueApplied,
    confirmationPayoutApplied,
    messageSmsApplied,
    checkoutClaimApplied,
    listingTextApplied,
    payoutWaitRemoved,
    messageControlsApplied,
    conversationHistoryApplied: stageOne.conversationHistoryApplied,
    bankPayoutsOff: stageOne.bankPayoutsOff,
    payoutReturnsApplied: stageOne.payoutReturnsApplied,
    returnedFundsApplied: stageOne.returnedFundsApplied,
    payoutPilotApplied: stageOne.payoutPilotApplied,
    payoutRolloutApplied: stageOne.payoutRolloutApplied,
    bookingConversionApplied,
    reliableTripMilesApplied,
    messageFilePathApplied,
    postDeliveryTipsApplied,
    restoreDeferredApplied,
    expiredPaymentNoticeApplied,
    multiMarketReady,
    maintenanceReady,
    record,
    approved,
    previousApproved,
    githubFailures: verifyGithubBranch(cwd, policy.productionBranch, approved?.sha, head),
    ancestor: approved?.sha ? commitContains(cwd, approved.sha, head) : null,
  }), inspectCheckout(cwd, policy));
  if (!result.ok) {
    for (const failure of result.failures) console.error(`release refused: ${failure}`);
    process.exit(1);
  }
  console.log(`release source ok ${head} contains approved production ${approved.sha} (${approved.deploymentId})`);
  if (!full) return;
  try {
    runFullChecks(cwd, policy);
  } catch {
    console.error("release refused: tests, typecheck, or production build failed");
    process.exit(1);
  }
  console.log("release checks passed");
}

const entry = process.argv[1]?.replaceAll("\\", "/");
if (entry?.endsWith("/scripts/release-guard.mjs")) {
  main().catch(() => {
    console.error("release refused: release preparation failed");
    process.exit(1);
  });
}
