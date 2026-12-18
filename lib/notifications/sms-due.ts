const asapPayments = new Set(["authorized", "paid", "captured"]);
const scheduledPayments = new Set(["authorized", "paid"]);

function minutesPassed(iso: string, minutes: number, now: number): boolean {
  const at = new Date(iso).getTime();
  return Number.isFinite(at) && at + minutes * 60_000 <= now;
}

/**
 * True when an assigned booking has an acknowledgement text that is due and not yet recorded.
 * An assigned booking by itself is not due.
 */
export function assignedAckDue(input: {
  urgency: string;
  paymentStatus: string | null;
  authorizedAt: string | null;
  acknowledged: boolean;
  driverId: string | null;
  enabledAt: string;
  scheduledEnabledAt: string | null;
  now: number;
  driverKeyPresent: boolean;
  adminKeyPresent: boolean;
}): boolean {
  if (input.acknowledged || !input.authorizedAt || !input.paymentStatus) return false;
  if (input.urgency === "asap") {
    if (!asapPayments.has(input.paymentStatus) || input.authorizedAt < input.enabledAt) return false;
  } else if (
    !scheduledPayments.has(input.paymentStatus) ||
    !input.scheduledEnabledAt ||
    input.authorizedAt < input.scheduledEnabledAt
  ) {
    return false;
  }
  if (input.driverId && minutesPassed(input.authorizedAt, 10, input.now) && !input.driverKeyPresent) return true;
  if (minutesPassed(input.authorizedAt, 20, input.now) && !input.adminKeyPresent) return true;
  return false;
}

/** True when a pickup reminder stage is due and that stage is not yet recorded. */
export function pickupReminderDue(input: {
  pickupAt: string | null;
  enabledAt: string | null;
  now: number;
  sent: ReadonlySet<string>;
}): boolean {
  if (!input.pickupAt || !input.enabledAt || input.pickupAt < input.enabledAt) return false;
  const pickup = new Date(input.pickupAt).getTime();
  if (!Number.isFinite(pickup)) return false;
  const stages = [
    { id: "upcoming", at: pickup - 30 * 60_000 },
    { id: "missed", at: pickup },
    { id: "urgent", at: pickup + 15 * 60_000 },
  ];
  const due = stages.filter((stage) => stage.at <= input.now && !input.sent.has(stage.id));
  if (due.length === 0) return false;
  const latest = due[due.length - 1];
  if (latest.id !== "upcoming" && !input.sent.has("admin")) return true;
  return true;
}
