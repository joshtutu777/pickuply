import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  captureEligible,
  decidePickupReview,
  payoutEligible,
  reviewExpiresAt,
  sameReviewDeadline,
} from "./pickup-review";

const pickup = "2026-12-02T00:07:40.107Z";
const expires = "2026-12-02T00:17:40.107Z";
const during = "2026-12-02T00:12:00.000Z";
const after = "2026-12-02T00:20:00.000Z";

const review = {
  status: "item_check",
  pickupEventAt: pickup,
  reviewUntil: expires,
  reviewResult: null,
  openDispute: false,
};

test("pickup confirmation stores a deadline 10 minutes later", () => {
  assert.equal(reviewExpiresAt(pickup), expires);
  assert.equal(sameReviewDeadline(null, pickup), expires);
  assert.equal(sameReviewDeadline(expires, "2026-12-02T00:30:00.000Z"), expires);
});

test("the customer can approve during the review", () => {
  assert.deepEqual(decidePickupReview(review, during, "approve"), { action: "approve", at: during });
});

test("silence after 10 minutes uses the existing expiration", () => {
  assert.deepEqual(decidePickupReview(review, after, "wait"), { action: "expire", at: expires });
  assert.deepEqual(decidePickupReview(review, during, "wait"), { action: "unchanged" });
});

test("a missing deadline is restored from the recorded pickup", () => {
  assert.deepEqual(decidePickupReview({ ...review, reviewUntil: null }, after, "wait"), {
    action: "restore",
    pickupAt: pickup,
    expiresAt: expires,
  });
});

test("a missing pickup time or an open problem is left for an admin", () => {
  assert.equal(decidePickupReview({ ...review, reviewUntil: null, pickupEventAt: null }, after, "wait").action, "admin");
  assert.equal(decidePickupReview({ ...review, openDispute: true }, after, "wait").action, "admin");
  assert.equal(decidePickupReview(review, during, "report").action, "admin");
});

test("a duplicate confirmation keeps the first deadline", () => {
  assert.equal(sameReviewDeadline(expires, pickup), expires);
});

test("approval and expiration cannot both move a review that already advanced", () => {
  const moved = { ...review, status: "in_transit" };
  assert.deepEqual(decidePickupReview(moved, after, "approve"), { action: "unchanged" });
  assert.deepEqual(decidePickupReview(moved, after, "wait"), { action: "unchanged" });
});

test("replacement still gets a new deadline from its own pickup", () => {
  const replacementPickup = "2026-12-02T02:00:00.000Z";
  assert.equal(reviewExpiresAt(replacementPickup), "2026-12-02T02:10:00.000Z");
});

test("drop-off and delivery still wait for the review to finish", () => {
  assert.equal(decidePickupReview({ ...review, status: "arrived" }, after, "wait").action, "unchanged");
  assert.equal(decidePickupReview({ ...review, status: "in_transit" }, after, "wait").action, "unchanged");
});

test("capture waits for delivery and the existing confirmation window", () => {
  const delivered = "2026-12-02T03:00:00.000Z";
  const base = {
    status: "delivered",
    paymentStatus: "authorized",
    deliveredAt: delivered,
    customerConfirmedAt: null,
    openDispute: false,
    now: "2026-12-02T04:00:00.000Z",
    autoCompleteHours: 24,
  };
  assert.equal(captureEligible(base), false);
  assert.equal(captureEligible({ ...base, customerConfirmedAt: base.now }), true);
  assert.equal(captureEligible({ ...base, now: "2026-12-03T03:00:00.000Z" }), true);
  assert.equal(captureEligible({ ...base, status: "item_check", deliveredAt: null }), false);
  assert.equal(captureEligible({ ...base, openDispute: true, customerConfirmedAt: base.now }), false);
});

test("the $102 payout is recorded only after completion and the existing wait", () => {
  assert.deepEqual(
    payoutEligible({
      completed: false,
      driverPayCents: 10200,
      completedJobsBeforeThis: 0,
      completedAt: null,
      now: after,
      payoutDelayHours: 24,
    }),
    { amountCents: null, eligible: false },
  );
  assert.deepEqual(
    payoutEligible({
      completed: true,
      driverPayCents: 10200,
      completedJobsBeforeThis: 0,
      completedAt: "2026-12-02T03:00:00.000Z",
      now: "2026-12-03T03:00:00.000Z",
      payoutDelayHours: 24,
    }),
    { amountCents: 10200, eligible: false },
  );
  assert.deepEqual(
    payoutEligible({
      completed: true,
      driverPayCents: 10200,
      completedJobsBeforeThis: 0,
      completedAt: "2026-12-02T03:00:00.000Z",
      now: "2026-12-04T03:00:00.000Z",
      payoutDelayHours: 24,
    }),
    { amountCents: 10200, eligible: true },
  );
});

test("the migration restores the deadline without capturing or inventing delivery", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0156_pickup_review_deadlines.sql", import.meta.url), "utf8");
  assert.match(sql, /now\(\) \+ interval '10 minutes'/);
  assert.match(sql, /picked_at \+ interval '10 minutes'/);
  assert.match(sql, /recover_missing_pickup_reviews/);
  assert.doesNotMatch(sql, /payment_status = 'captured'|stripe|delivered_at = now|customer_confirmed_at = now/i);
});
