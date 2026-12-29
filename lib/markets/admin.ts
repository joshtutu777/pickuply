import { addDays } from "../dates";
import { pickupInstant } from "../time/zone";

export type Clearance = {
  id: string;
  market_id: string;
  legal_status: string;
  insurance_status: string;
  legal_document_ref: string | null;
  insurance_document_ref: string | null;
  reviewed_by: string | null;
  approved_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  revocation_reason: string | null;
  notes: string | null;
  created_at: string;
};

export type Requirement = {
  market_id: string;
  requirement: string;
  label: string;
  required: boolean;
  needs_expiration: boolean;
};

export type Credential = {
  market_id: string;
  requirement: string;
  status: string;
  document_ref: string | null;
  issuing_state: string | null;
  covers_commercial_delivery: boolean;
  covers_market_area: boolean;
  expires_on: string | null;
  reviewed_at: string | null;
  notes: string | null;
};

export const credentialColumns =
  "market_id, requirement, status, document_ref, issuing_state, covers_commercial_delivery, covers_market_area, expires_on, reviewed_at, notes";

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function reviewLabel(status: string | null | undefined): string {
  if (status === "approved") return "Approved";
  if (status === "rejected") return "Rejected";
  if (status === "pending") return "Waiting for review";
  return "Not reviewed";
}

export function credentialLabel(credential: Credential | undefined, today: string): string {
  if (credential?.status === "approved" && credential.expires_on && credential.expires_on < today) return "Expired";
  return reviewLabel(credential?.status);
}

export function clearanceLabel(clearance: Clearance | undefined, now: Date): string {
  if (!clearance) return "No clearance recorded";
  if (clearance.revoked_at) return "Revoked";
  if (clearance.legal_status === "rejected" || clearance.insurance_status === "rejected") return "Rejected";
  if (!clearance.approved_at) return "Review in progress";
  if (clearance.expires_at && new Date(clearance.expires_at).getTime() <= now.getTime()) return "Expired";
  return "Cleared";
}

/** Clearance lasts through the chosen day in the market's time zone. */
export function clearanceExpiry(day: string, timeZone: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(new Date(`${day}T12:00:00Z`).getTime())) return null;
  return pickupInstant(addDays(day, 1), "00:00", timeZone)?.toISOString() ?? null;
}

export function requirementKey(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
}

export function reusesDriverDocument(requirement: string): boolean {
  return requirement === "license" || requirement === "insurance" || requirement === "vehicle";
}

export function coordinate(value: string): number | null {
  const parsed = Number(value);
  return value.trim() && Number.isFinite(parsed) ? parsed : null;
}

/** Messages raised on purpose by the market functions are shown as written. */
export function marketActionError(error: { code?: string; message: string }): string {
  if (error.code !== "P0001" || !error.message) return "That change could not be saved. Try again.";
  return error.message.charAt(0).toUpperCase() + error.message.slice(1);
}
