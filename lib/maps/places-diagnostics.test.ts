import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyPlacesFailure,
  createPlacesFailureLogger,
  placesFailure,
  PLACES_LOG_WINDOW_MS,
  type PlacesFailure,
} from "./places-diagnostics";

function googleError(status: string, message: string, reason?: string) {
  return {
    error: {
      status,
      message,
      details: reason ? [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason }] : undefined,
    },
  };
}

test("Google failures map to a category", () => {
  const cases: [number, unknown, string][] = [
    [400, googleError("INVALID_ARGUMENT", "API key not valid. Please pass a valid API key.", "API_KEY_INVALID"), "invalid_key"],
    [400, googleError("INVALID_ARGUMENT", "API key not valid."), "invalid_key"],
    [401, googleError("UNAUTHENTICATED", "nope"), "invalid_key"],
    [403, googleError("PERMISSION_DENIED", "The caller does not have permission"), "permission_denied"],
    [403, googleError("PERMISSION_DENIED", "Requests to this API are blocked.", "API_KEY_SERVICE_BLOCKED"), "key_restricted"],
    [403, googleError("PERMISSION_DENIED", "Requests from referer <empty> are blocked.", "API_KEY_HTTP_REFERRER_BLOCKED"), "key_restricted"],
    [403, googleError("PERMISSION_DENIED", "blocked", "API_KEY_IP_ADDRESS_BLOCKED"), "key_restricted"],
    [403, googleError("PERMISSION_DENIED", "Places API (New) has not been used in project 1 before or it is disabled.", "SERVICE_DISABLED"), "api_disabled"],
    [403, googleError("PERMISSION_DENIED", "This API method requires billing to be enabled.", "BILLING_DISABLED"), "billing"],
    [403, googleError("PERMISSION_DENIED", "You must enable Billing on the Google Cloud Project", "ACCESS_DENIED"), "billing"],
    [429, null, "quota"],
    [403, googleError("RESOURCE_EXHAUSTED", "Quota exceeded", "RATE_LIMIT_EXCEEDED"), "quota"],
    [400, googleError("INVALID_ARGUMENT", "The provided Place ID: abc is not valid."), "invalid_request"],
    [404, googleError("NOT_FOUND", "gone"), "not_found"],
    [503, googleError("UNAVAILABLE", "later"), "server"],
    [502, null, "server"],
    [409, "not an object", "unknown"],
    [400, { error: { status: 5, message: {}, details: "x" } }, "invalid_request"],
  ];
  for (const [status, body, expected] of cases) {
    assert.equal(classifyPlacesFailure("autocomplete", status, body).category, expected, JSON.stringify(body));
  }
});

test("a log line holds only allowlisted fields", () => {
  const lines: string[] = [];
  const log = createPlacesFailureLogger((line) => lines.push(line));
  const secret = "AIzaFAKEKEY 206 Washington St ChIJplaceid 2de4e680-59ef-4145-929c-d1e23b709df4";
  log(classifyPlacesFailure("details", 400, {
    error: { status: "INVALID_ARGUMENT", message: secret, details: [{ reason: "API_KEY_INVALID", metadata: { key: secret } }] },
  }), 0);
  assert.deepEqual(JSON.parse(lines[0]), {
    scope: "google_places",
    operation: "details",
    category: "invalid_key",
    httpStatus: 400,
    googleStatus: "INVALID_ARGUMENT",
    reason: "API_KEY_INVALID",
  });

  log(classifyPlacesFailure("details", 400, googleError(secret, secret, secret)), 0);
  log({ operation: secret, category: secret, httpStatus: secret, googleStatus: secret, reason: secret, query: secret } as unknown as PlacesFailure, 0);
  assert.equal(JSON.parse(lines[1]).googleStatus, "OTHER");
  assert.equal(JSON.parse(lines[1]).reason, "OTHER");
  assert.deepEqual(JSON.parse(lines[2]), {
    scope: "google_places", operation: "unknown", category: "unknown", httpStatus: null, googleStatus: "OTHER", reason: "OTHER",
  });
  for (const line of lines) assert.doesNotMatch(line, /AIza|Washington|ChIJ|2de4e680/);
});

test("identical failures are throttled and counted", () => {
  const lines: string[] = [];
  const log = createPlacesFailureLogger((line) => lines.push(line));
  const failure = placesFailure("autocomplete", "missing_key");
  log(failure, 1000);
  log(failure, 2000);
  log(failure, 3000);
  assert.equal(lines.length, 1);
  log(placesFailure("details", "missing_key"), 3000);
  log(placesFailure("autocomplete", "network"), 3000);
  assert.equal(lines.length, 3);
  log(failure, 1000 + PLACES_LOG_WINDOW_MS);
  assert.equal(lines.length, 4);
  assert.equal(JSON.parse(lines[3]).suppressed, 2);
});

test("a broken log writer does not throw", () => {
  const log = createPlacesFailureLogger(() => {
    throw new Error("closed");
  });
  assert.doesNotThrow(() => log(placesFailure("details", "network")));
});
