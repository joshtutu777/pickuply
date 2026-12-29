// Last check before an alert leaves Pickuply for a driver whose market has not launched.
// The database already writes pre-launch wording. This covers alerts queued earlier.

import { noGuaranteeLine, prelaunchPayoutLine } from "../driver/prelaunch";

/** Alerts about available work. */
export function isJobAvailabilityAlert(kind: string | null): boolean {
  return kind === "new_job" || kind === "admin_followup";
}

export function needsPrelaunchCheck(kind: string | null): boolean {
  return isJobAvailabilityAlert(kind) || kind === "driver_approved" || kind === "payout_setup";
}

/** The wording to send, or null when the alert should not be sent. */
export function prelaunchAlert(
  alert: { kind: string | null; title: string; body: string },
  prelaunch: string | null,
): { title: string; body: string } | null {
  const unchanged = { title: alert.title, body: alert.body };
  if (!prelaunch) return unchanged;
  if (isJobAvailabilityAlert(alert.kind)) return null;
  // Same wording as review_driver and remind_payout_setup in migration 0193.
  if (alert.kind === "driver_approved") {
    return {
      title: `You're approved for ${prelaunch}`,
      body: `You're approved to join the Pickuply driver network in ${prelaunch}. We have not launched there yet. ${noGuaranteeLine}`,
    };
  }
  if (alert.kind === "payout_setup") return { title: alert.title, body: prelaunchPayoutLine(prelaunch) };
  return unchanged;
}

type Lookup = { data: unknown; error: { code?: string } | null };

/** Reads public.driver_prelaunch_market. Throws when the answer is unknown. */
export function prelaunchLookup({ data, error }: Lookup): string | null {
  // PGRST202 and 42883 mean the database does not have migration 0193 yet.
  if (error?.code === "PGRST202" || error?.code === "42883") return null;
  if (error) throw new Error("recheck failed");
  return typeof data === "string" && data ? data : null;
}
