import assert from "node:assert/strict";
import test from "node:test";
import {
  enrollmentStep,
  payoutsMayStart,
  recoveryMayRestore,
  restoreDecision,
  runInBatches,
  scheduleMatches,
  scheduleUpdate,
  staleDeferral,
} from "./payout-rollout";

test("disabled mode and the emergency stop pay nobody", () => {
  assert.equal(payoutsMayStart(false, "disabled"), false);
  assert.equal(payoutsMayStart(true, "disabled"), false);
  assert.equal(payoutsMayStart(false, "pilot"), false);
  assert.equal(payoutsMayStart(false, "all"), false);
  assert.equal(payoutsMayStart(true, "pilot"), true);
  assert.equal(payoutsMayStart(true, "all"), true);
});

test("enrollment saves the original schedule before Stripe is changed", () => {
  assert.equal(enrollmentStep({
    state: null,
    stripeInterval: "daily",
    historyClear: true,
    payoutOpen: false,
    safeguardsPass: true,
  }), "save");
  assert.equal(enrollmentStep({
    state: "pending_schedule",
    stripeInterval: "daily",
    historyClear: true,
    payoutOpen: false,
    safeguardsPass: true,
  }), "update_stripe");
  assert.equal(enrollmentStep({
    state: "pending_schedule",
    stripeInterval: "manual",
    historyClear: true,
    payoutOpen: false,
    safeguardsPass: true,
  }), "complete");
  assert.equal(enrollmentStep({
    state: "enrolled",
    stripeInterval: "manual",
    historyClear: true,
    payoutOpen: false,
    safeguardsPass: true,
  }), "skip");
});

test("a cleared restore_deferred enrollment can return to enrolled", () => {
  assert.equal(enrollmentStep({
    state: "restore_deferred",
    stripeInterval: "manual",
    historyClear: true,
    payoutOpen: false,
    safeguardsPass: true,
  }), "complete");
  assert.equal(enrollmentStep({
    state: "restore_deferred",
    stripeInterval: "daily",
    historyClear: true,
    payoutOpen: false,
    safeguardsPass: true,
  }), "update_stripe");
  assert.equal(enrollmentStep({
    state: "restore_deferred",
    stripeInterval: "manual",
    historyClear: true,
    payoutOpen: true,
    safeguardsPass: true,
  }), "skip");
});

test("full mode does not restore a daily schedule while payouts are on", () => {
  assert.equal(recoveryMayRestore(true, "all"), false);
  assert.equal(recoveryMayRestore(true, "pilot"), false);
  assert.equal(recoveryMayRestore(false, "all"), true);
  assert.equal(recoveryMayRestore(true, "disabled"), true);
});

test("a deferral that outlives its payout is stale", () => {
  assert.equal(staleDeferral({
    state: "restore_deferred",
    restorePending: true,
    payoutOpen: false,
    claimOpen: false,
    updatedAt: "2026-12-09T02:25:55.310Z",
    now: "2026-12-24T21:10:00.000Z",
  }), true);
  assert.equal(staleDeferral({
    state: "restore_deferred",
    restorePending: true,
    payoutOpen: true,
    claimOpen: false,
    updatedAt: "2026-12-09T02:25:55.310Z",
    now: "2026-12-24T21:10:00.000Z",
  }), false);
});

test("an open payout or unclear history does not change a Stripe schedule", () => {
  assert.equal(enrollmentStep({
    state: null,
    stripeInterval: "daily",
    historyClear: true,
    payoutOpen: true,
    safeguardsPass: true,
  }), "skip");
  assert.equal(enrollmentStep({
    state: null,
    stripeInterval: "daily",
    historyClear: false,
    payoutOpen: false,
    safeguardsPass: true,
  }), "review");
  assert.equal(enrollmentStep({
    state: null,
    stripeInterval: "daily",
    historyClear: true,
    payoutOpen: false,
    safeguardsPass: false,
  }), "skip");
});

test("manual enrollment does not send a delay, and restoration does", () => {
  assert.deepEqual(scheduleUpdate({ interval: "manual", delayDays: 2 }), { interval: "manual", delayDays: null });
  assert.deepEqual(scheduleUpdate({ interval: "daily", delayDays: 2 }), { interval: "daily", delayDays: 2 });
  assert.equal(scheduleMatches({ interval: "daily", delayDays: 2 }, { interval: "daily", delayDays: 2 }), true);
  assert.equal(scheduleMatches({ interval: "manual", delayDays: 2 }, { interval: "daily", delayDays: 2 }), false);
});

test("restoration waits for an open payout and does not pretend Stripe was called", () => {
  assert.equal(restoreDecision({
    restorePending: true,
    payoutOpen: true,
    claimOpen: false,
    stripeSecretConfigured: true,
  }), "defer");
  assert.equal(restoreDecision({
    restorePending: true,
    payoutOpen: false,
    claimOpen: true,
    stripeSecretConfigured: true,
  }), "defer");
  assert.equal(restoreDecision({
    restorePending: true,
    payoutOpen: false,
    claimOpen: false,
    stripeSecretConfigured: false,
  }), "unconfigured");
  assert.equal(restoreDecision({
    restorePending: true,
    payoutOpen: false,
    claimOpen: false,
    stripeSecretConfigured: true,
  }), "restore");
  assert.equal(restoreDecision({
    restorePending: false,
    payoutOpen: false,
    claimOpen: false,
    stripeSecretConfigured: true,
  }), "skip");
});

test("one driver failure does not stop the next driver", async () => {
  const seen: string[] = [];
  const results = await runInBatches(["a", "b", "c"], 2, async (item) => {
    seen.push(item);
    if (item === "b") throw new Error("stripe unavailable");
    return item;
  });
  assert.deepEqual(results, ["a", "failed", "c"]);
  assert.deepEqual(seen, ["a", "b", "c"]);
});
