import assert from "node:assert/strict";
import test from "node:test";
import { authorizationStillCovers, replacementAuthorizationStep, replacementPricePath } from "./replacement-flow";

test("same and lower prices stay on the current card hold", () => {
  assert.equal(replacementPricePath(12389, 12389), "same");
  assert.equal(replacementPricePath(12389, 10000), "lower");
  assert.equal(replacementPricePath(12389, 14000), "higher");
});

test("an expired or short card hold cannot complete a replacement", () => {
  const now = new Date("2026-12-01T18:00:00.000Z");
  assert.equal(
    authorizationStillCovers({
      status: "requires_capture",
      captureBefore: "2026-12-01T17:00:00.000Z",
      authorizedCents: 12389,
      nextTotalCents: 12389,
      now,
    }).ok,
    false,
  );
  assert.equal(
    authorizationStillCovers({
      status: "requires_capture",
      captureBefore: null,
      authorizedCents: 10000,
      nextTotalCents: 12389,
      now,
    }).ok,
    false,
  );
});

test("the replacement finishes only after the new hold is attached and the old one is released", () => {
  const row = {
    request_id: "request",
    status: "awaiting_authorization" as const,
    checkout_session_id: "cs_test_example",
    previous_payment_intent_id: "pi_old",
    price_cents: 14000,
    notices_sent_at: null,
  };
  assert.equal(
    replacementAuthorizationStep(row, {
      status: "complete",
      paymentStatus: "unpaid",
      amountCents: 14000,
      paymentIntentId: "pi_new",
      chargeId: "ch_new",
      captureBefore: null,
      intentStatus: "requires_capture",
    }),
    "attach",
  );
  assert.equal(replacementAuthorizationStep({ ...row, status: "attached" }, null), "release");
});
