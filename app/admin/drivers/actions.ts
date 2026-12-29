"use server";

import { connection } from "next/server";
import { redirect } from "next/navigation";
import { recordFunnelServer } from "@/lib/funnel-server";
import { createClient } from "@/lib/supabase/server";

const decisions = new Set([
  "approve_new",
  "approve_active",
  "request_changes",
  "decline",
  "pause",
]);
// Removals go through removeDriverForCause, which requires a category and an end date.

export async function reviewDriver(formData: FormData) {
  await connection();
  const driverId = String(formData.get("driverId") ?? "");
  const decision = String(formData.get("decision") ?? "");
  const note = String(formData.get("note") ?? "");
  if (!decisions.has(decision)) {
    redirect("/admin/drivers?error=1");
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("review_driver", {
    target_driver: driverId,
    decision,
    note,
    approve_anyway: formData.get("approveAnyway") === "on",
  });
  if (error) {
    const message = error.message.includes("confirm approve anyway")
      ? "Check Approve anyway to approve this driver with a missing document."
      : error.message;
    redirect(`/admin/drivers/${driverId}?error=${encodeURIComponent(message)}`);
  }
  const approved = decision === "approve_new" || decision === "approve_active";
  if (approved) {
    await recordFunnelServer({ event: "driver_approved", step: decision });
  }
  const profile = approved
    ? await supabase.from("profiles").select("is_test").eq("id", driverId).maybeSingle()
    : { data: null };
  const trackApproval = approved && profile.data?.is_test === false;
  redirect(`/admin/drivers/${driverId}?${trackApproval ? "tracked=approved" : "saved=1"}`);
}

export async function requestDocuments(formData: FormData) {
  await connection();
  const driverId = String(formData.get("driverId") ?? "");
  const note = String(formData.get("note") ?? "");
  const items = formData.getAll("item").map(String);
  const supabase = await createClient();
  const { error } = await supabase.rpc("request_driver_documents", {
    target_driver: driverId,
    items,
    note,
  });
  if (error) {
    redirect(`/admin/drivers/${driverId}?error=${encodeURIComponent(error.message)}`);
  }
  redirect(`/admin/drivers/${driverId}?saved=1`);
}

export async function reopenDriver(formData: FormData) {
  await connection();
  const driverId = String(formData.get("driverId") ?? "");
  const supabase = await createClient();
  const { error } = await supabase.rpc("reopen_driver_application", { target_driver: driverId });
  if (error) {
    redirect(`/admin/drivers/${driverId}?error=${encodeURIComponent(error.message)}`);
  }
  redirect(`/admin/drivers/${driverId}?saved=1`);
}

export async function approveVehicle(formData: FormData) {
  await connection();
  const driverId = String(formData.get("driverId") ?? "");
  const supabase = await createClient();
  const { error } = await supabase.rpc("approve_driver_vehicle", { target_driver: driverId });
  if (error) {
    redirect(`/admin/drivers/${driverId}?error=${encodeURIComponent(error.message)}`);
  }
  redirect(`/admin/drivers/${driverId}?saved=1`);
}
