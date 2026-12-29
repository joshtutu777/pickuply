// Owner authorizations for the launch stages after recruitment.
// The database enforces these. The app only explains them.

export type LaunchStages = {
  legacy_operating: boolean;
  activation_locked?: boolean;
  driver_approval_authorized?: boolean;
  requests_authorized?: boolean;
  paid_bookings_authorized?: boolean;
};

export const launchStageColumns =
  "legacy_operating, activation_locked, driver_approval_authorized, requests_authorized, paid_bookings_authorized";

export type LaunchStage = "driver_approval" | "customer_requests" | "paid_bookings";

/** Georgia is always authorized. A missing value counts as not authorized. */
export function stageAuthorized(market: LaunchStages, stage: LaunchStage): boolean {
  if (market.legacy_operating) return true;
  if (stage === "driver_approval") return market.driver_approval_authorized === true;
  if (stage === "customer_requests") return market.requests_authorized === true;
  return market.paid_bookings_authorized === true;
}

export const stageBlockedMessage: Record<LaunchStage, string> = {
  driver_approval: "Driver approval needs the owner's authorization first. Applications stay pending until then.",
  customer_requests: "Customer requests need the owner's authorization first.",
  paid_bookings: "Paid bookings need the owner's authorization first.",
};

/** Why these switches cannot be saved. A locked market is left to the database message. */
export function activationStageProblem(
  market: LaunchStages,
  wanted: { requests: boolean; paidBookings: boolean },
): string | null {
  if (market.activation_locked) return null;
  if (wanted.requests && !stageAuthorized(market, "customer_requests")) return stageBlockedMessage.customer_requests;
  if (wanted.paidBookings && !stageAuthorized(market, "paid_bookings")) return stageBlockedMessage.paid_bookings;
  return null;
}
