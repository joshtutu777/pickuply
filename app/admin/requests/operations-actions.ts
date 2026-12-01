"use server";

import { headers } from "next/headers";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { addressArea, emergencyDispatchMessage } from "@/lib/admin/booking-operations";
import { parseDollarsToCents } from "@/lib/money";
import { stripeForJob } from "@/lib/payments/recorded-client";
import { createReplacementCheckout } from "@/lib/payments/replacement-runner";
import { authorizationStillCovers, replacementPricePath } from "@/lib/payments/replacement-flow";
import { sendSms } from "@/lib/sms";
import { createClient } from "@/lib/supabase/server";

function jobPath(jobId: string, error: string): never {
  redirect(`/admin/requests/${jobId}?error=${encodeURIComponent(error)}`);
  throw new Error(error);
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
  let intent;
  try {
    intent = await (await stripeForJob(jobId)).paymentIntents.retrieve(payment.payment_intent_id);
  } catch (error) {
    jobPath(jobId, error instanceof Error ? error.message : "The card hold could not be checked.");
  }
  const preview = await supabase.rpc("price_breakdown", { mode: "forward", amount_cents: bid });
  if (preview.error || !preview.data) jobPath(jobId, preview.error?.message ?? "The price could not be checked.");
  const breakdown = preview.data as { customer_total_cents: number; offer_cents: number; service_fee_cents: number };
  const path = replacementPricePath(job.price_cents, breakdown.customer_total_cents);
  if (path === "invalid") jobPath(jobId, "The price could not be checked.");
  if (path === "lower") jobPath(jobId, "A lower total waits until capture can charge that total. The booking was not changed.");
  const covered = authorizationStillCovers({
    status: intent.status,
    captureBefore: payment.capture_before,
    authorizedCents: intent.amount,
    nextTotalCents: path === "higher" ? job.price_cents : breakdown.customer_total_cents,
    now: new Date(),
  });
  if (!covered.ok) jobPath(jobId, covered.reason);

  if (path === "same") {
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

  const started = await supabase.rpc("begin_higher_price_replacement", {
    target_job: jobId,
    new_driver: driverId,
    bid_cents: bid,
    reason,
    next_date: nextDate,
    make_asap: asap,
    instructions,
  });
  if (started.error || !started.data) jobPath(jobId, started.error?.message ?? "The replacement could not be started.");
  const headerList = await headers();
  const host = headerList.get("x-forwarded-host") ?? headerList.get("host") ?? "";
  const proto = headerList.get("x-forwarded-proto") ?? "https";
  const origin = host ? `${proto}://${host}` : "";
  let sessionId = "";
  let checkoutUrl = "";
  try {
    const checkout = await createReplacementCheckout({
      requestId: started.data,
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
  } catch (error) {
    if (sessionId) {
      await (await stripeForJob(jobId)).checkout.sessions.expire(sessionId).catch(() => undefined);
    }
    await supabase.rpc("cancel_replacement_authorization", { target_request: started.data });
    jobPath(jobId, error instanceof Error ? error.message : "The card checkout could not be started.");
  }
  redirect(`/admin/requests/${jobId}?replacement=${encodeURIComponent(checkoutUrl)}`);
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
