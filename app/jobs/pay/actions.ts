"use server";

import { connection } from "next/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { checkoutCustomerEmail, checkoutExcludedPaymentMethods, checkoutLines } from "@/lib/payments/checkout-lines";
import { checkoutExpiresAt } from "@/lib/payments/checkout-expiry";
import { requestOrigin } from "@/lib/payments/connect";
import { newLiveChargeDecision, PAID_BOOKINGS_UNAVAILABLE } from "@/lib/payments/paid-bookings";
import { paymentsMode } from "@/lib/payments/payments-mode";
import { getStripe } from "@/lib/stripe";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

const knownErrors = new Set([
  "sign in required",
  "only the customer can pay for this job",
  "this job is not waiting for payment",
  "payment is not due",
  "the payment window has closed",
  "the price breakdown does not add up",
  "payment is on hold",
]);

function checkoutError(message: string | undefined): string {
  const text = message ?? "";
  for (const known of knownErrors) {
    if (text.includes(known)) return known;
  }
  return "The card checkout could not be started.";
}

export async function startCheckout(formData: FormData) {
  await connection();
  const jobId = String(formData.get("jobId") ?? "");
  const origin = requestOrigin(await headers());
  if (
    newLiveChargeDecision({
      paymentsMode: paymentsMode(process.env.PAYMENTS_MODE),
      paidBookings: process.env.PAID_BOOKINGS_ENABLED,
    }) === "block"
  ) {
    redirect(`/jobs/${jobId}?error=${encodeURIComponent(PAID_BOOKINGS_UNAVAILABLE)}`);
  }
  const supabase = await createClient();
  const prepared = await supabase.rpc("prepare_checkout", { target_job: jobId });
  if (prepared.error || !prepared.data) {
    redirect(`/jobs/${jobId}?error=${encodeURIComponent(checkoutError(prepared.error?.message))}`);
  }

  const row = prepared.data as {
    attempt: number;
    amount_cents: number;
    driver_id: string;
    due_at: string;
  };
  const priced = await supabase
    .from("jobs")
    .select("service, driver_pay_cents, platform_fee_cents, service_fee_cents")
    .eq("id", jobId)
    .maybeSingle();
  const offerCents = (priced.data?.driver_pay_cents ?? 0) + (priced.data?.platform_fee_cents ?? 0);
  const processingCents = priced.data?.service_fee_cents ?? 0;
  const expiresAt = checkoutExpiresAt(new Date(row.due_at).getTime(), new Date().getTime());
  const user = await supabase.auth.getUser();
  const profile = user.data.user
    ? await supabase.from("profiles").select("email").eq("id", user.data.user.id).maybeSingle()
    : null;
  const customerEmail = checkoutCustomerEmail(profile?.data?.email);
  let sessionId = "";
  let sessionUrl: string | null = null;
  let checkoutLive = false;
  try {
    const session = await getStripe().checkout.sessions.create(
      {
        mode: "payment",
        // Card only. Stripe rejects a static method list and rejects allowed plus excluded together.
        // Link is a wallet, so it stays off through wallet_options.
        excluded_payment_method_types: [...checkoutExcludedPaymentMethods],
        wallet_options: { link: { display: "never" } },
        line_items: checkoutLines(row.amount_cents, offerCents, processingCents),
        payment_method_options: {
          card: { request_incremental_authorization: "if_available" },
        },
        payment_intent_data: {
          capture_method: "manual",
          metadata: { job_id: jobId, driver_id: row.driver_id },
        },
        metadata: { job_id: jobId, driver_id: row.driver_id, attempt: String(row.attempt) },
        ...(customerEmail ? { customer_email: customerEmail } : {}),
        expires_at: expiresAt,
        success_url: `${origin}/jobs/${jobId}?paid=return`,
        cancel_url: `${origin}/jobs/${jobId}?paid=cancel`,
      },
      { idempotencyKey: `checkout:${jobId}:${row.attempt}` },
    );
    sessionId = session.id;
    sessionUrl = session.url;
    checkoutLive = session.livemode;
  } catch {
    redirect(`/jobs/${jobId}?error=${encodeURIComponent("The card checkout could not be started.")}`);
  }

  let saved = false;
  try {
    const service = createServiceClient();
    const recorded = await service.rpc("record_checkout_session", {
      target_job: jobId,
      session_id: sessionId,
      attempt: row.attempt,
    });
    if (!recorded.error) {
      const marked = await service.rpc("note_stripe_livemode", { target_job: jobId, live: checkoutLive });
      saved = !marked.error;
    }
  } catch {
    saved = false;
  }
  if (!saved || !sessionUrl) {
    if (sessionId) {
      try {
        await getStripe().checkout.sessions.expire(sessionId);
      } catch {
        // The customer does not receive this Checkout page. A card approval for a job that is no longer waiting is released.
      }
    }
    redirect(`/jobs/${jobId}?error=${encodeURIComponent("The card checkout could not be started.")}`);
  }
  return {
    ok: true as const,
    url: sessionUrl,
    attempt: row.attempt,
    totalCents: row.amount_cents,
    service: typeof priced.data?.service === "string" ? priced.data.service : "",
    live: checkoutLive,
  };
}
