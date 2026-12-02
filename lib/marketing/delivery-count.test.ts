import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  countsAsNewDelivery,
  deliveriesCountedThrough,
  deliveryCountLabel,
  deliveryTotal,
  verifiedDeliveryBaseline,
  type DeliveryCountRow,
} from "./delivery-count";

const counted: DeliveryCountRow = {
  status: "completed",
  isTest: false,
  paymentStatus: "captured",
  capturedAt: deliveriesCountedThrough,
};

test("the public total starts at the verified historical count", () => {
  assert.equal(verifiedDeliveryBaseline, 120);
  assert.equal(deliveryTotal(0), 120);
  assert.equal(deliveryCountLabel(120), "120+");
});

test("a later genuine completion raises the count by one", () => {
  const added: DeliveryCountRow = { ...counted, capturedAt: "2026-12-02T01:39:07.399Z" };
  assert.equal(countsAsNewDelivery(added), true);
  assert.equal(deliveryTotal(1), 121);
  assert.equal(deliveryCountLabel(121), "121+");
});

test("a delivery already inside the starting count is not added again", () => {
  assert.equal(countsAsNewDelivery(counted), false);
  assert.equal(countsAsNewDelivery({ ...counted, capturedAt: "2026-12-02T01:39:07.398996+00:00" }), false);
  assert.equal(countsAsNewDelivery({ ...counted, capturedAt: "2026-12-01T18:00:00.000Z" }), false);
});

test("test, cancelled, and unfinished bookings stay out", () => {
  assert.equal(countsAsNewDelivery({ ...counted, capturedAt: "2026-12-03T00:00:00.000Z", isTest: true }), false);
  assert.equal(countsAsNewDelivery({ ...counted, capturedAt: "2026-12-03T00:00:00.000Z", status: "cancelled" }), false);
  assert.equal(countsAsNewDelivery({ ...counted, capturedAt: "2026-12-03T00:00:00.000Z", status: "delivered" }), false);
  assert.equal(countsAsNewDelivery({ ...counted, capturedAt: "2026-12-03T00:00:00.000Z", paymentStatus: "authorized" }), false);
  assert.equal(countsAsNewDelivery({ ...counted, capturedAt: null }), false);
});

test("a bad extra count does not lower the starting total", () => {
  assert.equal(deliveryTotal(-1), 120);
  assert.equal(deliveryTotal(1.5), 120);
});

test("the count sits under the homepage booking button", () => {
  const landing = readFileSync(new URL("../../components/landing/landing-page.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../../app/page.tsx", import.meta.url), "utf8");
  const button = landing.indexOf("Post a pickup");
  const proof = landing.indexOf("{proof}");
  const card = landing.indexOf("Your card is charged only after delivery.");
  assert.ok(button > -1 && proof > button && card > proof);
  assert.match(page, /HomeDeliveryCount/);
  assert.match(landing, /Post a pickup/);
  assert.match(landing, /Drive with us/);
});
