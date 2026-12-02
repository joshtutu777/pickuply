import assert from "node:assert/strict";
import test from "node:test";
import {
  addHours,
  adjustPendingNewDriverHold,
  bookingCompletedAt,
  formatEastern,
  holdHours,
  holdUntil,
  transferEligible,
} from "@/lib/payments/payout-hold";

const confirmed = "2026-12-02T01:39:05.462Z";
const captured = "2026-12-02T01:39:08.000Z";

test("a new driver waits 24 hours and the fifth completion uses the existing delay", () => {
  assert.equal(holdHours(1, 24), 24);
  assert.equal(holdHours(4, 24), 24);
  assert.equal(holdHours(5, 0), 0);
  assert.equal(holdHours(8, 24), 24);
  const first = holdUntil({ completedAt: confirmed, completedJobsIncludingThis: 1, payoutDelayHours: 24 });
  assert.equal(first, "2026-12-03T01:39:05.462Z");
  assert.equal(holdUntil({ completedAt: confirmed, completedJobsIncludingThis: 4, payoutDelayHours: 0 }), first);
  assert.equal(holdUntil({ completedAt: confirmed, completedJobsIncludingThis: 5, payoutDelayHours: 0 }), confirmed);
});

test("the hold uses the completion instant in UTC and displays Eastern time across daylight saving", () => {
  assert.equal(bookingCompletedAt(confirmed, captured), captured);
  assert.equal(bookingCompletedAt(confirmed, null), confirmed);
  assert.equal(formatEastern(addHours(confirmed, 24)), "Dec 2, 2026, 8:39:05 PM EST");
  const spring = "2026-03-07T07:00:00.000Z";
  assert.equal(addHours(spring, 24), "2026-03-08T07:00:00.000Z");
  assert.match(formatEastern(addHours(spring, 24)), /3:00:00 AM EDT/);
});

test("pending new-driver holds move to 24 hours and paid, transferred, or disputed rows do not", () => {
  const pending = adjustPendingNewDriverHold({
    status: "pending",
    holdReason: "Earnings stay held for 48 hours after a new driver finishes a job",
    stripeTransferId: null,
    externalMethod: null,
    disputed: false,
    completedAt: confirmed,
  });
  assert.equal(pending.adjust, true);
  assert.equal(pending.holdUntil, "2026-12-03T01:39:05.462Z");
  assert.equal(
    adjustPendingNewDriverHold({
      status: "transferred",
      holdReason: "Earnings stay held for 48 hours after a new driver finishes a job",
      stripeTransferId: "tr_123",
      externalMethod: null,
      disputed: false,
      completedAt: confirmed,
    }).adjust,
    false,
  );
  assert.equal(
    adjustPendingNewDriverHold({
      status: "externally_paid",
      holdReason: "Earnings stay held for 48 hours after a new driver finishes a job",
      stripeTransferId: null,
      externalMethod: "check",
      disputed: false,
      completedAt: confirmed,
    }).adjust,
    false,
  );
  assert.equal(
    adjustPendingNewDriverHold({
      status: "pending",
      holdReason: "Earnings stay held for 48 hours after a new driver finishes a job",
      stripeTransferId: null,
      externalMethod: null,
      disputed: true,
      completedAt: confirmed,
    }).adjust,
    false,
  );
  assert.equal(
    adjustPendingNewDriverHold({
      status: "pending",
      holdReason: "Needs payout setup",
      stripeTransferId: null,
      externalMethod: null,
      disputed: false,
      completedAt: confirmed,
    }).adjust,
    false,
  );
});

test("a transfer waits for the hold, Stripe funds, and no dispute, and is not a second transfer", () => {
  const base = {
    status: "pending",
    holdUntil: "2026-12-03T01:39:05.462Z",
    availableOn: "2026-12-04T00:00:00.000Z",
    now: "2026-12-03T02:00:00.000Z",
    payoutsEnabled: true,
    disputed: false,
    stripeTransferId: null,
    externallyPaid: false,
  };
  assert.equal(transferEligible(base), false);
  assert.equal(transferEligible({ ...base, now: "2026-12-04T00:00:00.000Z" }), true);
  assert.equal(transferEligible({ ...base, now: "2026-12-04T00:00:00.000Z", disputed: true }), false);
  assert.equal(transferEligible({ ...base, now: "2026-12-04T00:00:00.000Z", stripeTransferId: "tr_123" }), false);
  assert.equal(transferEligible({ ...base, now: "2026-12-04T00:00:00.000Z", status: "transferred" }), false);
  assert.equal(transferEligible({ ...base, now: "2026-12-04T00:00:00.000Z", externallyPaid: true }), false);
});
