export const payoutOperatingModes = ["disabled", "pilot", "all"] as const;

export type PayoutOperatingMode = (typeof payoutOperatingModes)[number];

export type ScheduleSnapshot = {
  interval: string;
  delayDays: number | null;
};

export type EnrollmentState =
  | "pending_schedule"
  | "enrolled"
  | "restore_pending"
  | "restore_deferred"
  | "restored"
  | "excluded"
  | "needs_review";

/** Disabled mode and the emergency stop both refuse new payouts. Pilot and full mode may start them. */
export function payoutsMayStart(enabled: boolean, mode: PayoutOperatingMode): boolean {
  return enabled && (mode === "pilot" || mode === "all");
}

export function isPayoutOperatingMode(value: string): value is PayoutOperatingMode {
  return (payoutOperatingModes as readonly string[]).includes(value);
}

/**
 * Enrollment changes a Stripe schedule at most once.
 * A saved original schedule is completed when Stripe is already manual.
 * An open payout or unclear history never changes the schedule.
 */
export function enrollmentStep(input: {
  state: EnrollmentState | null;
  stripeInterval: string | null;
  historyClear: boolean;
  payoutOpen: boolean;
  safeguardsPass: boolean;
}): "skip" | "review" | "save" | "update_stripe" | "complete" {
  if (input.payoutOpen || !input.safeguardsPass) return "skip";
  if (!input.historyClear) return "review";
  if (
    input.state === "enrolled" ||
    input.state === "excluded" ||
    input.state === "needs_review"
  ) {
    return "skip";
  }
  if (
    input.state === "pending_schedule" ||
    input.state === "restore_deferred" ||
    input.state === "restore_pending"
  ) {
    return input.stripeInterval === "manual" ? "complete" : "update_stripe";
  }
  return "save";
}

/** Full mode keeps Pickuply in charge of payouts. Restoration waits until automation is off. */
export function recoveryMayRestore(enabled: boolean, mode: PayoutOperatingMode): boolean {
  return !payoutsMayStart(enabled, mode);
}

/** A deferral whose payout already finished should be visible to an admin. */
export function staleDeferral(input: {
  state: EnrollmentState | null;
  restorePending: boolean;
  payoutOpen: boolean;
  claimOpen: boolean;
  updatedAt: string;
  now: string;
}): boolean {
  if (input.state !== "restore_deferred" || !input.restorePending) return false;
  if (input.payoutOpen || input.claimOpen) return false;
  const updated = Date.parse(input.updatedAt);
  const now = Date.parse(input.now);
  if (!Number.isFinite(updated) || !Number.isFinite(now)) return false;
  return now - updated >= 30 * 60 * 1000;
}

/** Manual payouts keep the delay Stripe already stored. The delay is sent again only when restoring an automatic schedule. */
export function scheduleUpdate(target: ScheduleSnapshot): { interval: string; delayDays: number | null } {
  if (target.interval === "manual") return { interval: "manual", delayDays: null };
  return { interval: target.interval, delayDays: target.delayDays };
}

export function scheduleMatches(current: ScheduleSnapshot, expected: ScheduleSnapshot): boolean {
  return current.interval === expected.interval && current.delayDays === expected.delayDays;
}

/**
 * Restoration waits while a payout or claim is unfinished.
 * The database watchdog can detect that work. It does not call Stripe unless a separate secret is configured.
 */
export function restoreDecision(input: {
  restorePending: boolean;
  payoutOpen: boolean;
  claimOpen: boolean;
  stripeSecretConfigured: boolean;
}): "skip" | "defer" | "restore" | "unconfigured" {
  if (!input.restorePending) return "skip";
  if (input.payoutOpen || input.claimOpen) return "defer";
  if (!input.stripeSecretConfigured) return "unconfigured";
  return "restore";
}

/** One driver's failure must not cancel the rest of the batch. */
export async function runInBatches<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<Array<R | "failed">> {
  const size = Math.max(1, Math.floor(limit));
  const results: Array<R | "failed"> = [];
  for (let index = 0; index < items.length; index += size) {
    const slice = items.slice(index, index + size);
    const batch = await Promise.all(slice.map(async (item) => {
      try {
        return await worker(item);
      } catch {
        return "failed" as const;
      }
    }));
    results.push(...batch);
  }
  return results;
}
