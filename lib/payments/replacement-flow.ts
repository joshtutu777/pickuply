export function replacementPricePath(currentTotalCents: number, nextTotalCents: number): "same" | "lower" | "higher" | "invalid" {
  if (!Number.isInteger(currentTotalCents) || !Number.isInteger(nextTotalCents) || currentTotalCents <= 0 || nextTotalCents <= 0) {
    return "invalid";
  }
  if (nextTotalCents === currentTotalCents) return "same";
  if (nextTotalCents < currentTotalCents) return "lower";
  return "higher";
}

export function authorizationStillCovers(input: {
  status: string;
  captureBefore: string | null;
  authorizedCents: number;
  nextTotalCents: number;
  now: Date;
}): { ok: true } | { ok: false; reason: string } {
  if (input.status !== "requires_capture") {
    return { ok: false, reason: "The card hold is not ready to use." };
  }
  if (input.captureBefore && new Date(input.captureBefore).getTime() <= input.now.getTime()) {
    return { ok: false, reason: "The card authorization expired." };
  }
  if (!Number.isInteger(input.authorizedCents) || input.authorizedCents < input.nextTotalCents) {
    return { ok: false, reason: "The card hold is less than the booking total." };
  }
  return { ok: true };
}

export type ReplacementAuthorizationRow = {
  request_id: string;
  status: "awaiting_authorization" | "attached" | "completed";
  checkout_session_id: string | null;
  previous_payment_intent_id: string;
  price_cents: number;
  notices_sent_at: string | null;
};

export type ReplacementSession = {
  status: "open" | "expired" | "complete";
  paymentStatus: string;
  amountCents: number | null;
  paymentIntentId: string | null;
  chargeId: string | null;
  captureBefore: string | null;
  intentStatus: string | null;
};

/** Decides the next safe step. It does not call Stripe or change a booking. */
export function replacementAuthorizationStep(
  row: ReplacementAuthorizationRow,
  session: ReplacementSession | null,
): "wait" | "expire" | "attach" | "release" | "notify" {
  if (row.status === "completed") return row.notices_sent_at ? "wait" : "notify";
  if (row.status === "attached") return "release";
  if (!session || session.status === "open") return "wait";
  if (session.status === "expired") return "expire";
  if (
    session.intentStatus === "requires_capture" &&
    session.amountCents === row.price_cents &&
    session.paymentIntentId
  ) {
    return "attach";
  }
  return "wait";
}
