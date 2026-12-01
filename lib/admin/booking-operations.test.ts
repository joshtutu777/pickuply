import assert from "node:assert/strict";
import test from "node:test";
import { addressArea, emergencyDispatchMessage } from "./booking-operations";

test("a street address becomes a city and ZIP area", () => {
  assert.deepEqual(addressArea("4010 Millbrook Ct, Suwanee, GA 30024"), { zip: "30024", area: "Suwanee, 30024" });
});

test("an emergency text uses areas and leaves out the street address", () => {
  const message = emergencyDispatchMessage({
    pickupArea: "Suwanee, 30024",
    dropoffArea: "Canton, 30114",
    description: "dining set",
    offerDollars: "$120",
    pickupTime: "as soon as you can",
  });
  assert.match(message, /Suwanee, 30024/);
  assert.equal(message.includes("Millbrook"), false);
  assert.match(message, /exact address is sent only after you are assigned/);
});
