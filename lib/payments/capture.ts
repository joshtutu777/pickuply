import "server-only";

import type Stripe from "stripe";
import { sendEmail } from "@/lib/email";
import { buildReceiptText } from "@/lib/payments/receipt";
import { captureAmountToCollect } from "@/lib/payments/replacement-flow";
import { stripeForJob } from "@/lib/payments/recorded-client";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

type CaptureContext = {
  payment_intent_id: string;
  charge_id: string | null;
  amount_cents: number;
  kind: "full" | "trip" | "late_cancel";
  capture_before: string | null;
  service_fee_cents: number | null;
  expired: boolean;
};

async function stripeFeeCents(
  chargeId: string | null,
  stripe: Stripe,
): Promise<{ fee: number | null; availableOn: string | null }> {
  if (!chargeId) return { fee: null, availableOn: null };
  const charge = await stripe.charges.retrieve(chargeId, { expand: ["balance_transaction"] });
  const balance = charge.balance_transaction;
  if (!balance || typeof balance === "string") return { fee: null, availableOn: null };
  return {
    fee: balance.fee,
    availableOn: balance.available_on ? new Date(balance.available_on * 1000).toISOString() : null,
  };
}

async function chargeIdFromIntent(intent: Stripe.PaymentIntent): Promise<string | null> {
  const latest = intent.latest_charge;
  return typeof latest === "string" ? latest : latest?.id ?? null;
}

export type CaptureOutcome = {
  captured: boolean;
  live: boolean;
  amountCents: number;
};

export async function captureReadyPayment(jobId: string): Promise<CaptureOutcome> {
  const skipped = { captured: false, live: false, amountCents: 0 };
  const supabase = createServiceClient();
  const context = await supabase.rpc("capture_context", { target_job: jobId });
  if (context.error) throw new Error("The payment could not be checked.");
  const row = context.data as CaptureContext | null;
  if (!row) return skipped;
  if (row.expired) {
    await supabase.rpc("note_capture_expired", { target_job: jobId });
    return skipped;
  }
  if (row.kind !== "full") return skipped;

  const stripe = await stripeForJob(jobId);
  const existing = await stripe.paymentIntents.retrieve(row.payment_intent_id);
  const amountToCapture = captureAmountToCollect(row.amount_cents, existing.amount);
  const intent =
    existing.status !== "requires_capture"
      ? existing
      : amountToCapture == null
        ? await stripe.paymentIntents.capture(
            row.payment_intent_id,
            {},
            { idempotencyKey: `capture:${row.payment_intent_id}:full` },
          )
        : await stripe.paymentIntents.capture(
            row.payment_intent_id,
            { amount_to_capture: amountToCapture },
            { idempotencyKey: `capture:${row.payment_intent_id}:${amountToCapture}` },
          );
  if (intent.status !== "succeeded") return skipped;

  const chargeId = (await chargeIdFromIntent(intent)) ?? row.charge_id;
  const balance = await stripeFeeCents(chargeId, stripe);
  const recorded = await supabase.rpc("record_capture", {
    target_job: jobId,
    amount_cents: row.amount_cents,
    kind: row.kind,
    stripe_fee: balance.fee,
  });
  if (recorded.error) throw new Error("The capture could not be recorded.");
  await supabase.rpc("post_driver_earnings", {
    target_job: jobId,
    available_on: balance.availableOn,
  });
  await sendReceipt(jobId);
  const payment = await supabase.from("job_payments").select("stripe_livemode").eq("job_id", jobId).maybeSingle();
  return {
    captured: row.kind === "full",
    live: payment.data?.stripe_livemode === true,
    amountCents: row.amount_cents,
  };
}

export async function syncStripeFees(): Promise<void> {
  const supabase = createServiceClient();
  const missing = await supabase.rpc("payments_missing_stripe_fee");
  if (missing.error) return;
  for (const row of (missing.data ?? []) as { job_id: string; charge_id: string }[]) {
    const fee = await stripeFeeCents(row.charge_id, await stripeForJob(row.job_id));
    if (fee.fee == null) continue;
    await supabase.rpc("record_stripe_fee", { target_job: row.job_id, stripe_fee: fee.fee });
    if (fee.availableOn) {
      await supabase.rpc("post_driver_earnings", { target_job: row.job_id, available_on: fee.availableOn });
    }
  }
}

export async function releaseCustomerAuthorization(jobId: string): Promise<"free" | "released"> {
  const user = await createClient();
  const started = await user.rpc("begin_customer_cancel", { target_job: jobId });
  if (started.error || !started.data) {
    throw new Error(started.error?.message ?? "This job could not be cancelled.");
  }
  const row = started.data as {
    outcome: "free" | "release" | "late_cancel";
    payment_intent_id: string | null;
    checkout_session_id?: string | null;
  };
  if (row.outcome === "late_cancel" || row.outcome === "release") {
    await releaseUncapturedHold(jobId);
    return "released";
  }
  if (row.outcome === "free") {
    if (row.checkout_session_id || row.payment_intent_id) {
      try {
        const stripe = await stripeForJob(jobId);
        if (row.checkout_session_id) await stripe.checkout.sessions.expire(row.checkout_session_id);
        if (row.payment_intent_id) {
          const intent = await stripe.paymentIntents.retrieve(row.payment_intent_id);
          if (intent.status !== "canceled" && intent.status !== "succeeded") {
            await stripe.paymentIntents.cancel(
              row.payment_intent_id,
              {},
              { idempotencyKey: `cancel:${row.payment_intent_id}` },
            );
          }
        }
      } catch {
        // The job is already cancelled. A later card approval is released by the payment webhook.
      }
    }
    return "free";
  }

  return "free";
}

type ReleaseRow = {
  job_id: string;
  payment_intent_id: string | null;
};

export async function releaseUncapturedHold(jobId: string): Promise<void> {
  const supabase = createServiceClient();
  const job = await supabase
    .from("jobs")
    .select("status, payment_status, captured_cents, assigned_driver_id")
    .eq("id", jobId)
    .maybeSingle();
  if (job.error) throw new Error("The card hold could not be checked.");
  const row = job.data;
  const releasable =
    row != null &&
    row.captured_cents == null &&
    row.payment_status === "authorized" &&
    (row.status === "cancelled" || (row.status === "open" && row.assigned_driver_id == null));
  if (!releasable) return;

  const stored = await supabase.rpc("stored_payment_intent", { target_job: jobId });
  if (stored.error) {
    if (stored.error.message.includes("stored_payment_intent")) return;
    throw new Error("The card hold could not be checked.");
  }
  let intentId = stored.data;
  if (!intentId) {
    const payment = await supabase.from("job_payments").select("checkout_session_id").eq("job_id", jobId).maybeSingle();
    if (payment.error) throw new Error("The card hold could not be checked.");
    const sessionId = payment.data?.checkout_session_id;
    if (sessionId?.startsWith("cs_")) {
      const session = await (await stripeForJob(jobId)).checkout.sessions.retrieve(sessionId);
      const paymentIntent = session.payment_intent;
      intentId = typeof paymentIntent === "string" ? paymentIntent : paymentIntent?.id ?? null;
    }
  }
  if (!intentId) {
    const flagged = await supabase.rpc("flag_missing_payment_intent", { target_job: jobId });
    if (flagged.error && !flagged.error.message.includes("flag_missing_payment_intent")) {
      throw new Error("The card hold could not be flagged for review.");
    }
    return;
  }

  const stripe = await stripeForJob(jobId);
  let intent = await stripe.paymentIntents.retrieve(intentId);
  if (intent.status === "succeeded") return;
  if (intent.status !== "canceled") {
    intent = await stripe.paymentIntents.cancel(intentId, {}, { idempotencyKey: `cancel:${intentId}` });
  }
  if (intent.status !== "canceled") return;

  const noted = await supabase.rpc("release_uncaptured_hold", { target_job: jobId });
  if (noted.error && !noted.error.message.includes("release_uncaptured_hold")) {
    throw new Error("The card hold could not be released.");
  }
}

export async function releaseHeldAuthorizations(): Promise<void> {
  const supabase = createServiceClient();
  const ready = await supabase.rpc("jobs_to_release_authorization");
  if (ready.error) {
    if (ready.error.message.includes("jobs_to_release_authorization")) return;
    throw new Error("Card holds to release could not be listed.");
  }
  for (const row of (ready.data ?? []) as ReleaseRow[]) {
    try {
      await releaseUncapturedHold(row.job_id);
    } catch (error) {
      console.error(
        "hold release will retry",
        row.job_id,
        error instanceof Error ? error.message : "unknown",
      );
    }
  }
}

async function sendReceipt(jobId: string): Promise<void> {
  const supabase = createServiceClient();
  const [{ data: job }, { data: payment }, { data: privateRow }] = await Promise.all([
    supabase
      .from("jobs")
      .select("service, customer_id, assigned_driver_id, driver_pay_cents, platform_fee_cents, service_fee_cents, price_cents, trip_fee_cents, captured_cents, refunded_cents, payment_status, updated_at")
      .eq("id", jobId)
      .maybeSingle(),
    supabase.from("job_payments").select("captured_at").eq("job_id", jobId).maybeSingle(),
    supabase.from("job_private").select("customer_email").eq("job_id", jobId).maybeSingle(),
  ]);
  if (!job) return;
  let driverName: string | null = null;
  if (job.assigned_driver_id) {
    const { data: profile } = await supabase.from("profiles").select("full_name").eq("id", job.assigned_driver_id).maybeSingle();
    driverName = profile?.full_name?.split(" ")[0] ?? null;
  }
  const when = payment?.captured_at ?? job.updated_at;
  const text = buildReceiptText({
    jobId,
    service: job.service,
    when: new Date(when).toISOString().slice(0, 10),
    driverFirstName: driverName,
    driverSubtotalCents:
      job.driver_pay_cents == null ? null : job.driver_pay_cents + (job.platform_fee_cents ?? 0),
    serviceFeeCents: job.service_fee_cents,
    totalCents: job.price_cents,
    tripFeeCents: job.trip_fee_cents,
    capturedCents: job.captured_cents,
    refundedCents: job.refunded_cents ?? 0,
    paymentStatus: job.payment_status,
  });
  if (privateRow?.customer_email) {
    await sendEmail(privateRow.customer_email, "Your Pickuply receipt", text);
  }
}
