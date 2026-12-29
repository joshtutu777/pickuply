export const AUTOCOMPLETE_MIN_CHARS = 3;
export const AUTOCOMPLETE_DEBOUNCE_MS = 450;
export const AUTOCOMPLETE_MAX_CHARS = 80;

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Trims and caps a street search so one paste cannot become a long Places query. */
export function normalizeAutocompleteQuery(value: string): string {
  return value.trim().replace(/\s+/g, " ").slice(0, AUTOCOMPLETE_MAX_CHARS);
}

export function shouldSearchAutocomplete(value: string): boolean {
  return normalizeAutocompleteQuery(value).length >= AUTOCOMPLETE_MIN_CHARS;
}

export function isAutocompleteSession(value: string): boolean {
  return uuidPattern.test(value);
}

/** Optional `&near=` hint for /api/places/suggest. Empty unless the hint is a 5-digit ZIP. */
export function hintParam(hintZip: string | null | undefined): string {
  const zip = hintZip?.trim() ?? "";
  return /^\d{5}$/.test(zip) ? `&near=${zip}` : "";
}

type GoogleErrorBody = {
  error?: { status?: string; message?: string; code?: number };
};

/** True when Google refused the call because a quota or rate limit is used up. */
export function googleQuotaExceeded(status: number, body: unknown): boolean {
  if (status === 429) return true;
  const error = (body as GoogleErrorBody | null)?.error;
  const statusText = error?.status ?? "";
  const message = (error?.message ?? "").toLowerCase();
  return (
    statusText === "RESOURCE_EXHAUSTED" ||
    message.includes("quota") ||
    message.includes("rate limit") ||
    message.includes("resource exhausted")
  );
}

function losAngelesDay(now: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(now));
}

/** Google daily Places quotas reset at midnight Pacific Time. */
export function nextLosAngelesMidnight(now = Date.now()): number {
  const day = losAngelesDay(now);
  let next = now + 60_000;
  while (losAngelesDay(next) === day) next += 60_000;
  return next;
}
