import "server-only";

import type Stripe from "stripe";
import { checkoutExpiresAt } from "@/lib/payments/checkout-expiry";
import { newLiveChargeDecision, PAID_BOOKINGS_UNAVAILABLE } from "@/lib/payments/paid-bookings";
import { paymentsMode } from "@/lib/payments/payments-mode";
import { isTipMetadata, tipCheckoutMatches, tipCheckoutParams } from "@/lib/payments/tip-checkout";
import { getStripe, getStripeForRecordedMode } from "@/lib/stripe";
import { scheduleBookingTexts } from "@/lib/notifications/schedule-flush";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

type TipRow = {
  id: string;
  job_id: string;
  customer_id: string;
  driver_id: string;
  amount_cents: number;
  status: string;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  stripe_livemode: boolean | null;
  checkout_session_id: string | null;
  paid_at: string | null;
  refunded_cents: number;
};

async function stripeFee(chargeId: string | null, stripe: Stripe): Promise<{ fee: number | null; availableOn: string | null }> {
  if (!chargeId) return { fee: null, availableOn: null };
  const charge = await stripe.charges.retrieve(chargeId, { expand: ["balance_transaction"] });
  const balance = charge.balance_transaction;
  if (!balance || typeof balance === "string") return { fee: null, availableOn: null };
  return {
    fee: balance.fee,
    availableOn: balance.available_on ? new Date(balance.available_on * 1000).toISOString() : null,
  };
}

function chargeIdFromIntent(intent: Stripe.PaymentIntent): string | null {
  const latest = intent.latest_charge;
  return typeof latest === "string" ? latest : latest?.id ?? null;
}

export async function confirmTipFromIntent(intent: Stripe.PaymentIntent): Promise<void> {
  if (!isTipMetadata(intent.metadata)) return;
  const tipId = intent.metadata.tip_id;
  const service = createServiceClient();
  const tip = await service.from("job_tips").select("*").eq("id", tipId).maybeSingle();
  const row = tip.data as TipRow | null;
  if (!row) throw new Error("The tip could not be found.");
  if (
    !tipCheckoutMatches({
      metadata: intent.metadata,
      amountCents: intent.amount,
      livemode: intent.livemode,
      expected: {
        tipId: row.id,
        jobId: row.job_id,
        customerId: row.customer_id,
        driverId: row.driver_id,
        amountCents: row.amount_cents,
        livemode: row.stripe_livemode,
      },
    })
  ) {
    throw new Error("The tip payment does not match this booking.");
  }
  if (intent.status === "requires_action") {
    await service.rpc("note_tip_intent", { target_tip: row.id, payment_intent: intent.id, next_status: "requires_action" });
    return;
  }
  if (intent.status !== "succeeded") return;
  const stripe = getStripeForRecordedMode(intent.livemode);
  const chargeId = chargeIdFromIntent(intent);
  const balance = await stripeFee(chargeId, stripe);
  const confirmed = await service.rpc("confirm_tip_payment", {
    target_tip: row.id,
    payment_intent: intent.id,
    charge_id: chargeId,
    fee_cents: balance.fee,
    live: intent.livemode,
    available_on: balance.availableOn,
  });
  if (confirmed.error) throw new Error(confirmed.error.message);
}

export async function confirmTipFromSession(session: Stripe.Checkout.Session): Promise<"paid" | "processing"> {
  if (!isTipMetadata(session.metadata)) return "processing";
  if (session.status !== "complete" || session.payment_status !== "paid") return "processing";
  const intentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  if (!intentId) return "processing";
  const intent = await getStripeForRecordedMode(session.livemode).paymentIntents.retrieve(intentId);
  await confirmTipFromIntent(intent);
  const tipId = session.metadata?.tip_id;
  if (!tipId) return "processing";
  const paid = await createServiceClient().from("job_tips").select("paid_at").eq("id", tipId).maybeSingle();
  if (!paid.data?.paid_at) return "processing";
  scheduleBookingTexts();
  return "paid";
}

export async function handleTipCheckoutSession(session: Stripe.Checkout.Session): Promise<boolean> {
  if (!isTipMetadata(session.metadata)) return false;
  if (session.status === "complete" && session.payment_status === "paid") {
    await confirmTipFromSession(session);
  }
  return true;
}

export async function handleExpiredTipCheckout(session: Stripe.Checkout.Session): Promise<boolean> {
  if (!isTipMetadata(session.metadata)) return false;
  const service = createServiceClient();
  await service.rpc("fail_tip", {
    target_tip: session.metadata?.tip_id,
    payment_intent: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null,
  });
  return true;
}

export async function handleFailedTipIntent(intent: Stripe.PaymentIntent): Promise<boolean> {
  if (!isTipMetadata(intent.metadata)) return false;
  await createServiceClient().rpc("fail_tip", { target_tip: intent.metadata.tip_id, payment_intent: intent.id });
  return true;
}

export async function handleTipRefundEvent(refund: Stripe.Refund): Promise<boolean> {
  const refundId = refund.metadata?.tip_refund_id;
  if (!refundId) return false;
  if (refund.status === "pending") return true;
  const applied = await createServiceClient().rpc("apply_tip_refund", {
    target_refund: refundId,
    stripe_refund_id: refund.id,
    succeeded: refund.status === "succeeded",
  });
  if (applied.error) throw new Error("The tip refund could not be recorded.");
  return true;
}

export async function handleTipDispute(chargeId: string, disputeId: string, open: boolean): Promise<boolean> {
  const service = createServiceClient();
  const tip = await service.from("job_tips").select("id").eq("stripe_charge_id", chargeId).maybeSingle();
  if (!tip.data?.id) return false;
  const noted = await service.rpc("note_tip_dispute", {
    charge_id: chargeId,
    dispute_id: disputeId,
    dispute_open: open,
  });
  if (noted.error) throw new Error("The tip dispute could not be recorded.");
  return true;
}

export async function reconcileTipCheckout(jobId: string): Promise<"paid" | "processing" | "open"> {
  const supabase = await createClient();
  const user = await supabase.auth.getUser();
  const customerId = user.data.user?.id;
  if (!customerId) return "open";
  const tipResult = await supabase
    .from("job_tips")
    .select("id, job_id, customer_id, driver_id, amount_cents, stripe_livemode, checkout_session_id, paid_at")
    .eq("job_id", jobId)
    .eq("customer_id", customerId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const tip = tipResult.data as TipRow | null;
  if (!tip) return "open";
  if (tip.paid_at) return "paid";
  if (!tip.checkout_session_id) return "open";
  let session: Stripe.Checkout.Session;
  try {
    session = await getStripeForRecordedMode(tip.stripe_livemode === true).checkout.sessions.retrieve(tip.checkout_session_id);
  } catch {
    return "processing";
  }
  if (
    !tipCheckoutMatches({
      metadata: session.metadata,
      amountCents: session.amount_total,
      livemode: session.livemode,
      expected: {
        tipId: tip.id,
        jobId: tip.job_id,
        customerId: tip.customer_id,
        driverId: tip.driver_id,
        amountCents: tip.amount_cents,
        livemode: tip.stripe_livemode,
      },
    })
  ) {
    return "processing";
  }
  if (session.status === "expired") {
    await createServiceClient().rpc("fail_tip", {
      target_tip: tip.id,
      payment_intent: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null,
    });
    return "open";
  }
  if (session.status === "complete" && session.payment_status === "paid") {
    const confirmed = await confirmTipFromSession(session);
    return confirmed === "paid" ? "paid" : "processing";
  }
  if (session.status === "open") return "open";
  return "processing";
}

export async function syncReturnedTip(jobId: string): Promise<void> {
  await reconcileTipCheckout(jobId);
}

export async function startTipCheckout(jobId: string, amountCents: number, origin: string): Promise<{ ok: true; url: string } | { ok: false; message: string }> {
  if (
    newLiveChargeDecision({
      paymentsMode: paymentsMode(process.env.PAYMENTS_MODE),
      paidBookings: process.env.PAID_BOOKINGS_ENABLED,
    }) === "block"
  ) {
    return { ok: false, message: PAID_BOOKINGS_UNAVAILABLE };
  }
  const supabase = await createClient();
  const started = await supabase.rpc("begin_tip", { target_job: jobId, amount_cents: amountCents });
  if (started.error || !started.data) {
    return { ok: false, message: started.error?.message ?? "The tip could not be started." };
  }
  const begun = started.data as {
    tip_id: string;
    amount_cents: number;
    driver_id: string;
    checkout_session_id?: string | null;
  };
  const user = await supabase.auth.getUser();
  const customerId = user.data.user?.id;
  if (!customerId) return { ok: false, message: "Sign in to leave a tip." };
  const profile = await supabase.from("profiles").select("email").eq("id", customerId).maybeSingle();
  const service = createServiceClient();

  if (begun.checkout_session_id) {
    try {
      const existing = await getStripe().checkout.sessions.retrieve(begun.checkout_session_id);
      if (existing.status === "open" && existing.url && existing.amount_total === begun.amount_cents) {
        return { ok: true, url: existing.url };
      }
      if (existing.status === "complete") {
        await handleTipCheckoutSession(existing);
        return { ok: false, message: "This tip is already paid." };
      }
      if (existing.status === "open") {
        await getStripe().checkout.sessions.expire(existing.id);
      }
    } catch {
      // A missing session can start a new one.
    }
  }

  const expiresAt = checkoutExpiresAt(Date.now() + 30 * 60 * 1000, Date.now());
  let session: Stripe.Checkout.Session;
  try {
    session = await getStripe().checkout.sessions.create(
      tipCheckoutParams({
        tipId: begun.tip_id,
        jobId,
        driverId: begun.driver_id,
        customerId,
        amountCents: begun.amount_cents,
        expiresAt,
        origin,
        customerEmail: profile.data?.email,
      }),
      { idempotencyKey: `tip-checkout:${begun.tip_id}:${begun.amount_cents}` },
    );
  } catch {
    return { ok: false, message: "The tip checkout could not be started. You can try again." };
  }
  if (!session.url) {
    return { ok: false, message: "The tip checkout could not be started. You can try again." };
  }
  const recorded = await service.rpc("record_tip_checkout", {
    target_tip: begun.tip_id,
    session_id: session.id,
    payment_intent: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null,
    live: session.livemode,
  });
  if (recorded.error) {
    await getStripe().checkout.sessions.expire(session.id).catch(() => undefined);
    return { ok: false, message: "The tip checkout could not be saved. You can try again." };
  }
  return { ok: true, url: session.url };
}

export async function refundTip(tipId: string, amountCents: number, reason: string): Promise<void> {
  const user = await createClient();
  const started = await user.rpc("begin_tip_refund", {
    target_tip: tipId,
    amount_cents: amountCents,
    reason,
  });
  if (started.error || !started.data) {
    throw new Error(started.error?.message ?? "The tip refund could not be started.");
  }
  const row = started.data as { refund_id: string; charge_id: string; amount_cents: number; livemode: boolean | null };
  const stripe = getStripeForRecordedMode(row.livemode === true);
  const refund = await stripe.refunds.create(
    {
      charge: row.charge_id,
      amount: row.amount_cents,
      reverse_transfer: false,
      metadata: { tip_refund_id: row.refund_id },
    },
    { idempotencyKey: `tip-refund:${row.refund_id}` },
  );
  const applied = await createServiceClient().rpc("apply_tip_refund", {
    target_refund: row.refund_id,
    stripe_refund_id: refund.id,
    succeeded: refund.status !== "failed",
  });
  if (applied.error) throw new Error("The tip refund was sent, but it could not be recorded.");
}
