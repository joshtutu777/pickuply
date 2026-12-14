import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookingFunnel } from "./booking-funnel";

test("existing request records fill the steps an admin can already see", () => {
  const steps = bookingFunnel({
    requestCreated: "2026-12-11T18:21:21.000Z",
    firstOffer: "2026-12-11T18:37:19.000Z",
    offerViewed: "2026-12-12T00:17:33.000Z",
    driverSelected: "2026-12-12T00:17:59.000Z",
    paymentWindowExpired: "2026-12-12T02:20:01.000Z",
    checkoutStarted: false,
    paymentAuthorized: false,
    deliveryCompleted: false,
    events: [],
  });
  const done = Object.fromEntries(steps.map((step) => [step.id, step.done]));
  assert.equal(done.request_created, true);
  assert.equal(done.first_offer, true);
  assert.equal(done.offer_viewed, true);
  assert.equal(done.driver_selected, true);
  assert.equal(done.payment_window_expired, true);
  assert.equal(done.checkout_clicked, false);
  assert.equal(done.payment_authorized, false);
  assert.equal(done.delivery_completed, false);
});

test("a recorded checkout failure shows even when no Stripe session exists", () => {
  const steps = bookingFunnel({
    requestCreated: "2026-12-13T18:31:24.000Z",
    checkoutStarted: false,
    events: [{ event: "checkout_failed", at: "2026-12-13T18:40:00.000Z" }],
  });
  const failed = steps.find((step) => step.id === "checkout_failed");
  assert.equal(failed?.done, true);
  assert.equal(failed?.at, "2026-12-13T18:40:00.000Z");
});

test("a closed payment window restores quote offers and clears the saved price", () => {
  const sql = readFileSync("supabase/migrations/0170_booking_conversion.sql", "utf8");
  const guard = readFileSync("supabase/migrations/0171_release_clears_price.sql", "utf8");
  assert.equal(sql.includes("pricing_method is distinct from 'quote'"), false);
  assert.match(sql, /price_cents = null/);
  assert.match(sql, /offers\.status = 'chosen'/);
  assert.match(sql, /offers\.status = 'declined'/);
  assert.match(sql, /expires_at is null or offers\.expires_at > now\(\)/);
  assert.equal(sql.includes("status = 'withdrawn'"), false);
  assert.match(guard, /pickuply\.system_release/);
  assert.match(guard, /new\.price_cents is null/);
  assert.match(guard, /new\.service_fee_cents is null/);
  const claim = readFileSync("supabase/migrations/0172_payment_reminder_claim.sql", "utf8");
  assert.match(claim, /settings\.sms_enabled into platform_sms/);
  assert.equal(claim.includes("select sms_enabled into platform_sms from public.platform_settings where id = 1;"), true);
});
