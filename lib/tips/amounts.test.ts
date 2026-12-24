import assert from "node:assert/strict";
import test from "node:test";
import { suggestedTipCents, tipAmountCents, tipWindowOpen } from "./amounts";

test("suggested tips are $5, $10, $20, and $25", () => {
  assert.deepEqual([...suggestedTipCents], [500, 1000, 2000, 2500]);
});

test("a tip must be from $1 to $200", () => {
  assert.equal(tipAmountCents("1"), 100);
  assert.equal(tipAmountCents("20"), 2000);
  assert.equal(tipAmountCents("200"), 20000);
  assert.equal(tipAmountCents("0.99"), null);
  assert.equal(tipAmountCents("200.01"), null);
  assert.equal(tipAmountCents("abc"), null);
});

test("suggested tip buttons send whole cents", () => {
  assert.equal(tipAmountCents(500), 500);
  assert.equal(tipAmountCents(1000), 1000);
  assert.equal(tipAmountCents(2000), 2000);
  assert.equal(tipAmountCents(2500), 2500);
});

test("the tip window lasts 7 days after delivery confirmation", () => {
  const confirmed = "2026-12-24T00:31:36.576Z";
  assert.equal(tipWindowOpen(confirmed, Date.parse("2026-12-30T00:31:36.576Z")), true);
  assert.equal(tipWindowOpen(confirmed, Date.parse("2026-12-31T00:31:36.577Z")), false);
  assert.equal(tipWindowOpen(null), false);
});
