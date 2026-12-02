import { checkoutCustomerEmail, checkoutExcludedPaymentMethods, checkoutLines } from "@/lib/payments/checkout-lines";

export const checkoutClaimWindowMs = 15_000;

export type CheckoutOperation =
  | "create_session"
  | "save_session"
  | "resume_session"
  | "expire_session"
  | "wait_for_session";

export type CheckoutFailureKind = "validation" | "decline" | "network" | "application";

export type CheckoutFailureRecord = {
  scope: "checkout";
  operation: CheckoutOperation;
  jobId: string;
  attempt: number | null;
  at: string;
  kind: CheckoutFailureKind;
  type: string | null;
  code: string | null;
  param: string | null;
  requestId: string | null;
  statusCode: number | null;
  detail: string | null;
};

type StripeErrorFields = {
  type?: string;
  code?: string;
  param?: string;
  requestId?: string;
  statusCode?: number;
  message?: string;
};

const secretText = /sk_(?:live|test)_|pk_(?:live|test)_|whsec_|client_secret|@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|\d{13,19}/;

export function checkoutFailureKind(type: string | null | undefined): CheckoutFailureKind {
  if (type === "StripeCardError") return "decline";
  if (type === "StripeInvalidRequestError") return "validation";
  if (type === "StripeConnectionError" || type === "StripeAPIError" || type === "StripeRateLimitError") return "network";
  return "application";
}

export function safeCheckoutDetail(message: string | null | undefined): string | null {
  const text = (message ?? "").replace(/\s+/g, " ").trim();
  if (!text || secretText.test(text)) return null;
  return text.slice(0, 180);
}

export function checkoutFailureRecord(input: {
  jobId: string;
  attempt: number | null;
  operation: CheckoutOperation;
  at: string;
  error?: unknown;
  detail?: string | null;
}): CheckoutFailureRecord {
  const error = (input.error ?? null) as StripeErrorFields | null;
  const type = typeof error?.type === "string" ? error.type : null;
  return {
    scope: "checkout",
    operation: input.operation,
    jobId: input.jobId,
    attempt: input.attempt,
    at: input.at,
    kind: checkoutFailureKind(type),
    type,
    code: typeof error?.code === "string" ? error.code : null,
    param: typeof error?.param === "string" ? error.param : null,
    requestId: typeof error?.requestId === "string" ? error.requestId : null,
    statusCode: typeof error?.statusCode === "number" ? error.statusCode : null,
    detail: safeCheckoutDetail(input.detail ?? error?.message),
  };
}

export function paymentWindowOpen(dueAt: string | null, nowMs: number): boolean {
  if (!dueAt) return false;
  const due = new Date(dueAt).getTime();
  return Number.isFinite(due) && due > nowMs;
}

export type CheckoutClaimInput = {
  attempt: number;
  sessionId: string | null;
  updatedAtMs: number | null;
  nowMs: number;
};

/** A saved session is resumed. A claim still inside the window is shared. Anything else starts the next attempt. */
export function checkoutAttemptDecision(input: CheckoutClaimInput): "resume" | "reuse" | "start" {
  if (input.sessionId) return "resume";
  if (
    input.attempt > 0 &&
    input.updatedAtMs != null &&
    input.nowMs - input.updatedAtMs >= 0 &&
    input.nowMs - input.updatedAtMs < checkoutClaimWindowMs
  ) {
    return "reuse";
  }
  return "start";
}

type CheckoutParamsInput = {
  amountCents: number;
  offerCents: number;
  processingCents: number;
  expiresAt: number;
  successUrl: string;
  cancelUrl: string;
  customerEmail?: string | null;
  metadata: Record<string, string>;
  paymentMetadata: Record<string, string>;
};

function checkoutParams(input: CheckoutParamsInput) {
  const email = checkoutCustomerEmail(input.customerEmail);
  return {
    mode: "payment" as const,
    excluded_payment_method_types: [...checkoutExcludedPaymentMethods],
    wallet_options: { link: { display: "never" as const } },
    line_items: checkoutLines(input.amountCents, input.offerCents, input.processingCents),
    payment_intent_data: {
      capture_method: "manual" as const,
      metadata: input.paymentMetadata,
    },
    metadata: input.metadata,
    ...(email ? { customer_email: email } : {}),
    expires_at: input.expiresAt,
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
  };
}

/** Ordinary checkout. Card authorization stays manual. Incremental card features are not requested. */
export function standardCheckoutParams(input: {
  jobId: string;
  driverId: string;
  attempt: number;
  amountCents: number;
  offerCents: number;
  processingCents: number;
  expiresAt: number;
  origin: string;
  customerEmail?: string | null;
}) {
  const metadata = { job_id: input.jobId, driver_id: input.driverId, attempt: String(input.attempt) };
  return checkoutParams({
    amountCents: input.amountCents,
    offerCents: input.offerCents,
    processingCents: input.processingCents,
    expiresAt: input.expiresAt,
    successUrl: `${input.origin}/jobs/${input.jobId}?paid=return`,
    cancelUrl: `${input.origin}/jobs/${input.jobId}?paid=cancel`,
    customerEmail: input.customerEmail,
    metadata,
    paymentMetadata: { job_id: input.jobId, driver_id: input.driverId },
  });
}

/** Higher-price replacement fallback. This is a new manual authorization, not an increase of the original hold. */
export function replacementCheckoutParams(input: {
  requestId: string;
  jobId: string;
  amountCents: number;
  offerCents: number;
  processingCents: number;
  expiresAt: number;
  origin: string;
}) {
  const metadata = { purpose: "replacement_authorization", replacement_request_id: input.requestId };
  return checkoutParams({
    amountCents: input.amountCents,
    offerCents: input.offerCents,
    processingCents: input.processingCents,
    expiresAt: input.expiresAt,
    successUrl: `${input.origin}/jobs/${input.jobId}?replacement=return`,
    cancelUrl: `${input.origin}/jobs/${input.jobId}?replacement=cancel`,
    metadata,
    paymentMetadata: metadata,
  });
}
