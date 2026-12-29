import { createHash } from "node:crypto";
import type { LegalSection } from "@/components/legal-document";

// The database owns the current Driver Terms version (migration 0192).
// This file only matches that version to the document this app carries.

export const driverTermsUnavailable =
  "The Driver Terms are unavailable right now. Please try again later.";
export const driverTermsChanged =
  "The Driver Terms have changed. Please review them again before accepting.";

/** The current version, as returned by public.current_driver_terms(). */
export type CurrentDriverTerms = {
  version: string;
  contentHash: string;
  /** Accepted versions that still count: the current one, plus earlier ones when updates were non-material. */
  sufficientVersions: string[];
};

export type DriverTermsDocument =
  | { kind: "placeholder"; version: string; title: string; body: string }
  | { kind: "full"; version: string; title: string; effective: string; sections: LegalSection[] };

export type LoadedDriverTerms = {
  current: CurrentDriverTerms;
  /** Null when this app has no document matching the current version. Acceptance is blocked then. */
  document: DriverTermsDocument | null;
};

/** The placeholder in force as driver-terms-v2. Changing this text changes its hash. */
export const placeholderDriverTerms: DriverTermsDocument = {
  kind: "placeholder",
  version: "driver-terms-v2",
  title: "Driver Terms",
  body: "These terms are a development placeholder and are not a finished legal agreement. A driver accepts them by checking the box on Quick Apply. Pickuply does not check that box for anyone.",
};

export function placeholderDescription(version: string, body: string): string {
  return `Version ${version}. ${body}`;
}

/**
 * Whether a full document still has an open item in [square brackets].
 * The database sees only a hash, so this check has to happen in the app.
 * The v2 placeholder is exempt.
 */
export function hasUnresolvedPlaceholders(document: DriverTermsDocument): boolean {
  if (document.kind !== "full") return false;
  const texts = [
    document.title,
    document.effective,
    ...document.sections.flatMap((section) => [section.heading, ...section.paragraphs]),
  ];
  return texts.some((text) => /\[[^\]]*\]/.test(text));
}

/**
 * SHA-256 of the text a driver reads. Pass this to public.publish_driver_terms.
 * Refuses an unfinished document so it cannot be published by mistake.
 */
export function driverTermsContentHash(document: DriverTermsDocument): string {
  if (hasUnresolvedPlaceholders(document)) {
    throw new Error(`Resolve every [bracketed] item in ${document.version} before publishing.`);
  }
  const effective = document.kind === "full" ? document.effective : "";
  const sections =
    document.kind === "full"
      ? document.sections.map((section) => [section.id, section.heading, section.paragraphs])
      : [["placeholder", document.title, [document.body]]];
  const canonical = JSON.stringify([document.version, document.title, effective, sections]);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Reads the rows from current_driver_terms(). Anything unexpected is treated as unavailable. */
export function parseCurrentDriverTerms(rows: unknown): CurrentDriverTerms | null {
  if (!Array.isArray(rows) || rows.length !== 1 || !rows[0] || typeof rows[0] !== "object") return null;
  const row = rows[0] as Record<string, unknown>;
  const { version, content_hash: contentHash, sufficient_versions: sufficientVersions } = row;
  if (!isText(version) || !isText(contentHash)) return null;
  if (!Array.isArray(sufficientVersions) || !sufficientVersions.every(isText)) return null;
  if (!sufficientVersions.includes(version)) return null;
  return { version, contentHash, sufficientVersions };
}

/** The document for the current version, or null when none matches its version and content or it is unfinished. */
export function matchDriverTerms(
  current: CurrentDriverTerms,
  documents: DriverTermsDocument[],
): DriverTermsDocument | null {
  const document = documents.find((candidate) => candidate.version === current.version);
  if (!document) return null;
  if (document.kind === "full" && document.sections.length === 0) return null;
  if (hasUnresolvedPlaceholders(document)) return null;
  return driverTermsContentHash(document) === current.contentHash ? document : null;
}

/** Whether the driver's stored acceptance still counts. */
export function driverTermsSatisfied(
  acceptedVersion: string | null | undefined,
  sufficientVersions: readonly string[],
): boolean {
  return isText(acceptedVersion) && sufficientVersions.includes(acceptedVersion);
}

/** The version a driver may accept now, or null when acceptance is blocked. */
export function acceptableDriverTermsVersion(terms: LoadedDriverTerms | null): string | null {
  return terms?.document ? terms.current.version : null;
}

export type DriverTermsErrorCode = "terms-changed" | "terms-unavailable" | "terms-failed";

/** Checks the version submitted from a page against what can be accepted now. */
export function checkShownDriverTerms(
  shown: unknown,
  terms: LoadedDriverTerms | null,
): { version: string } | { error: DriverTermsErrorCode } {
  const version = acceptableDriverTermsVersion(terms);
  if (!version) return { error: "terms-unavailable" };
  if (shown !== version) return { error: "terms-changed" };
  return { version };
}

export function driverTermsErrorCode(databaseMessage: string): DriverTermsErrorCode {
  if (databaseMessage.includes("Driver Terms have changed")) return "terms-changed";
  if (databaseMessage.includes("Driver Terms are unavailable")) return "terms-unavailable";
  return "terms-failed";
}

/** Fixed wording for an error code in the URL, so the page never echoes arbitrary text. */
export function driverTermsErrorMessage(code: string | null | undefined): string | null {
  if (code === "terms-changed") return driverTermsChanged;
  if (code === "terms-unavailable") return driverTermsUnavailable;
  if (code === "terms-failed") return "We couldn't save your acceptance of the Driver Terms. Please try again.";
  return null;
}
