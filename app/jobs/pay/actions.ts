"use server";

import { connection } from "next/server";
import { headers } from "next/headers";
import { checkoutExpiresAt } from "@/lib/payments/checkout-expiry";
import { checkoutFailureRecord, standardCheckoutParams } from "@/lib/payments/checkout-session";
import { requestOrigin } from "@/lib/payments/connect";
import { MARKET_BOOKINGS_PAUSED } from "@/lib/markets/rules";
import { newBookingChargeDecision, newLiveChargeDecision, PAID_BOOKINGS_UNAVAILABLE } from "@/lib/payments/paid-bookings";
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
  "checkout attempt does not match",
]);

type PreparedCheckout = {
  attempt: number;
  amount_cents: number;
  driver_id: string;
  due_at: string;
  session_id?: string | null;
  in_flight?: boolean;
};

function checkoutError(message: string | undefined): string {
  const text = message ?? "";
  if (text.includes(MARKET_BOOKINGS_PAUSED)) return MARKET_BOOKINGS_PAUSED;
  if (text.includes("the payment window has closed")) return "The payment window has closed. Choose a driver again to start a new one.";
  if (text.includes("this job is not waiting for payment") || text.includes("payment is not due")) return "This request is not waiting for payment.";
  if (text.includes("the price breakdown does not add up")) return "The price could not be confirmed. Please try again.";
  if (text.includes("sign in required")) return "Sign in to continue to payment.";
  if (text.includes("only the customer can pay")) return "Only the customer can pay for this request.";
  if (text.includes("payment is on hold")) return "Payment is already in progress. Wait a moment and try again.";
  if ([...knownErrors].some((known) => text.includes(known))) return "The card checkout could not be started. You can try again.";
  return "The card checkout could not be started. You can try again.";
}

function logCheckoutFailure(jobId: string, attempt: number | null, operation: "create_session" | "save_session" | "resume_session" | "expire_session" | "wait_for_session", error?: unknown) {
  console.error(JSON.stringify(checkoutFailureRecord({
    jobId,
    attempt,
    operation,
    at: new Date().toISOString(),
    error,
  })));
}

async function releaseClaim(jobId: string, attempt: number) {
  const supabase = await createClient();
  await supabase.rpc("release_checkout_claim", { target_job: jobId, attempt });
}

async function savedSessionId(jobId: string): Promise<string | null> {
  const service = createServiceClient();
  const saved = await service.from("job_payments").select("checkout_session_id").eq("job_id", jobId).maybeSingle();
  return typeof saved.data?.checkout_session_id === "string" ? saved.data.checkout_session_id : null;
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type CheckoutResult =
  | { ok: true; url: string; attempt: number; totalCents: number; service: string; live: boolean }
  | { ok: false; message: string };

function failed(message: string): CheckoutResult {
  return { ok: false, message };
}

async function noteStep(jobId: string, event: string, detail: { reason?: string; attempt?: number } = {}) {
  try {
    const supabase = await createClient();
    await supabase.rpc("record_booking_event", { target_job: jobId, event_name: event, detail });
  } catch {
    return;
  }
}

export async function recordPaymentView(jobId: string) {
  await connection();
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return;
  await noteStep(jobId, "payment_screen_viewed");
}

export async function startCheckout(formData: FormData): Promise<CheckoutResult> {
  await connection();
  const jobId = String(formData.get("jobId") ?? "");
  const origin = requestOrigin(await headers());
  await noteStep(jobId, "checkout_clicked");
  if (
    newLiveChargeDecision({
      paymentsMode: paymentsMode(process.env.PAYMENTS_MODE),
      paidBookings: process.env.PAID_BOOKINGS_ENABLED,
    }) === "block"
  ) {
    await noteStep(jobId, "checkout_failed", { reason: "payments_unavailable" });
    return failed(PAID_BOOKINGS_UNAVAILABLE);
  }
  const supabase = await createClient();
  const market = await supabase.rpc("job_accepts_new_payment", { target_job: jobId });
  const decision = newBookingChargeDecision({
    paymentsMode: paymentsMode(process.env.PAYMENTS_MODE),
    paidBookings: process.env.PAID_BOOKINGS_ENABLED,
    marketOpen: market.error ? null : market.data,
  });
  if (decision === "global_block") return failed(PAID_BOOKINGS_UNAVAILABLE);
  if (decision === "market_block") {
    // The same answer covers a job that belongs to someone else.
    const own = market.error ? null : await supabase.from("jobs").select("customer_id").eq("id", jobId).maybeSingle();
    const user = own?.data ? await supabase.auth.getUser() : null;
    const message = market.error
      ? checkoutError(undefined)
      : user?.data.user && own?.data?.customer_id === user.data.user.id
        ? MARKET_BOOKINGS_PAUSED
        : checkoutError("only the customer can pay");
    await noteStep(jobId, "checkout_failed", { reason: message });
    return failed(message);
  }
  const prepared = await supabase.rpc("prepare_checkout", { target_job: jobId });
  if (prepared.error || !prepared.data) {
    const message = checkoutError(prepared.error?.message);
    await noteStep(jobId, "checkout_failed", { reason: message });
    return failed(message);
  }

  let row = prepared.data as PreparedCheckout;
  const priced = await supabase
    .from("jobs")
    .select("service, driver_pay_cents, platform_fee_cents, service_fee_cents")
    .eq("id", jobId)
    .maybeSingle();
  const offerCents = (priced.data?.driver_pay_cents ?? 0) + (priced.data?.platform_fee_cents ?? 0);
  const processingCents = priced.data?.service_fee_cents ?? 0;
  const user = await supabase.auth.getUser();
  const profile = user.data.user
    ? await supabase.from("profiles").select("email").eq("id", user.data.user.id).maybeSingle()
    : null;
  const customerEmail = profile?.data?.email;

  if (row.in_flight) {
    for (let tryNumber = 0; tryNumber < 20; tryNumber += 1) {
      const sessionId = await savedSessionId(jobId);
      if (sessionId) {
        row = { ...row, session_id: sessionId, in_flight: false };
        break;
      }
      await wait(500);
    }
    if (!row.session_id) {
      logCheckoutFailure(jobId, row.attempt, "wait_for_session");
      await noteStep(jobId, "checkout_failed", { reason: "wait_for_session", attempt: row.attempt });
      return failed("The card checkout could not be started. You can try again.");
    }
  }

  if (row.session_id) {
    try {
      const existing = await getStripe().checkout.sessions.retrieve(row.session_id);
      if (existing.status === "open" && existing.url?.startsWith("https://")) {
        return {
          ok: true as const,
          url: existing.url,
          attempt: row.attempt,
          totalCents: row.amount_cents,
          service: typeof priced.data?.service === "string" ? priced.data.service : "",
          live: existing.livemode,
        };
      }
      if (existing.status === "complete") {
        return {
          ok: true,
          url: `${origin}/jobs/${jobId}?paid=return`,
          attempt: row.attempt,
          totalCents: row.amount_cents,
          service: typeof priced.data?.service === "string" ? priced.data.service : "",
          live: existing.livemode,
        };
      }
      if (existing.status !== "expired") {
        logCheckoutFailure(jobId, row.attempt, "resume_session");
        await noteStep(jobId, "checkout_failed", { reason: "resume_session", attempt: row.attempt });
        return failed("The card checkout could not be started. You can try again.");
      }
      const advanced = await supabase.rpc("advance_expired_checkout", {
        target_job: jobId,
        stale_session: row.session_id,
      });
      if (advanced.error || !advanced.data) {
        const message = checkoutError(advanced.error?.message);
        await noteStep(jobId, "checkout_failed", { reason: message, attempt: row.attempt });
        return failed(message);
      }
      row = advanced.data as PreparedCheckout;
      if (row.in_flight || row.session_id) {
        await noteStep(jobId, "checkout_failed", { reason: "resume_session", attempt: row.attempt });
        return failed("The card checkout could not be started. You can try again.");
      }
    } catch (error) {
      logCheckoutFailure(jobId, row.attempt, "resume_session", error);
      await noteStep(jobId, "checkout_failed", { reason: "resume_session", attempt: row.attempt });
      return failed("The card checkout could not be started. You can try again.");
    }
  }

  const expiresAt = checkoutExpiresAt(new Date(row.due_at).getTime(), Date.now());
  let sessionId = "";
  let sessionUrl: string | null = null;
  let checkoutLive = false;
  try {
    const session = await getStripe().checkout.sessions.create(
      standardCheckoutParams({
        jobId,
        driverId: row.driver_id,
        attempt: row.attempt,
        amountCents: row.amount_cents,
        offerCents,
        processingCents,
        expiresAt,
        origin,
        customerEmail,
      }),
      { idempotencyKey: `checkout:${jobId}:${row.attempt}` },
    );
    sessionId = session.id;
    sessionUrl = session.url;
    checkoutLive = session.livemode;
  } catch (error) {
    logCheckoutFailure(jobId, row.attempt, "create_session", error);
    await releaseClaim(jobId, row.attempt);
    await noteStep(jobId, "checkout_failed", { reason: "create_session", attempt: row.attempt });
    return failed("The card checkout could not be started. You can try again.");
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
  } catch (error) {
    logCheckoutFailure(jobId, row.attempt, "save_session", error);
    saved = false;
  }
  if (!saved || !sessionUrl) {
    logCheckoutFailure(jobId, row.attempt, "save_session");
    if (sessionId) {
      try {
        await getStripe().checkout.sessions.expire(sessionId);
      } catch (error) {
        logCheckoutFailure(jobId, row.attempt, "expire_session", error);
      }
    }
    await releaseClaim(jobId, row.attempt);
    await noteStep(jobId, "checkout_failed", { reason: "save_session", attempt: row.attempt });
    return failed("The card checkout could not be started. You can try again.");
  }
  await noteStep(jobId, "checkout_session_created", { attempt: row.attempt });
  return {
    ok: true as const,
    url: sessionUrl,
    attempt: row.attempt,
    totalCents: row.amount_cents,
    service: typeof priced.data?.service === "string" ? priced.data.service : "",
    live: checkoutLive,
  };
}
