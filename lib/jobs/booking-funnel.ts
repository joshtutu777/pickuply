export const bookingFunnelSteps = [
  ["request_created", "Request created"],
  ["first_offer", "First driver offer"],
  ["offer_viewed", "Offer viewed"],
  ["driver_selected", "Driver selected"],
  ["payment_screen_viewed", "Payment screen viewed"],
  ["checkout_clicked", "Checkout button clicked"],
  ["checkout_session_created", "Stripe Checkout started"],
  ["checkout_failed", "Checkout failed"],
  ["payment_authorized", "Payment authorized"],
  ["payment_window_expired", "Payment window expired"],
  ["booking_confirmed", "Booking confirmed"],
  ["delivery_completed", "Delivery completed"],
] as const;

export type FunnelStepId = (typeof bookingFunnelSteps)[number][0];

export type FunnelEvent = { event: string; at: string };

export type FunnelSnapshot = {
  requestCreated?: string | null;
  firstOffer?: string | null;
  offerViewed?: string | null;
  driverSelected?: string | null;
  paymentWindowExpired?: string | null;
  checkoutStarted?: boolean;
  paymentAuthorized?: boolean;
  deliveryCompleted?: boolean;
  events?: FunnelEvent[] | null;
};

export type FunnelStep = {
  id: FunnelStepId;
  label: string;
  at: string | null;
  done: boolean;
};

const derivedAt: Record<FunnelStepId, (snapshot: FunnelSnapshot) => string | null> = {
  request_created: (snapshot) => snapshot.requestCreated ?? null,
  first_offer: (snapshot) => snapshot.firstOffer ?? null,
  offer_viewed: (snapshot) => snapshot.offerViewed ?? null,
  driver_selected: (snapshot) => snapshot.driverSelected ?? null,
  payment_screen_viewed: () => null,
  checkout_clicked: () => null,
  checkout_session_created: (snapshot) => (snapshot.checkoutStarted ? snapshot.requestCreated ?? "recorded" : null),
  checkout_failed: () => null,
  payment_authorized: (snapshot) => (snapshot.paymentAuthorized ? "recorded" : null),
  payment_window_expired: (snapshot) => snapshot.paymentWindowExpired ?? null,
  booking_confirmed: (snapshot) => (snapshot.paymentAuthorized ? "recorded" : null),
  delivery_completed: (snapshot) => (snapshot.deliveryCompleted ? "recorded" : null),
};

function earliest(events: FunnelEvent[], id: string): string | null {
  const times = events.filter((event) => event.event === id).map((event) => event.at).filter(Boolean);
  times.sort();
  return times[0] ?? null;
}

/** Admin view of one request. Recorded events fill steps the older tables cannot see. */
export function bookingFunnel(snapshot: FunnelSnapshot | null): FunnelStep[] {
  const events = snapshot?.events ?? [];
  return bookingFunnelSteps.map(([id, label]) => {
    const recorded = earliest(events, id);
    const derived = snapshot ? derivedAt[id](snapshot) : null;
    const at = recorded ?? (derived && derived !== "recorded" ? derived : null);
    const done = Boolean(recorded || derived);
    return { id, label, at: done ? at : null, done };
  });
}
