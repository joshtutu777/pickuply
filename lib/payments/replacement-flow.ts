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

/** Capture the booking total when it is lower than the hold. An equal total keeps the full remaining capture. */
export function captureAmountToCollect(bookingTotalCents: number, authorizedCents: number): number | null {
  if (!Number.isInteger(bookingTotalCents) || !Number.isInteger(authorizedCents) || bookingTotalCents <= 0 || authorizedCents <= 0) {
    return null;
  }
  if (bookingTotalCents < authorizedCents) return bookingTotalCents;
  return null;
}

export function readIncrementalSupport(charge: {
  cardStatus?: string | null;
  cardPresentSupported?: boolean | null;
} | null): "available" | "unavailable" {
  if (charge?.cardStatus === "available" || charge?.cardPresentSupported === true) return "available";
  return "unavailable";
}

export function classifyIncrementError(error: { code?: string; decline_code?: string }): "declined" | "authentication_required" | "unsupported" | "failed" {
  const code = error.code ?? "";
  const decline = error.decline_code ?? "";
  if (code === "authentication_required" || decline === "authentication_required" || code === "payment_intent_authentication_failure") {
    return "authentication_required";
  }
  if (code.includes("incremental_authorization")) return "unsupported";
  if (code === "card_declined" || decline.length > 0) return "declined";
  return "failed";
}

export function incrementCoversRevised(input: { status: string; amount: number; capturable: number; revisedCents: number }): boolean {
  return input.status === "requires_capture" && input.amount === input.revisedCents && input.capturable >= input.revisedCents;
}

export function originalHoldIntact(input: { status: string; amount: number; originalCents: number }): boolean {
  return input.status === "requires_capture" && input.amount === input.originalCents;
}

export function customerApprovalReady(input: {
  confirmed: boolean;
  messageSelected: boolean;
  confirmationText: string;
  hasEvidence: boolean;
}): { ok: true; source: "message" | "manual" } | { ok: false; reason: string } {
  if (!input.confirmed) {
    return { ok: false, reason: "Confirm that the customer approved the revised total." };
  }
  if (input.messageSelected) return { ok: true, source: "message" };
  if (input.confirmationText.trim().length >= 3 && input.hasEvidence) return { ok: true, source: "manual" };
  return { ok: false, reason: "Select the customer's message, or enter their confirmation and upload a screenshot." };
}

export type ReplacementPaymentStatus =
  | "existing_authorization_reused"
  | "lower_total_approved"
  | "customer_confirmation_required"
  | "customer_confirmation_recorded"
  | "authorization_increase_processing"
  | "authorization_increase_successful"
  | "authentication_required"
  | "new_checkout_required"
  | "authorization_failed"
  | "driver_replacement_completed";

export function replacementPaymentStatusLabel(status: string): string {
  switch (status) {
    case "existing_authorization_reused":
      return "Existing authorization reused.";
    case "lower_total_approved":
      return "Lower total approved.";
    case "customer_confirmation_required":
      return "Customer confirmation required.";
    case "customer_confirmation_recorded":
      return "Customer confirmation recorded.";
    case "authorization_increase_processing":
      return "Authorization increase processing.";
    case "authorization_increase_successful":
      return "Authorization increase successful.";
    case "authentication_required":
      return "Additional customer authentication required.";
    case "new_checkout_required":
      return "New checkout required.";
    case "authorization_failed":
      return "Authorization failed.";
    case "driver_replacement_completed":
      return "Driver replacement completed.";
    default:
      return "Replacement payment status is unavailable.";
  }
}

export function replacementNeedsCheckoutHelp(status: string): boolean {
  return status === "new_checkout_required" || status === "authentication_required" || status === "authorization_failed";
}

const checkoutDetail = "The existing card hold was not increased. The original authorization is unchanged. Send the customer the new checkout link. The replacement driver is assigned only after that new hold is authorized.";
const authDetail = "The card needs the customer to authenticate before the hold can increase. The original authorization is unchanged. Use the checkout link so the customer can approve the new total.";
const declinedDetail = "The card decline left the original authorization in place. The driver was not replaced. The customer can approve the new total through the checkout link.";

export type HigherPricePorts = {
  reserve: () => Promise<{ ok: true; requestId: string } | { ok: false; reason: string }>;
  increment: () => Promise<{ status: string; amount: number; capturable: number; failure: "declined" | "authentication_required" | "unsupported" | "failed" | null }>;
  complete: (requestId: string) => Promise<{ ok: true } | { ok: false; reason: string }>;
  cancel: (requestId: string) => Promise<void>;
  startCheckout: () => Promise<{ ok: true } | { ok: false; reason: string }>;
  record: (result: "processing" | "increased" | "unsupported" | "declined" | "authentication_required" | "failed" | "checkout_started") => Promise<void>;
};

export type HigherPriceResult = {
  status: ReplacementPaymentStatus;
  detail: string;
  checkout: boolean;
};

/** Increases a hold only when Stripe can do it. A failed increase does not assign the driver or capture the card. */
export async function performHigherPriceIncrease(
  input: { originalCents: number; revisedCents: number; support: "available" | "unavailable" },
  ports: HigherPricePorts,
): Promise<HigherPriceResult> {
  const reserved = await ports.reserve();
  if (!reserved.ok) {
    return { status: "authorization_failed", detail: reserved.reason, checkout: false };
  }
  await ports.record("processing");
  if (input.support !== "available") {
    return fallbackCheckout(reserved.requestId, "unsupported", "new_checkout_required", checkoutDetail, ports);
  }
  const attempt = await ports.increment();
  if (incrementCoversRevised({ ...attempt, revisedCents: input.revisedCents })) {
    await ports.record("increased");
    const completed = await ports.complete(reserved.requestId);
    if (!completed.ok) {
      return {
        status: "authorization_failed",
        detail: "The card hold was increased, but the driver was not assigned. Submit this replacement again. Do not send a second checkout.",
        checkout: false,
      };
    }
    return {
      status: "authorization_increase_successful",
      detail: "Driver replacement completed. The increased hold is captured after delivery.",
      checkout: false,
    };
  }
  const failure = attempt.failure ?? "failed";
  if (!originalHoldIntact({ status: attempt.status, amount: attempt.amount, originalCents: input.originalCents })) {
    await ports.record(failure === "declined" ? "declined" : failure);
    await ports.cancel(reserved.requestId);
    return {
      status: failure === "authentication_required" ? "authentication_required" : "authorization_failed",
      detail: "The original card hold changed during the increase, so a second checkout was not started. The driver was not replaced.",
      checkout: false,
    };
  }
  const status = failure === "unsupported" ? "new_checkout_required" : failure === "authentication_required" ? "authentication_required" : "authorization_failed";
  const detail = failure === "unsupported" ? checkoutDetail : failure === "authentication_required" ? authDetail : declinedDetail;
  return fallbackCheckout(reserved.requestId, failure === "declined" ? "declined" : failure, status, detail, ports);
}

async function fallbackCheckout(
  requestId: string,
  recorded: "unsupported" | "declined" | "authentication_required" | "failed",
  status: HigherPriceResult["status"],
  detail: string,
  ports: HigherPricePorts,
): Promise<HigherPriceResult> {
  await ports.record(recorded);
  await ports.cancel(requestId);
  const checkout = await ports.startCheckout();
  if (!checkout.ok) return { status: "authorization_failed", detail: checkout.reason, checkout: false };
  await ports.record("checkout_started");
  return { status, detail, checkout: true };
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
