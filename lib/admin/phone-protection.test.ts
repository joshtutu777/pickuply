import assert from "node:assert/strict";
import test from "node:test";
import { parseRemovalInput, phoneProtectionView, removalLengths } from "./phone-protection";

const now = Date.parse("2026-12-29T15:00:00Z");
const valid = { category: "fraud", reason: " Forged insurance ", length: "90" };

test("a removal needs a category, an explanation, and a length", () => {
  assert.deepEqual(parseRemovalInput(valid, now), {
    ok: true,
    category: "fraud",
    reason: "Forged insurance",
    expiresAt: "2027-03-29T15:00:00.000Z",
  });
  assert.equal(parseRemovalInput({ ...valid, category: "" }, now).ok, false);
  assert.equal(parseRemovalInput({ ...valid, category: "missing_documents" }, now).ok, false);
  assert.equal(parseRemovalInput({ ...valid, reason: " " }, now).ok, false);
  assert.equal(parseRemovalInput({ ...valid, length: "" }, now).ok, false);
  assert.equal(parseRemovalInput({ ...valid, length: "5000" }, now).ok, false);
  for (const length of removalLengths) {
    assert.equal(parseRemovalInput({ ...valid, length: length.value }, now).ok, true);
  }
});

test("phone protection states read differently", () => {
  const ready = phoneProtectionView({ state: "ready", active_restrictions: 2, unverifiable_restrictions: 0, blocked_deletions: 0 });
  assert.deepEqual(ready, { banner: null, summary: "configured", details: ["Active phone restrictions: 2"] });

  assert.equal(phoneProtectionView({ state: "missing", unverifiable_restrictions: 0 }).banner, "Phone protection secret is not configured");
  assert.match(phoneProtectionView({ state: "missing", unverifiable_restrictions: 1 }).banner ?? "", /on hold/);

  const mismatch = phoneProtectionView({ state: "mismatch", active_restrictions: 1, unverifiable_restrictions: 1, blocked_deletions: 1 });
  assert.match(mismatch.banner ?? "", /does not match/);
  assert.equal(mismatch.summary, "secret does not match");
  assert.equal(mismatch.details.length, 3);
});

test("the older true/false check still works", () => {
  assert.equal(phoneProtectionView(null, true).summary, "configured");
  assert.equal(phoneProtectionView(null, false).banner, "Phone protection secret is not configured");
  assert.deepEqual(phoneProtectionView(null, null), { banner: null, summary: "not checked", details: [] });
});
