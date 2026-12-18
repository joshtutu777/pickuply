import assert from "node:assert/strict";
import test from "node:test";
import { nextPollDelay, pollInterval, realtimeEqualityFilter } from "./poll-backoff";

test("a healthy screen keeps its interval and a failed screen backs off", () => {
  assert.equal(nextPollDelay(4_000, 0), 4_000);
  assert.equal(nextPollDelay(4_000, 1), 15_000);
  assert.equal(nextPollDelay(4_000, 2), 30_000);
  assert.equal(nextPollDelay(4_000, 5), 30_000);
  assert.equal(nextPollDelay(45_000, 1), 45_000);
});

test("a connected screen polls less often and a filter only accepts that user's id", () => {
  assert.equal(pollInterval(true, 30_000, 4_000), 30_000);
  assert.equal(pollInterval(false, 30_000, 4_000), 4_000);
  const userId = "9f78d651-0000-4000-8000-000000000001";
  assert.equal(realtimeEqualityFilter("profile_id", userId), `profile_id=eq.${userId}`);
  assert.equal(realtimeEqualityFilter("profile_id", "other-person"), null);
  assert.equal(realtimeEqualityFilter("id;drop", userId), null);
});
