/** New-driver payout hold. Stripe funds availability is a separate gate. */

export const newDriverHoldHours = 24;
export const newDriverCompletedLimit = 5;

const eastern = "America/New_York";

export function bookingCompletedAt(customerConfirmedAt: string | null, capturedAt: string | null): string | null {
  if (customerConfirmedAt && capturedAt) {
    return new Date(customerConfirmedAt).getTime() >= new Date(capturedAt).getTime() ? customerConfirmedAt : capturedAt;
  }
  return customerConfirmedAt ?? capturedAt;
}

/** Elapsed hours, including across a daylight-saving change. */
export function addHours(iso: string, hours: number): string {
  return new Date(new Date(iso).getTime() + hours * 60 * 60_000).toISOString();
}

export function holdHours(completedJobsIncludingThis: number, payoutDelayHours: number): number {
  return completedJobsIncludingThis < newDriverCompletedLimit ? newDriverHoldHours : payoutDelayHours;
}

export function holdUntil(input: {
  completedAt: string;
  completedJobsIncludingThis: number;
  payoutDelayHours: number;
}): string {
  return addHours(input.completedAt, holdHours(input.completedJobsIncludingThis, input.payoutDelayHours));
}

export function fundsAvailable(availableOn: string | null, now: string): boolean {
  return Boolean(availableOn && new Date(availableOn).getTime() <= new Date(now).getTime());
}

export function transferEligible(input: {
  status: string;
  holdUntil: string | null;
  availableOn: string | null;
  now: string;
  payoutsEnabled: boolean;
  disputed: boolean;
  stripeTransferId: string | null;
  externallyPaid: boolean;
}): boolean {
  if (input.disputed || !input.payoutsEnabled || input.stripeTransferId || input.externallyPaid) return false;
  if (input.status === "transferred" || input.status === "externally_paid" || input.status === "recovered") return false;
  if (!input.holdUntil || !fundsAvailable(input.availableOn, input.now)) return false;
  return new Date(input.holdUntil).getTime() <= new Date(input.now).getTime();
}

const oldNewDriverReason = "Earnings stay held for 48 hours after a new driver finishes a job";

/** Only an unpaid new-driver hold moves from 48 hours to 24. Paid and dispute rows stay. */
export function adjustPendingNewDriverHold(input: {
  status: string;
  holdReason: string | null;
  stripeTransferId: string | null;
  externalMethod: string | null;
  disputed: boolean;
  completedAt: string | null;
}): { adjust: boolean; holdUntil: string | null } {
  const open =
    (input.status === "pending" || input.status === "ready") &&
    input.holdReason === oldNewDriverReason &&
    !input.stripeTransferId &&
    !input.externalMethod &&
    !input.disputed &&
    Boolean(input.completedAt);
  if (!open || !input.completedAt) return { adjust: false, holdUntil: null };
  return { adjust: true, holdUntil: addHours(input.completedAt, newDriverHoldHours) };
}

export function formatEastern(iso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: eastern,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  }).format(new Date(iso));
}
