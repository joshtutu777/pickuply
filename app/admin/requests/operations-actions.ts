"use server";

import { headers } from "next/headers";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import type Stripe from "stripe";
import { addressArea, emergencyDispatchMessage } from "@/lib/admin/booking-operations";
import { parseDollarsToCents } from "@/lib/money";
import { stripeForJob } from "@/lib/payments/recorded-client";
import { createReplacementCheckout } from "@/lib/payments/replacement-runner";
import {
  authorizationStillCovers,
  classifyIncrementError,
  customerApprovalReady,
  performHigherPriceIncrease,
  readIncrementalSupport,
  replacementPricePath,
  type HigherPriceResult,
} from "@/lib/payments/replacement-flow";
import { sendSms } from "@/lib/sms";
import { createClient } from "@/lib/supabase/server";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type PriceBreakdown = {
  customer_total_cents: number;
  offer_cents: number;
  driver_earnings_cents: number;
  platform_fee_cents: number;
  service_fee_cents: number;
  commission_bps: number;
};

function jobPath(jobId: string, error: string): never {
  redirect(`/admin/requests/${jobId}?error=${encodeURIComponent(error)}`);
  throw new Error(error);
}

export async function previewReplacement(jobId: string, bidDollars: string): Promise<
  | { error: string }
  | {
      path: "same" | "lower" | "higher";
      originalCents: number;
      revisedCents: number;
      additionalCents: number;
      driverEarningsCents: number;
      commissionCents: number;
      processingCents: number;
    }
> {
  await connection();
  const bid = parseDollarsToCents(bidDollars);
  if (!bid) return { error: "Enter the replacement bid in dollars." };
  const supabase = await createClient();
  const [{ data: job }, preview] = await Promise.all([
    supabase.from("jobs").select("price_cents").eq("id", jobId).maybeSingle(),
    supabase.rpc("price_breakdown", { mode: "forward", amount_cents: bid }),
  ]);
  if (!job?.price_cents || preview.error || !preview.data) return { error: "The price could not be checked." };
  const breakdown = preview.data as PriceBreakdown;
  const path = replacementPricePath(job.price_cents, breakdown.customer_total_cents);
  if (path === "invalid") return { error: "The price could not be checked." };
  return {
    path,
    originalCents: job.price_cents,
    revisedCents: breakdown.customer_total_cents,
    additionalCents: Math.max(0, breakdown.customer_total_cents - job.price_cents),
    driverEarningsCents: breakdown.driver_earnings_cents,
    commissionCents: breakdown.platform_fee_cents,
    processingCents: breakdown.service_fee_cents,
  };
}

export async function replaceAssignedDriver(formData: FormData) {
  await connection();
  const jobId = String(formData.get("jobId") ?? "");
  const driverId = String(formData.get("driverId") ?? "");
  const bid = parseDollarsToCents(String(formData.get("bid") ?? ""));
  const reason = String(formData.get("reason") ?? "").trim();
  const nextDate = String(formData.get("date") ?? "");
  const asap = formData.get("asap") === "on";
  const instructions = String(formData.get("instructions") ?? "");
  if (!bid) jobPath(jobId, "Enter the replacement bid in dollars.");
  const supabase = await createClient();
  const [{ data: job }, { data: payment }] = await Promise.all([
    supabase.from("jobs").select("price_cents").eq("id", jobId).maybeSingle(),
    supabase.from("job_payments").select("payment_intent_id, capture_before").eq("job_id", jobId).maybeSingle(),
  ]);
  if (!job?.price_cents || !payment?.payment_intent_id) jobPath(jobId, "The card authorization is not available.");
  let intent: Stripe.PaymentIntent;
  try {
    intent = await (await stripeForJob(jobId)).paymentIntents.retrieve(payment.payment_intent_id, {
      expand: ["latest_charge"],
    });
  } catch (error) {
    jobPath(jobId, error instanceof Error ? error.message : "The card hold could not be checked.");
  }
  const preview = await supabase.rpc("price_breakdown", { mode: "forward", amount_cents: bid });
  if (preview.error || !preview.data) jobPath(jobId, preview.error?.message ?? "The price could not be checked.");
  const breakdown = preview.data as PriceBreakdown;
  const path = replacementPricePath(job.price_cents, breakdown.customer_total_cents);
  if (path === "invalid") jobPath(jobId, "The price could not be checked.");
  const covered = authorizationStillCovers({
    status: intent.status,
    captureBefore: payment.capture_before,
    authorizedCents: intent.amount,
    nextTotalCents: path === "higher" ? job.price_cents : breakdown.customer_total_cents,
    now: new Date(),
  });
  if (!covered.ok) jobPath(jobId, covered.reason);
  if (path === "higher" && intent.amount !== job.price_cents) {
    jobPath(jobId, "The card hold does not match the booking total.");
  }

  if (path === "same" || path === "lower") {
    const replaced = await supabase.rpc("replace_assigned_driver", {
      target_job: jobId,
      new_driver: driverId,
      bid_cents: bid,
      reason,
      next_date: nextDate,
      make_asap: asap,
      instructions,
    });
    if (replaced.error) jobPath(jobId, replaced.error.message);
    redirect(`/admin/requests/${jobId}?saved=1`);
  }

  const approval = customerApprovalReady({
    confirmed: formData.get("customerApproved") === "on",
    messageSelected: String(formData.get("customerMessage") ?? "").length > 0,
    confirmationText: String(formData.get("confirmationText") ?? ""),
    hasEvidence: formData.get("evidence") instanceof File && (formData.get("evidence") as File).size > 0,
  });
  if (!approval.ok) jobPath(jobId, approval.reason);
  const selected = String(formData.get("customerMessage") ?? "");
  const messageId = selected.startsWith("job:") ? selected.slice(4) : null;
  const smsId = selected.startsWith("sms:") ? selected.slice(4) : null;
  if (approval.source === "message" && !uuidPattern.test(messageId ?? smsId ?? "")) {
    jobPath(jobId, "Select the customer's message.");
  }
  let evidencePath: string | null = null;
  if (approval.source === "manual") {
    const file = formData.get("evidence");
    if (!(file instanceof File)) jobPath(jobId, "Upload a screenshot of the customer's approval.");
    const extension = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : file.type === "image/jpeg" ? "jpg" : "";
    if (!extension || file.size > 8_000_000) jobPath(jobId, "Upload a JPG, PNG, or WebP screenshot under 8 MB.");
    evidencePath = `replacement-evidence/${jobId}/${crypto.randomUUID()}.${extension}`;
    const uploaded = await supabase.storage.from("message-files").upload(evidencePath, file, {
      contentType: file.type,
      upsert: false,
    });
    if (uploaded.error) jobPath(jobId, "The screenshot could not be saved.");
  }
  const savedApproval = await supabase.rpc("save_replacement_approval", {
    target_job: jobId,
    new_driver: driverId,
    bid_cents: bid,
    source: approval.source,
    target_message: messageId,
    target_sms: smsId,
    confirmation: String(formData.get("confirmationText") ?? ""),
    evidence: evidencePath,
  });
  if (savedApproval.error || !savedApproval.data) jobPath(jobId, savedApproval.error?.message ?? "The customer approval could not be saved.");
  const approvalId = savedApproval.data as string;

  const headerList = await headers();
  const host = headerList.get("x-forwarded-host") ?? headerList.get("host") ?? "";
  const proto = headerList.get("x-forwarded-proto") ?? "https";
  const origin = host ? `${proto}://${host}` : "";
  const charge = typeof intent.latest_charge === "object" ? intent.latest_charge : null;
  const support = readIncrementalSupport({
    cardStatus: charge?.payment_method_details?.card?.incremental_authorization?.status,
    cardPresentSupported: charge?.payment_method_details?.card_present?.incremental_authorization_supported,
  });
  let requestId = "";
  let checkoutUrl = "";
  let result: HigherPriceResult;
  try {
    result = await performHigherPriceIncrease(
      { originalCents: job.price_cents, revisedCents: breakdown.customer_total_cents, support },
      {
        reserve: async () => {
          const started = await supabase.rpc("begin_authorization_increase", {
            target_job: jobId,
            target_approval: approvalId,
            new_driver: driverId,
            bid_cents: bid,
            reason,
            next_date: nextDate,
            make_asap: asap,
            instructions,
          });
          if (started.error || !started.data) {
            return { ok: false, reason: started.error?.message ?? "A replacement is already in progress." };
          }
          requestId = started.data as string;
          return { ok: true, requestId };
        },
        increment: async () => {
          const stripe = await stripeForJob(jobId);
          try {
            const updated = await stripe.paymentIntents.incrementAuthorization(
              payment.payment_intent_id,
              { amount: breakdown.customer_total_cents },
              { idempotencyKey: `increment:${payment.payment_intent_id}:${breakdown.customer_total_cents}` },
            );
            return { status: updated.status, amount: updated.amount, capturable: updated.amount_capturable, failure: null };
          } catch (error) {
            const failure = classifyIncrementError(error as { code?: string; decline_code?: string });
            const again = await stripe.paymentIntents.retrieve(payment.payment_intent_id);
            return { status: again.status, amount: again.amount, capturable: again.amount_capturable, failure };
          }
        },
        complete: async (id) => {
          const completed = await supabase.rpc("complete_incremental_replacement", {
            target_request: id,
            target_approval: approvalId,
          });
          return completed.error ? { ok: false, reason: completed.error.message } : { ok: true };
        },
        cancel: async (id) => {
          await supabase.rpc("cancel_increasing_replacement", { target_request: id });
        },
        startCheckout: async () => {
          const started = await supabase.rpc("begin_higher_price_replacement", {
            target_job: jobId,
            new_driver: driverId,
            bid_cents: bid,
            reason,
            next_date: nextDate,
            make_asap: asap,
            instructions,
          });
          if (started.error || !started.data) {
            return { ok: false, reason: started.error?.message ?? "The replacement checkout could not be started." };
          }
          let sessionId = "";
          try {
            const checkout = await createReplacementCheckout({
              requestId: started.data as string,
              jobId,
              amountCents: breakdown.customer_total_cents,
              offerCents: breakdown.offer_cents,
              processingCents: breakdown.service_fee_cents,
              livemode: intent.livemode,
              origin,
            });
            sessionId = checkout.id;
            const saved = await supabase.rpc("set_replacement_checkout", {
              target_request: started.data,
              session_id: checkout.id,
            });
            if (saved.error) throw new Error(saved.error.message);
            checkoutUrl = checkout.url;
            return { ok: true as const };
          } catch (error) {
            if (sessionId) await (await stripeForJob(jobId)).checkout.sessions.expire(sessionId).catch(() => undefined);
            await supabase.rpc("cancel_replacement_authorization", { target_request: started.data });
            return { ok: false as const, reason: error instanceof Error ? error.message : "The card checkout could not be started." };
          }
        },
        record: async (attemptResult) => {
          const saved = await supabase.rpc("record_replacement_attempt", {
            target_approval: approvalId,
            result: attemptResult,
          });
          if (saved.error) throw new Error(saved.error.message);
        },
      },
    );
  } catch (error) {
    if (requestId) await supabase.rpc("cancel_increasing_replacement", { target_request: requestId });
    jobPath(jobId, error instanceof Error ? error.message : "The authorization could not be increased.");
  }

  await supabase.rpc("set_replacement_payment_state", {
    target_job: jobId,
    next_status: result.status,
    next_detail: result.detail,
  });
  if (result.checkout && checkoutUrl) {
    redirect(`/admin/requests/${jobId}?replacement=${encodeURIComponent(checkoutUrl)}`);
  }
  if (result.status === "authorization_increase_successful") redirect(`/admin/requests/${jobId}?saved=1`);
  jobPath(jobId, result.detail);
}

export async function editAdminBooking(formData: FormData) {
  await connection();
  const jobId = String(formData.get("jobId") ?? "");
  const pickup = String(formData.get("pickupAddress") ?? "");
  const dropoff = String(formData.get("dropoffAddress") ?? "");
  const pickupArea = addressArea(pickup);
  const dropoffArea = addressArea(dropoff);
  const supabase = await createClient();
  const result = await supabase.rpc("admin_edit_booking", {
    target_job: jobId,
    next_pickup_address: pickup,
    next_dropoff_address: dropoff,
    next_pickup_unit: blankToNull(formData.get("pickupUnit")),
    next_dropoff_unit: blankToNull(formData.get("dropoffUnit")),
    next_contact_name: blankToNull(formData.get("contactName")),
    next_contact_phone: blankToNull(formData.get("contactPhone")),
    next_date: String(formData.get("date") ?? ""),
    make_asap: formData.get("asap") === "on",
    next_description: blankToNull(formData.get("description")),
    next_access_notes: blankToNull(formData.get("accessNotes")),
    next_delivery_notes: blankToNull(formData.get("deliveryNotes")),
    next_pickup_area: pickupArea.area,
    next_dropoff_area: dropoffArea.area,
  });
  if (result.error) jobPath(jobId, result.error.message);
  redirect(`/admin/requests/${jobId}?saved=1`);
}

export async function sendEmergencyDispatch(formData: FormData) {
  await connection();
  const jobId = String(formData.get("jobId") ?? "");
  const driverIds = formData.getAll("driverId").map(String).filter(Boolean);
  const offer = String(formData.get("offer") ?? "");
  const supabase = await createClient();
  const settings = await supabase.from("platform_settings").select("sms_enabled").eq("id", 1).maybeSingle();
  if (!settings.data?.sms_enabled) jobPath(jobId, "Texting is off. No drivers were texted.");
  const { data: job } = await supabase
    .from("jobs")
    .select("pickup_area, dropoff_area, description, preferred_date")
    .eq("id", jobId)
    .maybeSingle();
  if (!job) jobPath(jobId, "The booking was not found.");
  const body = emergencyDispatchMessage({
    pickupArea: job.pickup_area || "the pickup area",
    dropoffArea: job.dropoff_area || "the delivery area",
    description: job.description || "the listed item",
    offerDollars: offer || "the posted price",
    pickupTime: job.preferred_date || "as soon as you can",
  });
  const started = await supabase.rpc("admin_start_dispatch", {
    target_job: jobId,
    driver_ids: driverIds,
    body,
  });
  if (started.error) jobPath(jobId, started.error.message);
  const recipients = (started.data ?? []) as { phone: string | null; included: boolean; recipient_id: string | null }[];
  for (const recipient of recipients) {
    if (!recipient.included || !recipient.phone || !recipient.recipient_id) continue;
    const digits = recipient.phone.replace(/\D/g, "");
    const phone = digits.length === 10 ? `+1${digits}` : digits.length === 11 && digits.startsWith("1") ? `+${digits}` : "";
    if (!phone) continue;
    const sent = await sendSms(phone, body);
    if (sent) await supabase.rpc("admin_mark_dispatch_sent", { target_recipient: recipient.recipient_id });
  }
  redirect(`/admin/requests/${jobId}?saved=1`);
}

function blankToNull(value: FormDataEntryValue | null): string | null {
  const text = String(value ?? "").trim();
  return text ? text : null;
}
