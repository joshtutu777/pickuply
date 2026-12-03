import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  checkoutAttemptDecision,
  checkoutClaimWindowMs,
  checkoutFailureKind,
  checkoutFailureRecord,
  paymentWindowOpen,
  replacementCheckoutParams,
  safeCheckoutDetail,
  standardCheckoutParams,
} from "./checkout-session";

const jobId = "5821b33d-fd4a-4753-8c08-e2a88e58ea04";
const now = Date.parse("2026-12-02T16:40:00.000Z");

function standardPayload() {
  return standardCheckoutParams({
    jobId,
    driverId: "f2aff95a-f66d-4896-8fa5-5022ad901338",
    attempt: 8,
    amountCents: 10500,
    offerCents: 10000,
    processingCents: 500,
    expiresAt: Math.floor(now / 1000) + 31 * 60,
    origin: "https://pickuplyapp.com",
    customerEmail: "customer@example.com",
  });
}

test("the installed Stripe checkout type allows the field, and ordinary checkout does not send it", () => {
  const version = readFileSync(new URL("../../node_modules/stripe/VERSION", import.meta.url), "utf8").trim();
  const api = readFileSync(new URL("../../node_modules/stripe/esm/apiVersion.js", import.meta.url), "utf8");
  const types = readFileSync(new URL("../../node_modules/stripe/esm/resources/Checkout/Sessions.d.ts", import.meta.url), "utf8");
  assert.equal(version, "23.0.0");
  assert.match(api, /2026-09-30\.endive/);
  assert.match(types, /request_incremental_authorization\?: Card\.RequestIncrementalAuthorization/);
  assert.match(types, /type RequestIncrementalAuthorization = 'if_available' \| 'never'/);
  const payload = standardPayload();
  assert.equal(JSON.stringify(payload).includes("request_incremental_authorization"), false);
  assert.equal(JSON.stringify(payload).includes("payment_method_options"), false);
  assert.equal(payload.payment_intent_data.capture_method, "manual");
  assert.equal(payload.payment_intent_data.metadata.job_id, jobId);
  assert.equal(payload.metadata.attempt, "8");
  assert.equal(payload.customer_email, "customer@example.com");
  assert.equal(payload.line_items[0]?.price_data.unit_amount, 10000);
  assert.equal(payload.line_items[1]?.price_data.unit_amount, 500);
  assert.equal(payload.success_url, `https://pickuplyapp.com/jobs/${jobId}?paid=return`);
});

test("a higher-price replacement checkout is a new manual authorization without the rejected card feature", () => {
  const payload = replacementCheckoutParams({
    requestId: "request-1",
    jobId,
    amountCents: 15750,
    offerCents: 15000,
    processingCents: 750,
    expiresAt: Math.floor(now / 1000) + 30 * 60,
    origin: "https://pickuplyapp.com",
  });
  assert.equal(JSON.stringify(payload).includes("request_incremental_authorization"), false);
  assert.equal(payload.payment_intent_data.capture_method, "manual");
  assert.equal(payload.metadata.purpose, "replacement_authorization");
  assert.equal(payload.metadata.replacement_request_id, "request-1");
  const runner = readFileSync(new URL("./replacement-runner.ts", import.meta.url), "utf8");
  const operations = readFileSync(new URL("../../app/admin/requests/operations-actions.ts", import.meta.url), "utf8");
  assert.match(runner, /replacementCheckoutParams/);
  assert.equal(runner.includes("request_incremental_authorization"), false);
  assert.match(operations, /paymentIntents\.incrementAuthorization/);
  assert.match(operations, /performHigherPriceIncrease/);
});

test("checkout failure logging keeps the Stripe error and drops secrets", () => {
  const record = checkoutFailureRecord({
    jobId,
    attempt: 7,
    operation: "create_session",
    at: "2026-12-02T16:36:53.926Z",
    error: {
      type: "StripeInvalidRequestError",
      code: "payment_intent_invalid_parameter",
      statusCode: 400,
      requestId: "req_test",
      message: "This account is not eligible for the requested card features.",
    },
  });
  assert.equal(record.scope, "checkout");
  assert.equal(record.kind, "validation");
  assert.equal(checkoutFailureKind("StripeCardError"), "decline");
  assert.equal(checkoutFailureKind("StripeConnectionError"), "network");
  assert.equal(checkoutFailureKind("Error"), "application");
  assert.equal(record.code, "payment_intent_invalid_parameter");
  assert.equal(record.statusCode, 400);
  assert.equal(record.requestId, "req_test");
  assert.match(record.detail ?? "", /not eligible/);
  assert.equal(safeCheckoutDetail("refused sk_live_secret"), null);
  assert.equal(safeCheckoutDetail("card 4242424242424242"), null);
  assert.equal(safeCheckoutDetail("write customer@example.com"), null);
  const actions = readFileSync(new URL("../../app/jobs/pay/actions.ts", import.meta.url), "utf8");
  assert.match(actions, /logCheckoutFailure/);
  assert.match(actions, /idempotencyKey: `checkout:\$\{jobId\}:\$\{row\.attempt\}`/);
  assert.match(actions, /release_checkout_claim/);
  assert.match(actions, /The card checkout could not be started\./);
});

test("a saved session is resumed, a fresh tap is shared, and a later tap starts a new attempt", () => {
  assert.equal(checkoutAttemptDecision({ attempt: 7, sessionId: "cs_test", updatedAtMs: now, nowMs: now }), "resume");
  assert.equal(
    checkoutAttemptDecision({ attempt: 7, sessionId: null, updatedAtMs: now - 2_000, nowMs: now }),
    "reuse",
  );
  assert.equal(
    checkoutAttemptDecision({ attempt: 7, sessionId: null, updatedAtMs: now - checkoutClaimWindowMs, nowMs: now }),
    "start",
  );
  assert.equal(checkoutAttemptDecision({ attempt: 0, sessionId: null, updatedAtMs: null, nowMs: now }), "start");
  const claim = readFileSync(new URL("../../supabase/migrations/0160_checkout_claim.sql", import.meta.url), "utf8");
  const panel = readFileSync(new URL("../../components/request/pay-panel.tsx", import.meta.url), "utf8");
  assert.match(claim, /interval '15 seconds'/);
  assert.match(claim, /checkout_session_id is not null/);
  assert.match(claim, /release_checkout_claim/);
  assert.match(panel, /started\.current/);
  assert.match(panel, /disabled=\{starting\}/);
  assert.match(panel, /Starting secure checkout\.\.\./);
  assert.match(panel, /setStarting\(false\)/);
});

test("a future payment deadline stays open and the expiration query only selects an earlier deadline", () => {
  const deadline = "2026-12-02T20:32:00.000Z";
  assert.equal(paymentWindowOpen(deadline, Date.parse("2026-12-02T18:32:00.000Z")), true);
  assert.equal(paymentWindowOpen(deadline, Date.parse("2026-12-02T20:32:00.000Z")), false);
  assert.equal(paymentWindowOpen(null, now), false);
  const overdue = readFileSync(new URL("../../supabase/migrations/0025_payout_delay_disputes.sql", import.meta.url), "utf8");
  const release = readFileSync(new URL("../../supabase/migrations/0021_checkout.sql", import.meta.url), "utf8");
  assert.match(overdue, /jobs\.payment_due_at < now\(\)/);
  assert.match(release, /job_row\.payment_due_at >= now\(\) then/);
  const payout = readFileSync(new URL("./payout-hold.ts", import.meta.url), "utf8");
  const messages = readFileSync(new URL("../notifications/message-sms.ts", import.meta.url), "utf8");
  const reminders = readFileSync(new URL("../notifications/reminders.ts", import.meta.url), "utf8");
  const texts = readFileSync(new URL("../notifications/transactional.ts", import.meta.url), "utf8");
  assert.match(payout, /earningsTransferSentence/);
  assert.match(messages, /messageWindowMs/);
  assert.match(reminders, /planUnreadReminder/);
  assert.match(texts, /planRecipientText/);
});
