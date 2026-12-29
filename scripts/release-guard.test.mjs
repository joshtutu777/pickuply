import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  approvedReleaseAt,
  commitContains,
  databaseChangesAllowed,
  checkApprovedAgreement,
  combineRelease,
  evaluateRecordAdvance,
  evaluateRelease,
  landingMigrationApplied,
  loadApprovedRelease,
  loadDotEnv,
  readLandingLoadApplied,
  readQuoteOfferApplied,
  readOfferPhotoApplied,
  readInboundSmsApplied,
  readReplacementEditsApplied,
  readHigherPriceApplied,
  readReplacementCaptureApplied,
  readReminderSchedulesApplied,
  readPickupReviewApplied,
  readPickupContinueApplied,
  readConfirmationPayoutApplied,
  readMessageSmsApplied,
  readCheckoutClaimApplied,
  readListingTextApplied,
  readPayoutWaitRemoved,
  readBookingConversionApplied,
  readReliableTripMilesApplied,
  readMessageFilePathApplied,
  readPostDeliveryTipsApplied,
  readRestoreDeferredApplied,
  readExpiredPaymentNoticeApplied,
  readMessageControlsApplied,
  readStageOneApplied,
  stageOneReleaseApplied,
  readTransactionalSmsApplied,
  loadProductionRecord,
  productionDeploymentsFromApi,
  loadReleasePolicy,
  readCommit,
  repositoryName,
  quoteOfferMigrationApplied,
  reviewedLandingMigration,
  reviewedQuoteOfferMigration,
  reviewedOfferPhotoMigration,
  reviewedInboundSmsMigration,
  reviewedReplacementEditsMigration,
  reviewedHigherPriceMigration,
  reviewedReplacementCaptureMigration,
  reviewedReminderSchedulesMigration,
  reviewedPickupReviewMigration,
  reviewedPickupContinueMigration,
  reviewedConfirmationPayoutMigration,
  reviewedMessageSmsMigration,
  reviewedCheckoutClaimMigration,
  reviewedListingTextMigration,
  reviewedPayoutWaitMigration,
  reviewedMessageControlsMigration,
  reviewedConversationHistoryMigration,
  reviewedBankPayoutsMigration,
  reviewedPayoutReturnsMigration,
  reviewedReturnedFundsMigration,
  reviewedPayoutPilotMigration,
  reviewedPayoutRolloutMigration,
  reviewedBookingConversionMigration,
  reviewedReleaseClearsPriceMigration,
  reviewedPaymentReminderClaimMigration,
  reviewedReliableTripMilesMigration,
  reviewedMessageFilePathMigration,
  reviewedMessageFilePathReadyMigration,
  reviewedPostDeliveryTipsMigration,
  reviewedTipReceiptNoticeMigration,
  reviewedPostDeliveryTipsReadyMigration,
  reviewedRestoreDeferredMigration,
  reviewedExpiredPaymentNoticeMigration,
  reviewedMultiMarketMigrations,
  readMultiMarketReady,
  reviewedMaintenanceMigrations,
  readMaintenanceReady,
  reviewedTransactionalMigration,
  transactionalMigrationApplied,
  verifyGithubBranch,
} from "./release-guard.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const policy = loadReleasePolicy();
const mobileUx = "5da7fcc5327aebc79542bd0118af179d8fd48047";
const oldMain = "8fddccd745a3ad7e46032f0c0bc768460e9c6fea";
const remote = "https://github.com/joshtutu777/pickuply.git";

function assertReleaseBlock(result, baseline, release, options) {
  const landingLoadApplied = options?.landingLoadApplied === true;
  const transactionalSmsApplied = options?.transactionalSmsApplied === true;
  const quoteOfferApplied = options?.quoteOfferApplied === true;
  const offerPhotoApplied = options?.offerPhotoApplied === true;
  const inboundSmsApplied = options?.inboundSmsApplied === true;
  const replacementEditsApplied = options?.replacementEditsApplied === true;
  const higherPriceApplied = options?.higherPriceApplied === true;
  const replacementCaptureApplied = options?.replacementCaptureApplied === true;
  const reminderSchedulesApplied = options?.reminderSchedulesApplied === true;
  const pickupReviewApplied = options?.pickupReviewApplied === true;
  const pickupContinueApplied = options?.pickupContinueApplied === true;
  const confirmationPayoutApplied = options?.confirmationPayoutApplied === true;
  const messageSmsApplied = options?.messageSmsApplied === true;
  const checkoutClaimApplied = options?.checkoutClaimApplied === true;
  const listingTextApplied = options?.listingTextApplied === true;
  const payoutWaitRemoved = options?.payoutWaitRemoved === true;
  const other = result.failures.filter((failure) => !failure.startsWith("new migration files block the release:"));
  assert.deepEqual(other, []);
  const base = new Set(baseline.map((entry) => entry.path));
  const added = release
    .map((entry) => entry.path)
    .filter((path) => !base.has(path))
    .filter((path) => path !== reviewedLandingMigration || landingLoadApplied !== true)
    .filter((path) => path !== reviewedTransactionalMigration || transactionalSmsApplied !== true)
    .filter((path) => path !== reviewedQuoteOfferMigration || quoteOfferApplied !== true)
    .filter((path) => path !== reviewedOfferPhotoMigration || offerPhotoApplied !== true)
    .filter((path) => path !== reviewedInboundSmsMigration || inboundSmsApplied !== true)
    .filter((path) => path !== reviewedReplacementEditsMigration || replacementEditsApplied !== true)
    .filter((path) => path !== reviewedHigherPriceMigration || higherPriceApplied !== true)
    .filter((path) => path !== reviewedReplacementCaptureMigration || replacementCaptureApplied !== true)
    .filter((path) => path !== reviewedReminderSchedulesMigration || reminderSchedulesApplied !== true)
    .filter((path) => path !== reviewedPickupReviewMigration || pickupReviewApplied !== true)
    .filter((path) => path !== reviewedPickupContinueMigration || pickupContinueApplied !== true)
    .filter((path) => path !== reviewedConfirmationPayoutMigration || confirmationPayoutApplied !== true)
    .filter((path) => path !== reviewedMessageSmsMigration || messageSmsApplied !== true)
    .filter((path) => path !== reviewedCheckoutClaimMigration || checkoutClaimApplied !== true)
    .filter((path) => path !== reviewedListingTextMigration || listingTextApplied !== true)
    .filter((path) => path !== reviewedPayoutWaitMigration || payoutWaitRemoved !== true)
    .filter((path) => path !== reviewedMessageControlsMigration || options?.messageControlsApplied !== true)
    .filter((path) => path !== reviewedConversationHistoryMigration || options?.conversationHistoryApplied !== true)
    .filter((path) => path !== reviewedBankPayoutsMigration || options?.bankPayoutsOff !== true)
    .filter((path) => path !== reviewedPayoutReturnsMigration || options?.payoutReturnsApplied !== true)
    .filter((path) => path !== reviewedReturnedFundsMigration || options?.returnedFundsApplied !== true)
    .filter((path) => path !== reviewedPayoutPilotMigration || options?.payoutPilotApplied !== true)
    .filter((path) => path !== reviewedPayoutRolloutMigration || options?.payoutRolloutApplied !== true)
    .filter((path) => path !== reviewedBookingConversionMigration || options?.bookingConversionApplied !== true)
    .filter((path) => path !== reviewedReleaseClearsPriceMigration || options?.bookingConversionApplied !== true)
    .filter((path) => path !== reviewedPaymentReminderClaimMigration || options?.bookingConversionApplied !== true)
    .filter((path) => path !== reviewedReliableTripMilesMigration || options?.reliableTripMilesApplied !== true)
    .filter((path) => path !== reviewedMessageFilePathMigration || options?.messageFilePathApplied !== true)
    .filter((path) => path !== reviewedMessageFilePathReadyMigration || options?.messageFilePathApplied !== true)
    .filter((path) => path !== reviewedPostDeliveryTipsMigration || options?.postDeliveryTipsApplied !== true)
    .filter((path) => path !== reviewedTipReceiptNoticeMigration || options?.postDeliveryTipsApplied !== true)
    .filter((path) => path !== reviewedPostDeliveryTipsReadyMigration || options?.postDeliveryTipsApplied !== true)
    .filter((path) => path !== reviewedRestoreDeferredMigration || options?.restoreDeferredApplied !== true)
    .filter((path) => path !== reviewedExpiredPaymentNoticeMigration || options?.expiredPaymentNoticeApplied !== true)
    .filter((path) => !reviewedMultiMarketMigrations.includes(path) || options?.multiMarketReady !== true)
    .filter((path) => !reviewedMaintenanceMigrations.includes(path) || options?.maintenanceReady !== true);
  if (added.length === 0) {
    assert.deepEqual(result.failures, []);
    assert.equal(result.ok, true);
    return;
  }
  assert.equal(result.ok, false);
  for (const path of added) assert.ok(result.failures.some((failure) => failure.includes(path)), path);
}

function releaseOf(sha, patch = {}) {
  const commit = readCommit(root, sha);
  assert.ok(commit, `${sha} is not available locally`);
  return {
    policy,
    remoteUrl: remote,
    branch: policy.productionBranch,
    status: "",
    files: commit.files,
    baselineMigrations: commit.migrations,
    releaseMigrations: commit.migrations,
    migrationsApproved: false,
    record: {
      deploymentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      sha,
      readyState: "READY",
      target: "production",
      aliases: [policy.productionHost],
    },
    approved: {
      repository: policy.repository,
      branch: policy.productionBranch,
      sha,
      deploymentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    },
    previousApproved: null,
    githubFailures: [],
    ancestor: true,
    ...patch,
  };
}

test("a production list keeps each DigitalOcean deployment and fails closed when an id is missing", () => {
  const list = {
    deployments: [
      {
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        phase: "ACTIVE",
        services: [{ source_commit_hash: "b".repeat(40) }],
      },
    ],
  };
  assert.deepEqual(productionDeploymentsFromApi(list), [
    {
      deploymentId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      sha: "b".repeat(40),
      readyState: "READY",
      target: "production",
    },
  ]);
  assert.equal(productionDeploymentsFromApi({ deployments: [{ phase: "ACTIVE" }] }), null);
  assert.equal(productionDeploymentsFromApi({}), null);
});

test("repository names accept both GitHub URL shapes", () => {
  assert.equal(repositoryName("https://github.com/joshtutu777/pickuply.git"), policy.repository);
  assert.equal(repositoryName("git@github.com:joshtutu777/pickuply.git"), policy.repository);
  assert.equal(policy.sha, undefined);
});

test("A stale release/mobile-ux is not a descendant of production", () => {
  const production = readCommit(root, "HEAD");
  assert.equal(commitContains(root, production.sha, mobileUx), false);
  const result = evaluateRelease(
    releaseOf(production.sha, {
      branch: "release/mobile-ux",
      ancestor: false,
      files: readCommit(root, mobileUx).files,
    }),
  );
  assert.equal(result.ok, false);
  assert.ok(result.failures.some((failure) => failure.includes("does not contain")));
  assert.ok(result.failures.some((failure) => failure.includes("release/mobile-ux")));
});

test("B old GitHub main is not a descendant of production", () => {
  const production = readCommit(root, "HEAD");
  assert.equal(commitContains(root, production.sha, oldMain), false);
  const result = evaluateRelease(
    releaseOf(production.sha, { branch: "main", ancestor: false, files: readCommit(root, oldMain).files }),
  );
  assert.equal(result.ok, false);
  assert.ok(result.failures.some((failure) => failure.includes("does not contain")));
});

test("C a dirty working tree is refused", () => {
  const result = evaluateRelease(releaseOf(readCommit(root, "HEAD").sha, { status: " M app/driver/page.tsx" }));
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.failures.filter((failure) => failure.includes("uncommitted")),
    ["working tree has uncommitted changes"],
  );
});

test("D a commit that lacks the production baseline is refused", () => {
  const result = evaluateRelease(releaseOf(readCommit(root, "HEAD").sha, { ancestor: false }));
  assert.equal(result.ok, false);
  assert.ok(result.failures.includes("release does not contain the current production commit"));
});

test("E unexpected migration changes are refused", () => {
  const commit = readCommit(root, "HEAD");
  const added = evaluateRelease(
    releaseOf(commit.sha, {
      releaseMigrations: [...commit.migrations, { path: "supabase/migrations/0200_new.sql", oid: "abc" }],
    }),
  );
  assert.equal(added.ok, false);
  assert.ok(added.failures.some((failure) => failure.includes("new migration files block the release")));

  const flagged = evaluateRelease(
    releaseOf(commit.sha, {
      migrationsApproved: true,
      releaseMigrations: [...commit.migrations, { path: "supabase/migrations/0200_new.sql", oid: "abc" }],
    }),
  );
  assert.equal(flagged.ok, false);
  assert.equal(databaseChangesAllowed(), false);
  assert.ok(flagged.failures.includes("RELEASE_MIGRATIONS does not authorize production database changes"));

  const rewritten = commit.migrations.map((entry, index) => (index === 0 ? { ...entry, oid: "rewritten" } : entry));
  const edited = evaluateRelease(releaseOf(commit.sha, { releaseMigrations: rewritten, migrationsApproved: true }));
  assert.equal(edited.ok, false);
  assert.ok(edited.failures.some((failure) => failure.startsWith("migration rewritten:")));

  const removed = evaluateRelease(
    releaseOf(commit.sha, { releaseMigrations: commit.migrations.slice(1), migrationsApproved: true }),
  );
  assert.equal(removed.ok, false);
  assert.ok(removed.failures.some((failure) => failure.startsWith("migration removed:")));
});

test("E2 only the reviewed landing migration can pass, and only after it is applied", () => {
  const commit = readCommit(root, "58779556a9205a2982ffc7df00a56b223a420491");
  const reviewed = { path: "supabase/migrations/0145_landing_load_counts.sql", oid: "reviewed" };
  const blocked = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      landingLoadApplied: false,
    }),
  );
  assert.equal(blocked.ok, false);
  assert.ok(blocked.failures.some((failure) => failure.includes("0145_landing_load_counts.sql")));

  const allowed = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      landingLoadApplied: true,
    }),
  );
  assert.equal(allowed.failures.some((failure) => failure.includes("new migration files")), false);

  const extra = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed, { path: "supabase/migrations/0200_new.sql", oid: "abc" }],
      landingLoadApplied: true,
    }),
  );
  assert.equal(extra.ok, false);
  assert.ok(extra.failures.some((failure) => failure.includes("0200_new.sql")));
  assert.equal(extra.failures.some((failure) => failure.includes("0145_landing_load_counts.sql")), false);
  assert.equal(databaseChangesAllowed(), false);
  assert.equal(
    landingMigrationApplied({
      tableStatus: 200,
      tableIsArray: true,
      specStatus: 200,
      functionExposed: true,
      minuteTableExposed: true,
    }),
    true,
  );
  assert.equal(landingMigrationApplied({ tableStatus: 404, tableIsArray: false, specStatus: 200, functionExposed: false, minuteTableExposed: false }), false);
});

test("E3 only the reviewed booking-text migration can pass, and only while texts stay off", () => {
  const commit = readCommit(root, "93ca93541f05273fbdad14e27478a7d21828bf40");
  const reviewed = { path: reviewedTransactionalMigration, oid: "reviewed" };
  const blocked = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      transactionalSmsApplied: false,
    }),
  );
  assert.equal(blocked.ok, false);
  assert.ok(blocked.failures.some((failure) => failure.includes("0146_transactional_sms.sql")));

  const allowed = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      transactionalSmsApplied: true,
    }),
  );
  assert.equal(allowed.failures.some((failure) => failure.includes("new migration files")), false);

  const extra = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed, { path: "supabase/migrations/0200_new.sql", oid: "abc" }],
      transactionalSmsApplied: true,
    }),
  );
  assert.equal(extra.ok, false);
  assert.ok(extra.failures.some((failure) => failure.includes("0200_new.sql")));
  assert.equal(extra.failures.some((failure) => failure.includes("0146_transactional_sms.sql")), false);
  const applied = {
    tableStatus: 200,
    tableIsArray: true,
    privateStatus: 200,
    privateIsArray: true,
    settingsStatus: 200,
    enabledAt: null,
    pilotOnly: true,
    anonStatus: 401,
    claimExposed: true,
  };
  assert.equal(transactionalMigrationApplied(applied), true);
  assert.equal(transactionalMigrationApplied({ ...applied, enabledAt: "2026-11-27T00:00:00Z" }), false);
  assert.equal(transactionalMigrationApplied({ ...applied, pilotOnly: false }), false);
  assert.equal(transactionalMigrationApplied({ ...applied, anonStatus: 200 }), false);
});

test("E4 only the reviewed open-quote migration can pass, and only after it is applied", () => {
  const commit = readCommit(root, "2eddf81987d3d2d8a9ca662f2c138cf7507bb2bf");
  const reviewed = { path: reviewedQuoteOfferMigration, oid: "reviewed" };
  const blocked = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      quoteOfferApplied: false,
    }),
  );
  assert.equal(blocked.ok, false);
  assert.ok(blocked.failures.some((failure) => failure.includes("0149_open_quotes_take_offers.sql")));

  const allowed = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      quoteOfferApplied: true,
    }),
  );
  assert.equal(allowed.failures.some((failure) => failure.includes("new migration files")), false);

  const extra = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed, { path: "supabase/migrations/0200_new.sql", oid: "abc" }],
      quoteOfferApplied: true,
    }),
  );
  assert.equal(extra.ok, false);
  assert.ok(extra.failures.some((failure) => failure.includes("0200_new.sql")));
  assert.equal(extra.failures.some((failure) => failure.includes("0149_open_quotes_take_offers.sql")), false);
  assert.equal(
    quoteOfferMigrationApplied({ openQuoteVisible: true, expiredQuoteHidden: true, fixedPriceVisible: true }),
    true,
  );
  assert.equal(
    quoteOfferMigrationApplied({ openQuoteVisible: false, expiredQuoteHidden: true, fixedPriceVisible: true }),
    false,
  );
  assert.equal(
    quoteOfferMigrationApplied({ openQuoteVisible: true, expiredQuoteHidden: false, fixedPriceVisible: true }),
    false,
  );
  assert.equal(
    quoteOfferMigrationApplied({ openQuoteVisible: true, expiredQuoteHidden: true, fixedPriceVisible: false }),
    false,
  );
});

test("E4 only the reviewed offer-photo migration can pass, and only after it is applied", () => {
  const commit = readCommit(root, "2eddf81987d3d2d8a9ca662f2c138cf7507bb2bf");
  const reviewed = { path: reviewedOfferPhotoMigration, oid: "reviewed" };
  const blocked = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      offerPhotoApplied: false,
    }),
  );
  assert.equal(blocked.ok, false);
  assert.ok(blocked.failures.some((failure) => failure.includes("0150_offer_driver_photo.sql")));

  const allowed = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      offerPhotoApplied: true,
    }),
  );
  assert.equal(allowed.failures.some((failure) => failure.includes("new migration files")), false);
});

test("E5 only the reviewed replacement-capture migration can pass, and only after it is applied", () => {
  const commit = readCommit(root, "18cc874fd0c95e3f41fe4dd7dc058f3666e12b91");
  const reviewed = { path: reviewedReplacementCaptureMigration, oid: "reviewed" };
  const blocked = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      replacementCaptureApplied: false,
    }),
  );
  assert.equal(blocked.ok, false);
  assert.ok(blocked.failures.some((failure) => failure.includes("0154_replacement_capture_and_approval.sql")));

  const allowed = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      replacementCaptureApplied: true,
    }),
  );
  assert.equal(allowed.failures.some((failure) => failure.includes("new migration files")), false);

  const extra = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed, { path: "supabase/migrations/0200_new.sql", oid: "abc" }],
      replacementCaptureApplied: true,
    }),
  );
  assert.equal(extra.ok, false);
  assert.ok(extra.failures.some((failure) => failure.includes("0200_new.sql")));
  assert.equal(extra.failures.some((failure) => failure.includes("0154_replacement_capture_and_approval.sql")), false);
});

test("E6 only the reviewed reminder-schedule migration can pass, and only after it is applied", () => {
  const commit = readCommit(root, "30e2510602ea94e768f7ab0ea4b3817c1ed9f59f");
  const reviewed = { path: reviewedReminderSchedulesMigration, oid: "reviewed" };
  const blocked = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      reminderSchedulesApplied: false,
    }),
  );
  assert.equal(blocked.ok, false);
  assert.ok(blocked.failures.some((failure) => failure.includes("0155_reminder_schedules.sql")));

  const allowed = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      reminderSchedulesApplied: true,
    }),
  );
  assert.equal(allowed.failures.some((failure) => failure.includes("new migration files")), false);

  const extra = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed, { path: "supabase/migrations/0200_new.sql", oid: "abc" }],
      reminderSchedulesApplied: true,
    }),
  );
  assert.equal(extra.ok, false);
  assert.ok(extra.failures.some((failure) => failure.includes("0200_new.sql")));
  assert.equal(extra.failures.some((failure) => failure.includes("0155_reminder_schedules.sql")), false);
});

test("E7 only the reviewed pickup-review migration can pass, and only after it is applied", () => {
  const commit = readCommit(root, "30e2510602ea94e768f7ab0ea4b3817c1ed9f59f");
  const reviewed = { path: reviewedPickupReviewMigration, oid: "reviewed" };
  const blocked = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      pickupReviewApplied: false,
    }),
  );
  assert.equal(blocked.ok, false);
  assert.ok(blocked.failures.some((failure) => failure.includes("0156_pickup_review_deadlines.sql")));

  const allowed = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      pickupReviewApplied: true,
    }),
  );
  assert.equal(allowed.failures.some((failure) => failure.includes("new migration files")), false);
});

test("E8 only the reviewed pickup-continue migration can pass, and only after it is applied", () => {
  const commit = readCommit(root, "30e2510602ea94e768f7ab0ea4b3817c1ed9f59f");
  const reviewed = { path: reviewedPickupContinueMigration, oid: "reviewed" };
  const blocked = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      pickupContinueApplied: false,
    }),
  );
  assert.equal(blocked.ok, false);
  assert.ok(blocked.failures.some((failure) => failure.includes("0157_pickup_continues.sql")));

  const allowed = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      pickupContinueApplied: true,
    }),
  );
  assert.equal(allowed.failures.some((failure) => failure.includes("new migration files")), false);
});

test("E9 only the reviewed confirmation payout migration can pass, and only after it is applied", () => {
  const commit = readCommit(root, "30e2510602ea94e768f7ab0ea4b3817c1ed9f59f");
  const reviewed = { path: reviewedConfirmationPayoutMigration, oid: "reviewed" };
  const blocked = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      confirmationPayoutApplied: false,
    }),
  );
  assert.equal(blocked.ok, false);
  assert.ok(blocked.failures.some((failure) => failure.includes("0158_confirmation_and_payout_hold.sql")));

  const allowed = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      confirmationPayoutApplied: true,
    }),
  );
  assert.equal(allowed.failures.some((failure) => failure.includes("new migration files")), false);
});

test("E10 only the reviewed message text migration can pass, and only after it is applied", () => {
  const commit = readCommit(root, "30e2510602ea94e768f7ab0ea4b3817c1ed9f59f");
  const reviewed = { path: reviewedMessageSmsMigration, oid: "reviewed" };
  const blocked = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      messageSmsApplied: false,
    }),
  );
  assert.equal(blocked.ok, false);
  assert.ok(blocked.failures.some((failure) => failure.includes("0159_message_sms.sql")));

  const allowed = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      messageSmsApplied: true,
    }),
  );
  assert.equal(allowed.failures.some((failure) => failure.includes("new migration files")), false);
});

test("E11 only the reviewed checkout claim migration can pass, and only after it is applied", () => {
  const commit = readCommit(root, "30e2510602ea94e768f7ab0ea4b3817c1ed9f59f");
  const reviewed = { path: reviewedCheckoutClaimMigration, oid: "reviewed" };
  const blocked = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      checkoutClaimApplied: false,
    }),
  );
  assert.equal(blocked.ok, false);
  assert.ok(blocked.failures.some((failure) => failure.includes("0160_checkout_claim.sql")));

  const allowed = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      checkoutClaimApplied: true,
    }),
  );
  assert.equal(allowed.failures.some((failure) => failure.includes("new migration files")), false);
});

test("E12 only the reviewed listing text migration can pass, and only after it is applied", () => {
  const commit = readCommit(root, "30e2510602ea94e768f7ab0ea4b3817c1ed9f59f");
  const reviewed = { path: reviewedListingTextMigration, oid: "reviewed" };
  const blocked = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      listingTextApplied: false,
    }),
  );
  assert.equal(blocked.ok, false);
  assert.ok(blocked.failures.some((failure) => failure.includes("0161_driver_listing_text.sql")));

  const allowed = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      listingTextApplied: true,
    }),
  );
  assert.equal(allowed.failures.some((failure) => failure.includes("new migration files")), false);
});

test("E13 only the reviewed payout-wait migration can pass, and only after it is applied", () => {
  const commit = readCommit(root, "30e2510602ea94e768f7ab0ea4b3817c1ed9f59f");
  const reviewed = { path: reviewedPayoutWaitMigration, oid: "reviewed" };
  const blocked = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      payoutWaitRemoved: false,
    }),
  );
  assert.equal(blocked.ok, false);
  assert.ok(blocked.failures.some((failure) => failure.includes("0162_remove_payout_wait.sql")));

  const allowed = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: commit.migrations,
      releaseMigrations: [...commit.migrations, reviewed],
      payoutWaitRemoved: true,
    }),
  );
  assert.equal(allowed.failures.some((failure) => failure.includes("new migration files")), false);
});

test("E14 only the reviewed restore-deferred migration can pass, and only after it is applied", () => {
  const commit = readCommit(root, "HEAD");
  const reviewed = { path: reviewedRestoreDeferredMigration, oid: "reviewed" };
  const baseline = commit.migrations.filter((entry) => entry.path !== reviewedRestoreDeferredMigration);
  const blocked = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: baseline,
      releaseMigrations: [...baseline, reviewed],
      restoreDeferredApplied: false,
    }),
  );
  assert.equal(blocked.ok, false);
  assert.ok(blocked.failures.some((failure) => failure.includes("0183_restore_deferred_reenroll.sql")));

  const allowed = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: baseline,
      releaseMigrations: [...baseline, reviewed],
      restoreDeferredApplied: true,
    }),
  );
  assert.equal(allowed.failures.some((failure) => failure.includes("new migration files")), false);
});

test("E15 only the reviewed expired-payment notice migration can pass, and only after it is applied", () => {
  const commit = readCommit(root, "HEAD");
  const reviewed = { path: reviewedExpiredPaymentNoticeMigration, oid: "reviewed" };
  const baseline = commit.migrations.filter((entry) => entry.path !== reviewedExpiredPaymentNoticeMigration);
  const blocked = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: baseline,
      releaseMigrations: [...baseline, reviewed],
      expiredPaymentNoticeApplied: false,
    }),
  );
  assert.equal(blocked.ok, false);
  assert.ok(blocked.failures.some((failure) => failure.includes("0184_expired_payment_notice_claim.sql")));

  const allowed = evaluateRelease(
    releaseOf(commit.sha, {
      baselineMigrations: baseline,
      releaseMigrations: [...baseline, reviewed],
      expiredPaymentNoticeApplied: true,
    }),
  );
  assert.equal(allowed.failures.some((failure) => failure.includes("new migration files")), false);
});

test("E16 the five multi-market migrations pass only together and only when the hosted check passes", async () => {
  const commit = readCommit(root, "HEAD");
  const reviewed = reviewedMultiMarketMigrations.map((path) => ({ path, oid: "reviewed" }));
  const baseline = commit.migrations.filter((entry) => !reviewedMultiMarketMigrations.includes(entry.path));
  const blockedPaths = (releaseMigrations, multiMarketReady) =>
    evaluateRelease(releaseOf(commit.sha, { baselineMigrations: baseline, releaseMigrations, multiMarketReady }))
      .failures.filter((failure) => failure.includes("new migration files"));
  assert.equal(reviewed.length, 5);
  assert.equal(blockedPaths([...baseline, ...reviewed], false).length, 5);
  assert.equal(blockedPaths([...baseline, ...reviewed], undefined).length, 5);
  assert.equal(blockedPaths([...baseline, ...reviewed.slice(0, 4)], true).length, 4);
  assert.deepEqual(blockedPaths([...baseline, ...reviewed], true), []);
  const extra = { path: "supabase/migrations/0190_unreviewed.sql", oid: "extra" };
  assert.equal(blockedPaths([...baseline, ...reviewed, extra], true).length, 1);
  assert.equal(await readMultiMarketReady({}), false);
});

test("E17 the ten maintenance migrations pass only together and only when the hosted check passes", async () => {
  const commit = readCommit(root, "HEAD");
  const reviewed = reviewedMaintenanceMigrations.map((path) => ({ path, oid: "reviewed" }));
  const baseline = commit.migrations.filter((entry) => !reviewedMaintenanceMigrations.includes(entry.path));
  const blockedPaths = (releaseMigrations, maintenanceReady) =>
    evaluateRelease(releaseOf(commit.sha, { baselineMigrations: baseline, releaseMigrations, maintenanceReady }))
      .failures.filter((failure) => failure.includes("new migration files"));
  assert.equal(reviewed.length, 10);
  assert.equal(blockedPaths([...baseline, ...reviewed], false).length, 10);
  assert.equal(blockedPaths([...baseline, ...reviewed], undefined).length, 10);
  assert.equal(blockedPaths([...baseline, ...reviewed.slice(0, 5)], true).length, 5);
  assert.deepEqual(blockedPaths([...baseline, ...reviewed], true), []);
  const extra = { path: "supabase/migrations/0200_unreviewed.sql", oid: "extra" };
  assert.equal(blockedPaths([...baseline, ...reviewed, extra], true).length, 1);
  assert.equal(await readMaintenanceReady({}), false);
});

test("F a missing required route is refused", () => {
  const commit = readCommit(root, "HEAD");
  const result = evaluateRelease(
    releaseOf(commit.sha, { files: commit.files.filter((file) => file !== "app/admin/sms/page.tsx") }),
  );
  assert.equal(result.ok, false);
  assert.ok(result.failures.some((failure) => failure.includes("/admin/sms")));
});

test("G a missing or unverifiable production SHA is refused", () => {
  const commit = readCommit(root, "HEAD");
  const missing = evaluateRelease(releaseOf(commit.sha, { record: null, ancestor: null, baselineMigrations: null }));
  assert.equal(missing.ok, false);
  assert.ok(missing.failures.includes("production deployment could not be verified"));

  const noSha = evaluateRelease(
    releaseOf(commit.sha, {
      record: { deploymentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", sha: "", readyState: "READY", target: "production", aliases: ["pickuplyapp.com"] },
      ancestor: null,
    }),
  );
  assert.equal(noSha.ok, false);
  assert.ok(noSha.failures.includes("production deployment has no commit SHA"));

  const wrongSite = evaluateRelease(
    releaseOf(commit.sha, {
      record: {
        deploymentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        sha: commit.sha,
        readyState: "READY",
        target: "production",
        aliases: ["preview.example"],
      },
    }),
  );
  assert.equal(wrongSite.ok, false);
  assert.ok(wrongSite.failures.some((failure) => failure.includes("pickuplyapp.com")));
});

test("a live deployment that differs from the approved record is refused", () => {
  const commit = readCommit(root, "HEAD");
  const result = evaluateRelease(
    releaseOf(commit.sha, {
      record: {
        deploymentId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        readyState: "READY",
        target: "production",
        aliases: [policy.productionHost],
      },
    }),
  );
  assert.equal(result.ok, false);
  assert.ok(result.failures.includes("production deployment SHA does not match the approved release record"));
});

test("an unapproved DigitalOcean deployment cannot replace the approved baseline", () => {
  const commit = readCommit(root, "HEAD");
  const movedSha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const result = evaluateRelease(
    releaseOf(commit.sha, {
      previousApproved: {
        repository: policy.repository,
        branch: policy.productionBranch,
        sha: commit.sha,
        deploymentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      },
      approved: {
        repository: policy.repository,
        branch: policy.productionBranch,
        sha: movedSha,
        deploymentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      },
      record: {
        deploymentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        sha: movedSha,
        readyState: "READY",
        target: "production",
        aliases: [policy.productionHost],
      },
    }),
  );
  assert.equal(result.ok, false);
  assert.ok(result.failures.includes("approved production baseline changed"));
});

test("a verified record update is still refused by the release guard", () => {
  const previousSha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const nextSha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const previousApproved = {
    repository: policy.repository,
    branch: "feat/admin-lead-analytics",
    sha: previousSha,
    deploymentId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  };
  const approved = {
    repository: policy.repository,
    branch: policy.productionBranch,
    sha: nextSha,
    deploymentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  };
  const record = {
    deploymentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    sha: nextSha,
    readyState: "READY",
    target: "production",
    aliases: [policy.productionHost],
  };
  const advance = evaluateRecordAdvance({
    policy,
    previousApproved,
    approved,
    record,
    containsPrevious: true,
    changedPaths: ["scripts/approved-release.json"],
  });
  assert.deepEqual(advance.failures, []);
  const release = evaluateRelease(
    releaseOf(readCommit(root, "HEAD").sha, {
      previousApproved,
      approved,
      record,
      ancestor: true,
    }),
  );
  assert.equal(release.ok, false);
  assert.ok(release.failures.includes("approved production baseline changed"));
});

test("the record check refuses application, guard, and migration changes", () => {
  const previousSha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const nextSha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const base = {
    policy,
    previousApproved: {
      repository: policy.repository,
      branch: policy.productionBranch,
      sha: previousSha,
      deploymentId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    },
    approved: {
      repository: policy.repository,
      branch: policy.productionBranch,
      sha: nextSha,
      deploymentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    },
    record: {
      deploymentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      sha: nextSha,
      readyState: "READY",
      target: "production",
      aliases: [policy.productionHost],
    },
    containsPrevious: true,
    changedPaths: ["scripts/approved-release.json"],
  };
  assert.deepEqual(evaluateRecordAdvance(base).failures, []);
  for (const path of ["lib/payments/transfers.ts", "scripts/release-guard.mjs", "supabase/migrations/0200_new.sql"]) {
    const result = evaluateRecordAdvance({ ...base, changedPaths: ["scripts/approved-release.json", path] });
    assert.equal(result.ok, false, path);
    assert.ok(result.failures.includes("production record update changes more than the approved release record"), path);
  }
  const release = evaluateRelease(
    releaseOf(readCommit(root, "HEAD").sha, {
      previousApproved: base.previousApproved,
      approved: base.approved,
      record: base.record,
      ancestor: true,
    }),
  );
  assert.equal(release.ok, false);
  assert.ok(release.failures.includes("approved production baseline changed"));
});

test("the record check refuses a deployment that is missing, unfinished, or for another site", () => {
  const previousSha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const nextSha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const approved = {
    repository: policy.repository,
    branch: policy.productionBranch,
    sha: nextSha,
    deploymentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  };
  const previousApproved = {
    repository: policy.repository,
    branch: policy.productionBranch,
    sha: previousSha,
    deploymentId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  };
  const ready = {
    deploymentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    sha: nextSha,
    readyState: "READY",
    target: "production",
    aliases: [policy.productionHost],
  };
  const input = {
    policy,
    previousApproved,
    approved,
    containsPrevious: true,
    changedPaths: ["scripts/approved-release.json"],
  };
  const missing = evaluateRecordAdvance({ ...input, record: null });
  assert.ok(missing.failures.includes("production deployment could not be verified"));
  for (const readyState of ["BUILDING", "ERROR"]) {
    const unfinished = evaluateRecordAdvance({ ...input, record: { ...ready, readyState } });
    assert.ok(unfinished.failures.includes("production deployment is not READY"), readyState);
  }
  const wrongDomain = evaluateRecordAdvance({
    ...input,
    record: { ...ready, aliases: ["preview.example"] },
  });
  assert.ok(wrongDomain.failures.some((failure) => failure.includes(policy.productionHost)));
  const unrelated = evaluateRecordAdvance({ ...input, record: ready, containsPrevious: false });
  assert.ok(unrelated.failures.includes("new production commit does not contain the previous production commit"));
  const differentProduction = evaluateRecordAdvance({
    ...input,
    record: { ...ready, deploymentId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", sha: previousSha },
  });
  assert.ok(differentProduction.failures.includes("production deployment SHA does not match the approved release record"));
  assert.ok(differentProduction.failures.includes("production deployment id does not match the approved release record"));
});

test("a record update cannot include another file or skip the previous commit", () => {
  const approved = {
    repository: policy.repository,
    branch: policy.productionBranch,
    sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    deploymentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  };
  const record = {
    deploymentId: approved.deploymentId,
    sha: approved.sha,
    readyState: "READY",
    target: "production",
    aliases: [policy.productionHost],
  };
  const previousApproved = {
    repository: policy.repository,
    branch: policy.productionBranch,
    sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    deploymentId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  };
  const extraFile = evaluateRecordAdvance({
    policy,
    previousApproved,
    approved,
    record,
    containsPrevious: true,
    changedPaths: ["scripts/approved-release.json", "lib/payments/transfers.ts"],
  });
  assert.ok(extraFile.failures.includes("production record update changes more than the approved release record"));
  const skipped = evaluateRecordAdvance({
    policy,
    previousApproved,
    approved,
    record,
    containsPrevious: false,
    changedPaths: ["scripts/approved-release.json"],
  });
  assert.ok(skipped.failures.includes("new production commit does not contain the previous production commit"));
});

test("GitHub verification failure blocks the release", () => {
  const result = evaluateRelease(
    releaseOf(readCommit(root, "HEAD").sha, { githubFailures: ["GitHub branch could not be verified"] }),
  );
  assert.equal(result.ok, false);
  assert.ok(result.failures.includes("GitHub branch could not be verified"));
});

test("an enabled payout switch does not satisfy the bank payout migration", () => {
  const off = stageOneReleaseApplied({
    historyExposed: true,
    settingsStatus: 200,
    automatedPayoutsEnabled: false,
    returnsStatus: 200,
    returnsIsArray: true,
    returnedFundsExposed: true,
  });
  assert.equal(off.bankPayoutsOff, true);
  assert.equal(off.conversationHistoryApplied, true);
  assert.equal(off.payoutReturnsApplied, true);
  assert.equal(off.returnedFundsApplied, true);
  const on = stageOneReleaseApplied({
    settingsStatus: 200,
    automatedPayoutsEnabled: true,
    returnsStatus: 200,
    returnsIsArray: true,
  });
  assert.equal(on.bankPayoutsOff, false);
  assert.equal(stageOneReleaseApplied({}).conversationHistoryApplied, false);
});

test("the current production commit passes source and ancestry checks", { timeout: 90_000 }, async () => {
  const approved = loadApprovedRelease();
  const record = loadProductionRecord(policy);
  assert.ok(record, "production deployment could not be verified");
  assert.equal(record.deploymentId, approved.deploymentId);
  assert.equal(record.sha, approved.sha);
  assert.deepEqual(checkApprovedAgreement(approved, record, policy), []);
  assert.equal(policy.productionProvider, "digitalocean");
  const commit = readCommit(root, approved.sha);
  assert.ok(commit, "production commit is not available locally");
  const head = readCommit(root, "HEAD");
  const githubFailures = verifyGithubBranch(root, policy.productionBranch, approved.sha, head.sha);
  const release = {
    record: { ...record, sha: approved.sha },
    approved,
    githubFailures,
    ancestor: commitContains(root, approved.sha, head.sha),
    baselineMigrations: commit.migrations,
    releaseMigrations: head.migrations,
    files: head.files,
  };
  const env = loadDotEnv(root);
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
  const bookingConversionApplied = await readBookingConversionApplied(env);
  const reliableTripMilesApplied = await readReliableTripMilesApplied(env);
  const messageFilePathApplied = await readMessageFilePathApplied(env);
  const postDeliveryTipsApplied = await readPostDeliveryTipsApplied(env);
  const restoreDeferredApplied = await readRestoreDeferredApplied(env);
  const expiredPaymentNoticeApplied = await readExpiredPaymentNoticeApplied(env);
  const multiMarketReady = await readMultiMarketReady(env);
  const maintenanceReady = await readMaintenanceReady(env);
  const messageControlsApplied = await readMessageControlsApplied(env);
  const stageOne = await readStageOneApplied(env);
  const gates = {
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
    bookingConversionApplied,
    reliableTripMilesApplied,
    messageFilePathApplied,
    postDeliveryTipsApplied,
    restoreDeferredApplied,
    expiredPaymentNoticeApplied,
    multiMarketReady,
    maintenanceReady,
    messageControlsApplied,
    ...stageOne,
  };
  const future = evaluateRelease(releaseOf(head.sha, { ...release, previousApproved: approved, ...gates }));
  assert.equal(future.failures.includes("approved release is not on the GitHub branch"), false);
  assertReleaseBlock(future, commit.migrations, head.migrations, gates);
  const previousApproved = approvedReleaseAt(root, "HEAD^");
  const current = evaluateRelease(releaseOf(head.sha, { ...release, previousApproved, ...gates }));
  const recordMoved =
    previousApproved != null &&
    (previousApproved.sha !== approved.sha ||
      previousApproved.deploymentId !== approved.deploymentId ||
      previousApproved.branch !== approved.branch ||
      previousApproved.repository !== approved.repository);
  if (recordMoved) {
    assert.equal(current.ok, false);
    assert.ok(current.failures.includes("approved production baseline changed"));
  } else {
    assertReleaseBlock(current, commit.migrations, head.migrations, gates);
  }
  assert.equal(commitContains(root, approved.sha, head.sha), true);
  for (const route of policy.requiredRoutes) assert.ok(head.files.includes(route.file), route.route);
  assert.deepEqual(
    policy.regressionTests,
    [
      "lib/auth/access.test.ts",
      "lib/driver/feed-card.test.ts",
      "lib/driver/offer-gate.test.ts",
      "lib/validation/request.test.ts",
      "lib/sms/center.test.ts",
      "lib/admin/lead-metrics.test.ts",
      "lib/payments/stripe-mode.test.ts",
      "lib/payments/tip-checkout.test.ts",
      "lib/tips/amounts.test.ts",
      "lib/payments/receipt.test.ts",
      "lib/notifications/transactional.test.ts",
    ],
  );
});

test("the guard command refuses a dirty fixture without deploying", { timeout: 90_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "pickuply-release-guard-"));
  let thrown = null;
  try {
    execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
    writeFileSync(join(dir, "README"), "fixture\n");
    execFileSync("git", ["add", "README"], { cwd: dir, stdio: "ignore" });
    execFileSync(
      "git",
      ["-c", "user.email=guard@example.com", "-c", "user.name=Release Guard", "commit", "-m", "fixture"],
      { cwd: dir, stdio: "ignore" },
    );
    writeFileSync(join(dir, "README"), "fixture\nuncommitted\n");
    try {
      execFileSync(process.execPath, [fileURLToPath(new URL("./release-guard.mjs", import.meta.url))], {
        cwd: dir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      thrown = error;
    }
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // A locked temporary directory must not hide the guard result.
    }
  }
  assert.ok(thrown, "the dirty fixture was accepted");
  assert.equal(thrown.status, 1);
  const output = `${thrown.stdout ?? ""}\n${thrown.stderr ?? ""}`;
  if (!output.includes("uncommitted changes")) throw new Error("dirty tree was not the refusal reason");
  if (output.includes("vercel deploy")) throw new Error("the guard tried to deploy");
});

test("the record command refuses a dirty tree and cannot deploy", () => {
  let combined = null;
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL("./release-guard.mjs", import.meta.url)), "--record", "--full"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    throw new Error("record check with --full was accepted");
  } catch (error) {
    combined = `${error.stdout ?? ""}\n${error.stderr ?? ""}`;
    assert.equal(error.status, 1);
  }
  assert.match(combined, /does not deploy/);
  if (combined.includes("vercel deploy")) throw new Error("the record check tried to deploy");

  const dir = mkdtempSync(join(tmpdir(), "pickuply-record-guard-"));
  let thrown = null;
  try {
    execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
    writeFileSync(join(dir, "README"), "fixture\n");
    execFileSync("git", ["add", "README"], { cwd: dir, stdio: "ignore" });
    execFileSync(
      "git",
      ["-c", "user.email=guard@example.com", "-c", "user.name=Release Guard", "commit", "-m", "fixture"],
      { cwd: dir, stdio: "ignore" },
    );
    writeFileSync(join(dir, "README"), "fixture\nuncommitted\n");
    try {
      execFileSync(process.execPath, [fileURLToPath(new URL("./release-guard.mjs", import.meta.url)), "--record"], {
        cwd: dir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      thrown = error;
    }
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // A locked temporary directory must not hide the guard result.
    }
  }
  assert.ok(thrown, "the dirty record update was accepted");
  assert.equal(thrown.status, 1);
  const output = `${thrown.stdout ?? ""}\n${thrown.stderr ?? ""}`;
  assert.match(output, /uncommitted changes/);
  assert.doesNotMatch(output, /production record ok/);
  assert.doesNotMatch(output, /vercel deploy/);
});

test("a release without the development safeguard is refused", () => {
  const open = { ok: true, failures: [] };
  assert.equal(combineRelease(open, null).ok, false);
  assert.match(combineRelease(open, null).failures.join("\n"), /safeguards were not evaluated/);
  const stale = combineRelease(open, { ok: false, failures: ["working checkout does not contain the current production commit"] });
  assert.equal(stale.ok, false);
  assert.match(stale.failures.join("\n"), /does not contain the current production commit/);
  assert.equal(combineRelease(open, { ok: true, failures: [] }).ok, true);
});
