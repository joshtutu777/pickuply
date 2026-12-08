export type PayoutGateAction = "send" | "lookup" | "recorded" | "disabled" | "blocked" | "refused";

export type PayoutGate = {
  action: PayoutGateAction;
  claimId: string | null;
  idempotencyKey: string | null;
  attemptToken: string | null;
  payoutId: string | null;
  amountCents: number | null;
  destinationId: string | null;
  reason: string | null;
};

export type PayoutLookup = "found" | "absent" | "incomplete";

export type PayoutDecision =
  | { action: "record"; payoutId: string }
  | { action: "create"; idempotencyKey: string; attemptToken: string }
  | { action: "hold"; reason: string }
  | { action: "skip"; reason: string };

const PAYOUT_ID = /^po_[A-Za-z0-9]+$/;

export function isPayoutId(value: string | null | undefined): value is string {
  return typeof value === "string" && PAYOUT_ID.test(value);
}

/**
 * A lost response keeps the original idempotency key. Stripe is not asked for that key directly.
 * The caller lists payouts and matches the attempt token stored in metadata before reusing the key.
 * The kill switch skips create. A payout Stripe already made can still be recorded.
 */
export function decidePayout(input: {
  gate: PayoutGate;
  lookup: PayoutLookup;
  foundPayoutId: string | null;
  allowCreate: boolean;
}): PayoutDecision {
  if (input.gate.action === "disabled") return { action: "skip", reason: "Automated bank payouts are off." };
  if (input.gate.action === "blocked" || input.gate.action === "refused") {
    return { action: "skip", reason: input.gate.reason ?? "This payout cannot be sent." };
  }
  if (input.gate.action === "recorded" && isPayoutId(input.gate.payoutId)) {
    return { action: "record", payoutId: input.gate.payoutId };
  }
  if (input.lookup === "found") {
    if (!isPayoutId(input.foundPayoutId)) return { action: "hold", reason: "The matching payout id was not valid." };
    return { action: "record", payoutId: input.foundPayoutId };
  }
  if (input.lookup === "incomplete") {
    return { action: "hold", reason: "Stripe's payout list was incomplete. No second payout will be created." };
  }
  if (input.gate.action !== "send" || !input.allowCreate) {
    return { action: "hold", reason: "The earlier payout attempt is still unresolved." };
  }
  if (!input.gate.idempotencyKey || !input.gate.attemptToken) {
    return { action: "hold", reason: "The payout attempt has no saved key." };
  }
  return { action: "create", idempotencyKey: input.gate.idempotencyKey, attemptToken: input.gate.attemptToken };
}
