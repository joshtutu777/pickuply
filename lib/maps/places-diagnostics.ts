import { googleQuotaExceeded } from "./autocomplete";

/**
 * Safe diagnostics for failed Google Places calls.
 * Every logged value comes from a fixed list or is a number. Google's message is
 * read only to choose a category and is never written to the log.
 */

export const PLACES_LOG_WINDOW_MS = 5 * 60_000;

const operations = ["autocomplete", "details"] as const;
export type PlacesOperation = (typeof operations)[number];

const categories = [
  "missing_key",
  "invalid_key",
  "key_restricted",
  "api_disabled",
  "billing",
  "permission_denied",
  "quota",
  "invalid_request",
  "not_found",
  "network",
  "server",
  "unknown",
] as const;
export type PlacesFailureCategory = (typeof categories)[number];

const googleStatuses = new Set([
  "CANCELLED",
  "UNKNOWN",
  "INVALID_ARGUMENT",
  "DEADLINE_EXCEEDED",
  "NOT_FOUND",
  "ALREADY_EXISTS",
  "PERMISSION_DENIED",
  "UNAUTHENTICATED",
  "RESOURCE_EXHAUSTED",
  "FAILED_PRECONDITION",
  "ABORTED",
  "OUT_OF_RANGE",
  "UNIMPLEMENTED",
  "INTERNAL",
  "UNAVAILABLE",
  "DATA_LOSS",
]);

/** google.rpc.ErrorInfo reasons and the category each one means. */
const reasonCategories = new Map<string, PlacesFailureCategory>([
  ["API_KEY_INVALID", "invalid_key"],
  ["API_KEY_EXPIRED", "invalid_key"],
  ["CREDENTIALS_MISSING", "invalid_key"],
  ["API_KEY_SERVICE_BLOCKED", "key_restricted"],
  ["API_KEY_HTTP_REFERRER_BLOCKED", "key_restricted"],
  ["API_KEY_IP_ADDRESS_BLOCKED", "key_restricted"],
  ["API_KEY_ANDROID_APP_BLOCKED", "key_restricted"],
  ["API_KEY_IOS_APP_BLOCKED", "key_restricted"],
  ["SERVICE_DISABLED", "api_disabled"],
  ["BILLING_DISABLED", "billing"],
  ["RATE_LIMIT_EXCEEDED", "quota"],
  ["RESOURCE_QUOTA_EXCEEDED", "quota"],
  ["ACCESS_DENIED", "permission_denied"],
  ["CONSUMER_INVALID", "permission_denied"],
  ["CONSUMER_SUSPENDED", "permission_denied"],
  ["USER_PROJECT_DENIED", "permission_denied"],
  ["IAM_PERMISSION_DENIED", "permission_denied"],
]);

export type PlacesFailure = {
  operation: PlacesOperation;
  category: PlacesFailureCategory;
  httpStatus: number | null;
  googleStatus: string | null;
  reason: string | null;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function errorReason(details: unknown): string {
  if (!Array.isArray(details)) return "";
  for (const detail of details) {
    const reason = text(record(detail).reason);
    if (reason) return reason;
  }
  return "";
}

function categoryFromMessage(message: string): PlacesFailureCategory | null {
  if (/billing/.test(message)) return "billing";
  if (/api key (not valid|expired|is invalid)|invalid api key|missing required authentication/.test(message)) {
    return "invalid_key";
  }
  if (/has not been used in project|it is disabled|not activated|legacy api/.test(message)) return "api_disabled";
  if (/are blocked|referer|referrer|ip address restriction|not authorized to use this api/.test(message)) {
    return "key_restricted";
  }
  return null;
}

function categoryFromStatus(httpStatus: number, status: string): PlacesFailureCategory {
  if (httpStatus >= 500 || ["INTERNAL", "UNAVAILABLE", "DEADLINE_EXCEEDED", "DATA_LOSS"].includes(status)) return "server";
  if (httpStatus === 401 || status === "UNAUTHENTICATED") return "invalid_key";
  if (httpStatus === 403 || status === "PERMISSION_DENIED") return "permission_denied";
  if (httpStatus === 404 || status === "NOT_FOUND") return "not_found";
  if (httpStatus === 400 || status === "INVALID_ARGUMENT") return "invalid_request";
  return "unknown";
}

/** Reduces a failed Google response to allowlisted values. */
export function classifyPlacesFailure(operation: PlacesOperation, httpStatus: number, body: unknown): PlacesFailure {
  const error = record(record(body).error);
  const status = text(error.status);
  const message = text(error.message);
  const reason = errorReason(error.details);

  const fromReason = reasonCategories.get(reason);
  const fromMessage = categoryFromMessage(message.toLowerCase());
  let category: PlacesFailureCategory;
  if (googleQuotaExceeded(httpStatus, { error: { status, message } })) category = "quota";
  else if (fromReason && fromReason !== "permission_denied") category = fromReason;
  else category = fromMessage ?? fromReason ?? categoryFromStatus(httpStatus, status);

  return {
    operation,
    category,
    httpStatus,
    googleStatus: status || null,
    reason: reason || null,
  };
}

/** A failure with no Google response, such as a missing key or a network error. */
export function placesFailure(
  operation: PlacesOperation,
  category: PlacesFailureCategory,
  httpStatus: number | null = null,
): PlacesFailure {
  return { operation, category, httpStatus, googleStatus: null, reason: null };
}

function allow(value: string | null, known: boolean): string | null {
  if (value == null) return null;
  return known ? value : "OTHER";
}

/** Rebuilds the entry field by field, so nothing outside the allowlists can reach the log. */
function safeEntry(failure: PlacesFailure) {
  const status = failure.httpStatus;
  return {
    scope: "google_places",
    operation: operations.includes(failure.operation) ? failure.operation : "unknown",
    category: categories.includes(failure.category) ? failure.category : "unknown",
    httpStatus: typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
    googleStatus: allow(failure.googleStatus, googleStatuses.has(failure.googleStatus ?? "")),
    reason: allow(failure.reason, reasonCategories.has(failure.reason ?? "")),
  };
}

/**
 * Writes one JSON line per failure. The same failure is written at most once per window;
 * the next line reports how many repeats were held back.
 */
export function createPlacesFailureLogger(
  write: (line: string) => void = (line) => console.error(line),
  windowMs = PLACES_LOG_WINDOW_MS,
) {
  const recent = new Map<string, { loggedAt: number; suppressed: number }>();
  return (failure: PlacesFailure, now = Date.now()): void => {
    try {
      const entry = safeEntry(failure);
      const id = JSON.stringify(entry);
      const seen = recent.get(id);
      if (seen && now - seen.loggedAt < windowMs) {
        seen.suppressed += 1;
        return;
      }
      recent.set(id, { loggedAt: now, suppressed: 0 });
      write(JSON.stringify(seen?.suppressed ? { ...entry, suppressed: seen.suppressed } : entry));
    } catch {
      // Logging must never change the search result.
    }
  };
}

export const logPlacesFailure = createPlacesFailureLogger();
