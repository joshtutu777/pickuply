import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { captureEligible, continueAfterPickup, payoutEligible, pickupNotice } from "./pickup-review";

const pickup = {
  status: "item_check",
  service: "delivery",
  hasPickupPhoto: true,
  openDispute: false,
};

test("a pickup photo lets the driver continue without customer approval", () => {
  assert.deepEqual(continueAfterPickup(pickup), { action: "continue", status: "in_transit" });
  assert.deepEqual(continueAfterPickup({ ...pickup, status: "arrived" }), { action: "continue", status: "in_transit" });
  assert.equal(pickupNotice.includes("10 minutes"), false);
});

test("an open problem or a missing photo does not continue the trip", () => {
  assert.equal(continueAfterPickup({ ...pickup, openDispute: true }).action, "admin");
  assert.equal(continueAfterPickup({ ...pickup, hasPickupPhoto: false }).action, "admin");
});

test("a second pickup confirmation does not wait, and a finished step stays put", () => {
  assert.deepEqual(continueAfterPickup(pickup), { action: "continue", status: "in_transit" });
  assert.deepEqual(continueAfterPickup({ ...pickup, status: "in_transit" }), { action: "stay" });
  assert.deepEqual(continueAfterPickup({ ...pickup, status: "delivered" }), { action: "stay" });
});

test("junk removal is not sent to a drop-off", () => {
  assert.deepEqual(continueAfterPickup({ ...pickup, service: "junk" }), { action: "stay" });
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
  assert.equal(captureEligible({ ...base, status: "in_transit", deliveredAt: null }), false);
  assert.equal(captureEligible({ ...base, openDispute: true, customerConfirmedAt: base.now }), false);
});

test("the $102 payout is recorded when the delivery is completed, with no internal wait", () => {
  assert.deepEqual(
    payoutEligible({
      completed: false,
      driverPayCents: 10200,
      completedJobsBeforeThis: 0,
      completedAt: null,
      now: "2026-12-02T00:20:00.000Z",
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
      now: "2026-12-02T03:00:00.000Z",
      payoutDelayHours: 24,
    }),
    { amountCents: 10200, eligible: true },
  );
  assert.deepEqual(
    payoutEligible({
      completed: true,
      driverPayCents: 10200,
      completedJobsBeforeThis: 8,
      completedAt: "2026-12-02T03:00:00.000Z",
      now: "2026-12-02T03:00:00.000Z",
      payoutDelayHours: 24,
    }),
    { amountCents: 10200, eligible: true },
  );
});

test("the migration continues a pickup without a review deadline or a capture", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0157_pickup_continues.sql", import.meta.url), "utf8");
  assert.match(sql, /set status = 'in_transit'/);
  assert.match(sql, /Tell us in the app/);
  assert.doesNotMatch(sql, /interval '10 minutes'/);
  assert.doesNotMatch(sql, /payment_status = 'captured'|customer_confirmed_at = now/i);
});
