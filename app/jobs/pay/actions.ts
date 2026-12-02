"use server";

import { connection } from "next/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { checkoutExpiresAt } from "@/lib/payments/checkout-expiry";
import { checkoutFailureRecord, standardCheckoutParams } from "@/lib/payments/checkout-session";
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
  for (const known of knownErrors) {
    if (text.includes(known)) return known;
  }
  return "The card checkout could not be started.";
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

function isRedirect(error: unknown): boolean {
  return typeof error === "object" && error !== null && "digest" in error && String((error as { digest?: unknown }).digest).startsWith("NEXT_REDIRECT");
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
      redirect(`/jobs/${jobId}?error=${encodeURIComponent("The card checkout could not be started.")}`);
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
        redirect(`/jobs/${jobId}?paid=return`);
      }
      if (existing.status !== "expired") {
        logCheckoutFailure(jobId, row.attempt, "resume_session");
        redirect(`/jobs/${jobId}?error=${encodeURIComponent("The card checkout could not be started.")}`);
      }
      const advanced = await supabase.rpc("advance_expired_checkout", {
        target_job: jobId,
        stale_session: row.session_id,
      });
      if (advanced.error || !advanced.data) {
        redirect(`/jobs/${jobId}?error=${encodeURIComponent(checkoutError(advanced.error?.message))}`);
      }
      row = advanced.data as PreparedCheckout;
      if (row.in_flight || row.session_id) {
        redirect(`/jobs/${jobId}?error=${encodeURIComponent("The card checkout could not be started.")}`);
      }
    } catch (error) {
      if (isRedirect(error)) throw error;
      logCheckoutFailure(jobId, row.attempt, "resume_session", error);
      redirect(`/jobs/${jobId}?error=${encodeURIComponent("The card checkout could not be started.")}`);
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
