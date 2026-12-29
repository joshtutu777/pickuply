import assert from "node:assert/strict";
import test from "node:test";
import { addressFromComponents, manualAddressError } from "./address";

test("a Duluth house number stays a street, not a city guess", () => {
  const parsed = addressFromComponents(
    [
      { types: ["street_number"], longText: "1985" },
      { types: ["route"], longText: "Chattahoochee Drive" },
      { types: ["locality"], longText: "Duluth" },
      { types: ["administrative_area_level_1"], shortText: "GA", longText: "Georgia" },
      { types: ["postal_code"], longText: "30097" },
    ],
    { latitude: 34.0, longitude: -84.1 },
  );
  assert.equal(parsed?.line1, "1985 Chattahoochee Drive");
  assert.equal(parsed?.city, "Duluth");
  assert.equal(parsed?.zip, "30097");
  assert.equal(parsed?.lat, 34);
});

test("an address without a ZIP is dropped", () => {
  const parsed = addressFromComponents([
    { types: ["administrative_area_level_1"], shortText: "AL" },
  ]);
  assert.equal(parsed, null);
});

test("Dallas, Georgia stays a Georgia address", () => {
  const parsed = addressFromComponents(
    [
      { types: ["street_number"], longText: "100" },
      { types: ["route"], longText: "Main Street" },
      { types: ["locality"], longText: "Dallas" },
      { types: ["administrative_area_level_1"], shortText: "GA", longText: "Georgia" },
      { types: ["postal_code"], longText: "30132" },
    ],
    { latitude: 33.92, longitude: -84.84 },
  );
  assert.equal(parsed?.zip, "30132");
  assert.equal(parsed?.state, "GA");
});

test("a Texas address keeps its ZIP so the market table can decide eligibility", () => {
  const parsed = addressFromComponents([
    { types: ["street_number"], longText: "100" },
    { types: ["route"], longText: "Main Street" },
    { types: ["locality"], longText: "Dallas" },
    { types: ["administrative_area_level_1"], shortText: "TX", longText: "Texas" },
    { types: ["postal_code"], longText: "75201" },
  ]);
  assert.equal(parsed?.zip, "75201");
  assert.equal(parsed?.state, "TX");
});

test("manual entry needs a street, city, and ZIP, and does not require a map match", () => {
  assert.equal(manualAddressError({ line1: "", city: "Duluth", zip: "30097" }), "Enter the street address.");
  assert.equal(manualAddressError({ line1: "1985 Chattahoochee Dr", city: "Duluth", zip: "30097" }), null);
});
