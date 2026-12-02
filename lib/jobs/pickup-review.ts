/** Pickup review rules. The database functions in migration 0156 enforce the same decisions. */

export const pickupReviewMinutes = 10;

export type ReviewResult = "accepted" | "timeout" | "problem" | null;

export type PickupReview = {
  status: string;
  pickupEventAt: string | null;
  reviewUntil: string | null;
  reviewResult: ReviewResult;
  openDispute: boolean;
};

export type ReviewDecision =
  | { action: "unchanged" }
  | { action: "restore"; pickupAt: string; expiresAt: string }
  | { action: "approve"; at: string }
  | { action: "expire"; at: string }
  | { action: "admin"; reason: string };

export function reviewExpiresAt(pickupAt: string): string {
  return new Date(new Date(pickupAt).getTime() + pickupReviewMinutes * 60_000).toISOString();
}

/** A second pickup confirmation must not move a deadline that was already stored. */
export function sameReviewDeadline(current: string | null, pickupAt: string): string {
  return current ?? reviewExpiresAt(pickupAt);
}

export function decidePickupReview(review: PickupReview, now: string, choice: "wait" | "approve" | "report"): ReviewDecision {
  if (review.openDispute || review.status === "disputed" || choice === "report") {
    return { action: "admin", reason: "An open pickup problem stops automatic progress." };
  }
  if (review.status !== "item_check") return { action: "unchanged" };
  if (choice === "approve") {
    if (!review.reviewUntil) return { action: "admin", reason: "The pickup review has no expiration time." };
    return { action: "approve", at: now };
  }
  if (!review.reviewUntil) {
    if (!review.pickupEventAt) return { action: "admin", reason: "The pickup time was not recorded." };
    return { action: "restore", pickupAt: review.pickupEventAt, expiresAt: reviewExpiresAt(review.pickupEventAt) };
  }
  if (review.reviewUntil <= now) return { action: "expire", at: review.reviewUntil };
  return { action: "unchanged" };
}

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

/** Earnings stay unrecorded until the delivery is completed. A new driver then waits 48 hours. */
export function payoutEligible(input: {
  completed: boolean;
  driverPayCents: number;
  completedJobsBeforeThis: number;
  completedAt: string | null;
  now: string;
  payoutDelayHours: number;
}): { amountCents: number | null; eligible: boolean } {
  if (!input.completed || input.driverPayCents <= 0 || !input.completedAt) return { amountCents: null, eligible: false };
  const waitHours = input.completedJobsBeforeThis < 5 ? 48 : input.payoutDelayHours;
  const eligible = new Date(input.now).getTime() >= new Date(input.completedAt).getTime() + waitHours * 60 * 60_000;
  return { amountCents: input.driverPayCents, eligible };
}
