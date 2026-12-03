/** Transfer eligibility. Stripe funds availability stays a separate gate. */

export const earningsTransferSentence =
  "Your earnings become eligible for transfer after the customer's payment is captured and Stripe makes the funds available.";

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

export function fundsAvailable(availableOn: string | null, now: string): boolean {
  return Boolean(availableOn && new Date(availableOn).getTime() <= new Date(now).getTime());
}

export function transferEligible(input: {
  status: string;
  availableOn: string | null;
  now: string;
  payoutsEnabled: boolean;
  disputed: boolean;
  stripeTransferId: string | null;
  externallyPaid: boolean;
}): boolean {
  if (input.disputed || !input.payoutsEnabled || input.stripeTransferId || input.externallyPaid) return false;
  if (input.status === "transferred" || input.status === "externally_paid" || input.status === "recovered") return false;
  return fundsAvailable(input.availableOn, input.now);
}

/** Clears an internal wait on an unpaid, undisputed row. Amounts and Stripe dates stay. */
export function clearInternalPayoutHold(input: {
  status: string;
  holdReason: string | null;
  holdUntil: string | null;
  stripeTransferId: string | null;
  externalMethod: string | null;
  disputed: boolean;
  amountCents: number;
  availableOn: string | null;
}): { clear: boolean; amountCents: number; availableOn: string | null } {
  const open = input.status === "pending" || input.status === "ready";
  const internal =
    input.holdUntil != null ||
    (input.holdReason ?? "").includes("new driver") ||
    (input.holdReason ?? "").includes("24 hours") ||
    (input.holdReason ?? "").includes("48 hours");
  if (!open || input.stripeTransferId || input.externalMethod || input.disputed || !internal) {
    return { clear: false, amountCents: input.amountCents, availableOn: input.availableOn };
  }
  return { clear: true, amountCents: input.amountCents, availableOn: input.availableOn };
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
