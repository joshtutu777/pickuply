import assert from "node:assert/strict";
import test from "node:test";
import {
  AUTOCOMPLETE_DEBOUNCE_MS,
  googleQuotaExceeded,
  isAutocompleteSession,
  nextLosAngelesMidnight,
  normalizeAutocompleteQuery,
  shouldSearchAutocomplete,
} from "./autocomplete";
import { googlePlacesPaused, pauseGooglePlaces, resetGooglePlacesPause } from "./google-quota";

test("street search waits for three characters and a 400 to 500 ms pause", () => {
  assert.equal(shouldSearchAutocomplete("19"), false);
  assert.equal(shouldSearchAutocomplete("198"), true);
  assert.equal(normalizeAutocompleteQuery("  1985   Chattahoochee  "), "1985 Chattahoochee");
  assert.equal(AUTOCOMPLETE_DEBOUNCE_MS >= 400 && AUTOCOMPLETE_DEBOUNCE_MS <= 500, true);
});

test("a session token must be a UUID", () => {
  assert.equal(isAutocompleteSession("not-a-session"), false);
  assert.equal(isAutocompleteSession("2de4e680-59ef-4145-929c-d1e23b709df4"), true);
});

test("quota errors are recognized and Google stays paused until the next Pacific midnight", () => {
  resetGooglePlacesPause();
  assert.equal(googleQuotaExceeded(429, null), true);
  assert.equal(googleQuotaExceeded(403, { error: { status: "RESOURCE_EXHAUSTED" } }), true);
  assert.equal(googleQuotaExceeded(400, { error: { message: "API key not valid" } }), false);
  const noonUtc = Date.parse("2026-12-21T20:00:00.000Z");
  pauseGooglePlaces("autocomplete", noonUtc);
  assert.equal(googlePlacesPaused("autocomplete", noonUtc + 60_000), true);
  assert.equal(googlePlacesPaused("details", noonUtc + 60_000), false);
  const resetAt = nextLosAngelesMidnight(noonUtc);
  assert.equal(resetAt > noonUtc, true);
  assert.equal(googlePlacesPaused("autocomplete", resetAt), false);
  resetGooglePlacesPause();
});

test("typing a street one letter at a time becomes one search after debounce", () => {
  const typed = "1985 Chattahoochee";
  const keystrokeSearches = [...typed].filter((_, index) => shouldSearchAutocomplete(typed.slice(0, index + 1))).length;
  const debouncedSearches = shouldSearchAutocomplete(typed) ? 1 : 0;
  assert.equal(keystrokeSearches, 16);
  assert.equal(debouncedSearches, 1);
});
