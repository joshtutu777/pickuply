import assert from "node:assert/strict";
import test from "node:test";
import { isTipMetadata, tipCheckoutMatches, tipCheckoutParams } from "./tip-checkout";

test("tip checkout charges the tip only and returns to the booking", () => {
  const params = tipCheckoutParams({
    tipId: "tip-1",
    jobId: "job-1",
    driverId: "driver-1",
    customerId: "customer-1",
    amountCents: 2000,
    expiresAt: 1_800_000_000,
    origin: "https://pickuplyapp.com",
    customerEmail: "customer@example.com",
  });
  assert.equal(params.payment_intent_data.capture_method, "automatic");
  assert.equal(params.line_items[0]?.price_data.unit_amount, 2000);
  assert.equal(params.line_items[0]?.price_data.product_data.name, "Driver tip");
  assert.equal(params.metadata.purpose, "tip");
  assert.equal(params.success_url, "https://pickuplyapp.com/jobs/job-1?tip=return");
  assert.equal(params.customer_email, "customer@example.com");
  assert.equal(isTipMetadata(params.metadata), true);
  assert.equal(isTipMetadata({ purpose: "booking", tip_id: "tip-1" }), false);
});

test("a paid Checkout session must match the saved tip before it is credited", () => {
  const expected = {
    tipId: "tip-1",
    jobId: "job-1",
    customerId: "customer-1",
    driverId: "driver-1",
    amountCents: 1000,
    livemode: false,
  };
  const metadata = {
    purpose: "tip",
    tip_id: "tip-1",
    job_id: "job-1",
    customer_id: "customer-1",
    driver_id: "driver-1",
  };
  assert.equal(tipCheckoutMatches({ metadata, amountCents: 1000, livemode: false, expected }), true);
  assert.equal(tipCheckoutMatches({ metadata, amountCents: 5175, livemode: false, expected }), false);
  assert.equal(
    tipCheckoutMatches({
      metadata: { ...metadata, customer_id: "someone-else" },
      amountCents: 1000,
      livemode: false,
      expected,
    }),
    false,
  );
  assert.equal(
    tipCheckoutMatches({
      metadata: { ...metadata, driver_id: "other-driver" },
      amountCents: 1000,
      livemode: false,
      expected,
    }),
    false,
  );
});
