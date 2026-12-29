"use server";

import { connection } from "next/server";
import { redirect } from "next/navigation";
import { startCheckout } from "@/app/jobs/pay/actions";
import { MARKET_BOOKINGS_PAUSED } from "@/lib/markets/rules";
import { scheduleBookingTexts } from "@/lib/notifications/schedule-flush";
import { createClient } from "@/lib/supabase/server";

function offerError(message: string): string {
  if (message.includes(MARKET_BOOKINGS_PAUSED)) return MARKET_BOOKINGS_PAUSED;
  if (message.includes("no longer available")) return "That offer is no longer available. Choose another driver.";
  if (message.includes("job already taken")) return "This request already has a driver.";
  if (message.includes("sign in required")) return "Sign in to continue to payment.";
  return "We couldn't start payment. Please try again.";
}

/** Choose the driver and open Stripe Checkout. A failed checkout stays on the request so they can retry. */
export async function selectAndPay(formData: FormData) {
  await connection();
  const jobId = String(formData.get("jobId") ?? "");
  const offerId = String(formData.get("offerId") ?? "");
  const supabase = await createClient();
  const chosen = await supabase.rpc("choose_offer", { target_offer: offerId });
  if (chosen.error) {
    const text = chosen.error.message ?? "";
    if (!text.includes("job already taken") && !text.includes("no longer available")) {
      redirect(`/jobs/${jobId}?error=${encodeURIComponent(offerError(text))}`);
    }
    const user = await supabase.auth.getUser();
    const job = await supabase.from("jobs").select("status, payment_status, customer_id").eq("id", jobId).maybeSingle();
    const mine = job.data?.customer_id === user.data.user?.id;
    const paying = job.data?.status === "assigned" && (job.data.payment_status === "awaiting_payment" || job.data.payment_status === "failed");
    if (!mine || !paying) redirect(`/jobs/${jobId}?error=${encodeURIComponent(offerError(text))}`);
  } else {
    scheduleBookingTexts();
  }
  const checkout = await startCheckout(formData);
  if (!checkout.ok) redirect(`/jobs/${jobId}?error=${encodeURIComponent(checkout.message)}`);
  redirect(checkout.url);
}

export async function chooseOffer(formData: FormData) {
  await selectAndPay(formData);
}
