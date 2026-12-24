import { checkoutCustomerEmail, checkoutExcludedPaymentMethods } from "@/lib/payments/checkout-lines";

/** Tip Checkout charges immediately. It is a new payment, not a change to the booking hold. */
export function tipCheckoutParams(input: {
  tipId: string;
  jobId: string;
  driverId: string;
  customerId: string;
  amountCents: number;
  expiresAt: number;
  origin: string;
  customerEmail?: string | null;
}) {
  const metadata = {
    purpose: "tip",
    tip_id: input.tipId,
    job_id: input.jobId,
    driver_id: input.driverId,
    customer_id: input.customerId,
  };
  const email = checkoutCustomerEmail(input.customerEmail);
  return {
    mode: "payment" as const,
    excluded_payment_method_types: [...checkoutExcludedPaymentMethods],
    wallet_options: { link: { display: "never" as const } },
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd" as const,
          unit_amount: input.amountCents,
          product_data: { name: "Driver tip" },
        },
      },
    ],
    payment_intent_data: {
      capture_method: "automatic" as const,
      metadata,
    },
    metadata,
    ...(email ? { customer_email: email } : {}),
    expires_at: input.expiresAt,
    success_url: `${input.origin}/jobs/${input.jobId}?tip=return`,
    cancel_url: `${input.origin}/jobs/${input.jobId}?tip=cancel`,
  };
}

export function isTipMetadata(metadata: { purpose?: string | null; tip_id?: string | null } | null | undefined): boolean {
  return metadata?.purpose === "tip" && typeof metadata.tip_id === "string" && metadata.tip_id.length > 0;
}

export type TipCheckoutIdentity = {
  purpose?: string | null;
  tip_id?: string | null;
  job_id?: string | null;
  customer_id?: string | null;
  driver_id?: string | null;
};

/** A completed Checkout session must match the saved tip before it can be credited. */
export function tipCheckoutMatches(input: {
  metadata: TipCheckoutIdentity | null | undefined;
  amountCents: number | null;
  livemode: boolean;
  expected: {
    tipId: string;
    jobId: string;
    customerId: string;
    driverId: string;
    amountCents: number;
    livemode: boolean | null;
  };
}): boolean {
  const metadata = input.metadata;
  if (!metadata || !isTipMetadata(metadata)) return false;
  if (metadata.tip_id !== input.expected.tipId) return false;
  if (metadata.job_id !== input.expected.jobId) return false;
  if (metadata.customer_id !== input.expected.customerId) return false;
  if (metadata.driver_id !== input.expected.driverId) return false;
  if (input.amountCents !== input.expected.amountCents) return false;
  if (input.expected.livemode != null && input.livemode !== input.expected.livemode) return false;
  return true;
}
