/** Pickup continuation. Migration 0157 enforces the same decisions. */

export type PickupStep = {
  status: string;
  service: string;
  hasPickupPhoto: boolean;
  openDispute: boolean;
};

export type PickupDecision =
  | { action: "continue"; status: "in_transit" }
  | { action: "stay" }
  | { action: "admin"; reason: string };

/** A saved pickup photo lets the driver continue. The customer does not have to approve it first. */
export function continueAfterPickup(step: PickupStep): PickupDecision {
  if (step.status !== "arrived" && step.status !== "item_check") return { action: "stay" };
  if (step.openDispute) {
    return { action: "admin", reason: "An open problem stops the trip." };
  }
  if (!step.hasPickupPhoto) return { action: "admin", reason: "The pickup photo is missing." };
  if (step.service === "junk") return { action: "stay" };
  return { action: "continue", status: "in_transit" };
}

export const pickupNotice = "Your item is picked up. Something wrong? Tell us in the app.";

/** Capture still waits for delivery, then customer confirmation or the existing 24-hour window. */
export function captureEligible(input: {
  status: string;
  paymentStatus: string;
  deliveredAt: string | null;
  customerConfirmedAt: string | null;
  openDispute: boolean;
  now: string;
  autoCompleteHours: number;
}): boolean {
  if (input.openDispute || input.status !== "delivered" || input.paymentStatus !== "authorized" || !input.deliveredAt) return false;
  if (input.customerConfirmedAt) return true;
  const due = new Date(input.deliveredAt).getTime() + input.autoCompleteHours * 60 * 60_000;
  return new Date(input.now).getTime() >= due;
}

/** Earnings stay unrecorded until the delivery is completed. A new driver then waits 24 hours. */
export function payoutEligible(input: {
  completed: boolean;
  driverPayCents: number;
  completedJobsBeforeThis: number;
  completedAt: string | null;
  now: string;
  payoutDelayHours: number;
}): { amountCents: number | null; eligible: boolean } {
  if (!input.completed || input.driverPayCents <= 0 || !input.completedAt) return { amountCents: null, eligible: false };
  const waitHours = input.completedJobsBeforeThis + 1 < 5 ? 24 : input.payoutDelayHours;
  const eligible = new Date(input.now).getTime() >= new Date(input.completedAt).getTime() + waitHours * 60 * 60_000;
  return { amountCents: input.driverPayCents, eligible };
}
