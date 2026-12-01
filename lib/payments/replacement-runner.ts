import "server-only";

import { checkoutExcludedPaymentMethods, checkoutLines } from "@/lib/payments/checkout-lines";
import { replacementAuthorizationStep, type ReplacementSession } from "@/lib/payments/replacement-flow";
import { getStripeForRecordedMode } from "@/lib/stripe";
import { sendSms } from "@/lib/sms";
import { createServiceClient } from "@/lib/supabase/service";

type OpenReplacement = {
  request_id: string;
  job_id: string;
  status: "awaiting_authorization" | "attached" | "completed";
  checkout_session_id: string | null;
  previous_payment_intent_id: string;
  payment_intent_id: string | null;
  price_cents: number;
  stripe_livemode: boolean;
  customer_id: string;
  replacement_driver_id: string;
  customer_notice: string | null;
  driver_notice: string | null;
  notices_sent_at: string | null;
};

async function sessionState(livemode: boolean, sessionId: string): Promise<ReplacementSession | null> {
  const stripe = getStripeForRecordedMode(livemode);
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  const intentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null;
  if (!intentId) {
    return {
      status: session.status === "expired" ? "expired" : session.status === "complete" ? "complete" : "open",
      paymentStatus: session.payment_status ?? "unpaid",
      amountCents: session.amount_total,
      paymentIntentId: null,
      chargeId: null,
      captureBefore: null,
      intentStatus: null,
    };
  }
  const intent = await stripe.paymentIntents.retrieve(intentId);
  const charge = typeof intent.latest_charge === "string" ? intent.latest_charge : intent.latest_charge?.id ?? null;
  return {
    status: session.status === "expired" ? "expired" : session.status === "complete" ? "complete" : "open",
    paymentStatus: session.payment_status ?? "unpaid",
    amountCents: intent.amount,
    paymentIntentId: intent.id,
    chargeId: charge,
    captureBefore: null,
    intentStatus: intent.status,
  };
}

async function releasePrevious(livemode: boolean, paymentIntentId: string): Promise<boolean> {
  const stripe = getStripeForRecordedMode(livemode);
  try {
    const current = await stripe.paymentIntents.retrieve(paymentIntentId);
    if (current.status === "canceled") return true;
    await stripe.paymentIntents.cancel(paymentIntentId, {}, { idempotencyKey: `cancel:${paymentIntentId}` });
    return true;
  } catch {
    const current = await stripe.paymentIntents.retrieve(paymentIntentId);
    return current.status === "canceled";
  }
}

/** Watches replacement checkouts. It does not capture a card. */
export async function scanReplacementAuthorizations(): Promise<{ checked: number; state: string }> {
  const supabase = createServiceClient();
  const open = await supabase.rpc("open_higher_price_replacements");
  if (open.error) return { checked: 0, state: "waiting" };
  const rows = (open.data ?? []) as OpenReplacement[];
  for (const row of rows) {
    try {
      const step =
        row.status === "awaiting_authorization" && row.checkout_session_id
          ? replacementAuthorizationStep(row, await sessionState(row.stripe_livemode, row.checkout_session_id))
          : replacementAuthorizationStep(row, null);
      if (step === "expire") {
        await supabase.rpc("expire_replacement_authorization", { target_request: row.request_id });
        continue;
      }
      if (step === "attach") {
        const session = await sessionState(row.stripe_livemode, row.checkout_session_id ?? "");
        if (!session?.paymentIntentId || session.amountCents == null) continue;
        const attached = await supabase.rpc("attach_higher_price_replacement", {
          target_request: row.request_id,
          next_payment_intent: session.paymentIntentId,
          next_charge_id: session.chargeId,
          amount_cents: session.amountCents,
          next_capture_before: session.captureBefore,
        });
        if (attached.error || !attached.data) continue;
        const released = await releasePrevious(row.stripe_livemode, attached.data);
        if (!released) continue;
        await supabase.rpc("finish_replacement_authorization", { target_request: row.request_id });
      }
      if (step === "release") {
        const released = await releasePrevious(row.stripe_livemode, row.previous_payment_intent_id);
        if (!released) continue;
        await supabase.rpc("finish_replacement_authorization", { target_request: row.request_id });
      }
    } catch {
      continue;
    }
  }

  const pending = await supabase.rpc("open_higher_price_replacements");
  const notices = ((pending.data ?? []) as OpenReplacement[]).filter((row) => row.status === "completed" && !row.notices_sent_at);
  const settings = await supabase.from("platform_settings").select("sms_enabled").eq("id", 1).maybeSingle();
  for (const row of notices) {
    const claimed = await supabase.rpc("mark_replacement_notices_sent", { target_request: row.request_id });
    if (claimed.data !== true) continue;
    if (!settings.data?.sms_enabled) continue;
    const people = await supabase.from("profiles").select("id, phone").in("id", [row.customer_id, row.replacement_driver_id]);
    for (const person of people.data ?? []) {
      const digits = (person.phone ?? "").replace(/\D/g, "");
      const phone = digits.length === 10 ? `+1${digits}` : digits.length === 11 && digits.startsWith("1") ? `+${digits}` : "";
      const body = person.id === row.customer_id ? row.customer_notice : row.driver_notice;
      if (phone && body) await sendSms(phone, body);
    }
  }
  return { checked: rows.length, state: "done" };
}

export async function createReplacementCheckout(input: {
  requestId: string;
  jobId: string;
  amountCents: number;
  offerCents: number;
  processingCents: number;
  livemode: boolean;
  origin: string;
}): Promise<{ id: string; url: string }> {
  const stripe = getStripeForRecordedMode(input.livemode);
  const session = await stripe.checkout.sessions.create(
    {
      mode: "payment",
      excluded_payment_method_types: [...checkoutExcludedPaymentMethods],
      wallet_options: { link: { display: "never" } },
      line_items: checkoutLines(input.amountCents, input.offerCents, input.processingCents),
      payment_method_options: {
        card: { request_incremental_authorization: "if_available" },
      },
      payment_intent_data: {
        capture_method: "manual",
        metadata: { purpose: "replacement_authorization", replacement_request_id: input.requestId },
      },
      metadata: { purpose: "replacement_authorization", replacement_request_id: input.requestId },
      expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
      success_url: `${input.origin}/jobs/${input.jobId}?replacement=return`,
      cancel_url: `${input.origin}/jobs/${input.jobId}?replacement=cancel`,
    },
    { idempotencyKey: `replacement-auth:${input.requestId}:${input.amountCents}` },
  );
  if (!session.url || !session.id) throw new Error("The card checkout could not be started.");
  return { id: session.id, url: session.url };
}
