// Home ZIP checks for driver signup. The database makes the final decision.

export type HomeZipRow = {
  zip: string;
  city: string;
  stateCode: string;
  recruiting: boolean;
};

export type HomeZipResult =
  | { kind: "empty" }
  | { kind: "checking" }
  | { kind: "ok"; zip: string; city: string; stateCode: string }
  | { kind: "incomplete" | "invalid" | "unsupported" | "closed" | "failed"; message: string };

export const HOME_ZIP_MESSAGES = {
  empty: "Enter your home ZIP code.",
  incomplete: "Your ZIP code needs all 5 digits.",
  invalid: "That isn't a valid ZIP code. Use 5 digits only.",
  unsupported: "Pickuply doesn't serve that ZIP code. Check the number and try again.",
  closed: "Pickuply is not recruiting drivers in that area yet.",
  failed: "We couldn't check that ZIP code. Try again.",
  checking: "We're still checking your ZIP code. Try again in a moment.",
};

/** ZIP+4 is accepted and shortened. Anything else is left as typed so it can be explained. */
export function cleanZip(value: string): string {
  const text = value.trim();
  return /^\d{5}-\d{4}$/.test(text) ? text.slice(0, 5) : text;
}

/** Checks the shape of a ZIP. Returns null when it is ready to look up. */
export function zipShapeProblem(value: string): HomeZipResult | null {
  const zip = cleanZip(value);
  if (!zip) return { kind: "empty" };
  if (!/^\d+$/.test(zip) || zip.length > 5) return { kind: "invalid", message: HOME_ZIP_MESSAGES.invalid };
  if (zip.length < 5) return { kind: "incomplete", message: HOME_ZIP_MESSAGES.incomplete };
  // The Postal Service assigns no ZIP codes below 00501.
  if (zip < "00501") return { kind: "invalid", message: HOME_ZIP_MESSAGES.invalid };
  return null;
}

/** Turns a lookup into a result. `row` is null when the ZIP is not served. */
export function homeZipResult(row: HomeZipRow | null): HomeZipResult {
  if (!row) return { kind: "unsupported", message: HOME_ZIP_MESSAGES.unsupported };
  if (!row.recruiting) return { kind: "closed", message: HOME_ZIP_MESSAGES.closed };
  return { kind: "ok", zip: row.zip, city: row.city, stateCode: row.stateCode };
}

/** The message that stops an application, or null when the home location is ready. */
export function homeLocationError(result: HomeZipResult, place: { line1: string; zip: string }): string | null {
  if (result.kind === "empty") return HOME_ZIP_MESSAGES.empty;
  if (result.kind === "checking") return HOME_ZIP_MESSAGES.checking;
  if (result.kind !== "ok") return result.message;
  if (result.zip !== cleanZip(place.zip)) return HOME_ZIP_MESSAGES.checking;
  if (!place.line1.trim()) return "Enter the street address.";
  return null;
}
