import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  authorizationStillCovers,
  captureAmountToCollect,
  classifyIncrementError,
  customerApprovalReady,
  incrementCoversRevised,
  originalHoldIntact,
  performHigherPriceIncrease,
  readIncrementalSupport,
  replacementAuthorizationStep,
  replacementPaymentStatusLabel,
  replacementPricePath,
  type HigherPricePorts,
} from "./replacement-flow";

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

test("a lower total is captured for the revised amount and an equal total stays a full capture", () => {
  assert.equal(captureAmountToCollect(12000, 15000), 12000);
  assert.equal(captureAmountToCollect(15000, 15000), null);
  assert.equal(captureAmountToCollect(16000, 15000), null);
});

test("customer approval is required and is either a message or a written confirmation with evidence", () => {
  assert.equal(customerApprovalReady({ confirmed: false, messageSelected: true, confirmationText: "", hasEvidence: false }).ok, false);
  assert.equal(customerApprovalReady({ confirmed: true, messageSelected: true, confirmationText: "", hasEvidence: false }).ok, true);
  assert.equal(customerApprovalReady({ confirmed: true, messageSelected: false, confirmationText: "Yes, $140", hasEvidence: false }).ok, false);
  const manual = customerApprovalReady({ confirmed: true, messageSelected: false, confirmationText: "Yes, $140", hasEvidence: true });
  assert.equal(manual.ok && manual.source, "manual");
});

test("incremental authorization is available only when Stripe says the card supports it", () => {
  assert.equal(readIncrementalSupport({ cardStatus: "available" }), "available");
  assert.equal(readIncrementalSupport({ cardStatus: "unavailable" }), "unavailable");
  assert.equal(readIncrementalSupport(null), "unavailable");
  assert.equal(classifyIncrementError({ code: "payment_intent_incremental_authorization_not_supported" }), "unsupported");
  assert.equal(classifyIncrementError({ code: "card_declined", decline_code: "insufficient_funds" }), "declined");
  assert.equal(classifyIncrementError({ code: "authentication_required" }), "authentication_required");
  assert.equal(incrementCoversRevised({ status: "requires_capture", amount: 15750, capturable: 15750, revisedCents: 15750 }), true);
  assert.equal(originalHoldIntact({ status: "requires_capture", amount: 15000, originalCents: 15000 }), true);
  assert.equal(originalHoldIntact({ status: "succeeded", amount: 15000, originalCents: 15000 }), false);
});

function ports(overrides: Partial<HigherPricePorts> = {}): { ports: HigherPricePorts; calls: string[] } {
  const calls: string[] = [];
  const base: HigherPricePorts = {
    reserve: async () => {
      calls.push("reserve");
      return { ok: true, requestId: "request" };
    },
    increment: async () => {
      calls.push("increment");
      return { status: "requires_capture", amount: 15750, capturable: 15750, failure: null };
    },
    complete: async () => {
      calls.push("complete");
      return { ok: true };
    },
    cancel: async () => {
      calls.push("cancel");
    },
    startCheckout: async () => {
      calls.push("checkout");
      return { ok: true };
    },
    record: async (result) => {
      calls.push(`record:${result}`);
    },
    ...overrides,
  };
  return { ports: base, calls };
}

test("a successful increase assigns the driver and does not start checkout or capture", async () => {
  const harness = ports();
  const result = await performHigherPriceIncrease({ originalCents: 15000, revisedCents: 15750, support: "available" }, harness.ports);
  assert.equal(result.status, "authorization_increase_successful");
  assert.equal(result.checkout, false);
  assert.deepEqual(harness.calls, ["reserve", "record:processing", "increment", "record:increased", "complete"]);
});

test("an unsupported, declined, or authentication result keeps the original hold and starts checkout", async () => {
  const unsupported = ports();
  const unsupportedResult = await performHigherPriceIncrease({ originalCents: 15000, revisedCents: 15750, support: "unavailable" }, unsupported.ports);
  assert.equal(unsupportedResult.status, "new_checkout_required");
  assert.equal(unsupported.calls.includes("increment"), false);
  assert.equal(unsupported.calls.includes("checkout"), true);

  const declined = ports({
    increment: async () => ({ status: "requires_capture", amount: 15000, capturable: 15000, failure: "declined" }),
  });
  const declinedResult = await performHigherPriceIncrease({ originalCents: 15000, revisedCents: 15750, support: "available" }, declined.ports);
  assert.equal(declinedResult.status, "authorization_failed");
  assert.equal(declined.calls.includes("complete"), false);
  assert.equal(declined.calls.includes("checkout"), true);

  const authentication = ports({
    increment: async () => ({ status: "requires_capture", amount: 15000, capturable: 15000, failure: "authentication_required" }),
  });
  const authenticationResult = await performHigherPriceIncrease({ originalCents: 15000, revisedCents: 15750, support: "available" }, authentication.ports);
  assert.equal(authenticationResult.status, "authentication_required");
  assert.equal(authentication.calls.at(-2), "checkout");
});

test("a changed or failed hold does not assign the driver or start a second checkout", async () => {
  const changed = ports({
    increment: async () => ({ status: "requires_action", amount: 15000, capturable: 0, failure: "authentication_required" }),
  });
  const changedResult = await performHigherPriceIncrease({ originalCents: 15000, revisedCents: 15750, support: "available" }, changed.ports);
  assert.equal(changedResult.checkout, false);
  assert.equal(changed.calls.includes("checkout"), false);
  assert.equal(changed.calls.includes("complete"), false);

  const incomplete = ports({
    complete: async () => ({ ok: false, reason: "The booking could not be updated." }),
  });
  const incompleteResult = await performHigherPriceIncrease({ originalCents: 15000, revisedCents: 15750, support: "available" }, incomplete.ports);
  assert.equal(incompleteResult.status, "authorization_failed");
  assert.equal(incomplete.calls.includes("checkout"), false);
});

test("a second or overlapping replacement stops before Stripe is called", async () => {
  const duplicate = ports({
    reserve: async () => ({ ok: false, reason: "a replacement authorization is already open" }),
  });
  const result = await performHigherPriceIncrease({ originalCents: 15000, revisedCents: 15750, support: "available" }, duplicate.ports);
  assert.equal(result.status, "authorization_failed");
  assert.equal(result.detail, "a replacement authorization is already open");
  assert.equal(duplicate.calls.includes("increment"), false);
  assert.equal(duplicate.calls.includes("checkout"), false);
  assert.match(replacementPaymentStatusLabel("existing_authorization_reused"), /Existing authorization reused/);
  assert.match(replacementPaymentStatusLabel("lower_total_approved"), /Lower total approved/);
});

test("the migration keeps one approval per revised total and capture uses the revised amount", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0154_replacement_capture_and_approval.sql", import.meta.url), "utf8");
  const capture = readFileSync(new URL("./capture.ts", import.meta.url), "utf8");
  assert.match(sql, /constraint replacement_customer_approvals_total unique \(job_id, revised_total_cents\)/);
  assert.equal(sql.includes("a lower total waits until capture can charge that total"), false);
  assert.match(sql, /status in \('awaiting_authorization', 'attached', 'increasing'\)/);
  assert.match(sql, /function public\.replacement_capture_approval_ready\(\)/);
  assert.equal(sql.includes("amount_to_capture"), false);
  assert.match(capture, /amount_to_capture: amountToCapture/);
  assert.match(capture, /capture:\$\{row\.payment_intent_id\}:full/);
});
