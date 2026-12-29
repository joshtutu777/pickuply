"use server";

import { connection } from "next/server";
import { redirect } from "next/navigation";
import { parseRemovalInput } from "@/lib/admin/phone-protection";
import { createClient } from "@/lib/supabase/server";

function driverFrom(formData: FormData): string {
  const driverId = String(formData.get("driverId") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(driverId)) redirect("/admin/drivers?error=1");
  return driverId;
}

function fail(driverId: string, message: string): never {
  redirect(`/admin/drivers/${driverId}?error=${encodeURIComponent(message)}`);
}

export async function removeDriverForCause(formData: FormData) {
  await connection();
  const driverId = driverFrom(formData);
  const input = parseRemovalInput({
    category: String(formData.get("category") ?? ""),
    reason: String(formData.get("explanation") ?? ""),
    length: String(formData.get("length") ?? ""),
  });
  if (!input.ok) fail(driverId, input.error);

  // The database checks that the caller is an admin and writes the audit record.
  const supabase = await createClient();
  const { error } = await supabase.rpc("remove_driver_for_cause", {
    target_driver: driverId,
    category: input.category,
    reason: input.reason,
    expires_at: input.expiresAt,
  });
  if (error) fail(driverId, error.message);
  redirect(`/admin/drivers/${driverId}?saved=1`);
}

export async function liftDriverRemoval(formData: FormData) {
  await connection();
  const driverId = driverFrom(formData);
  const supabase = await createClient();
  const { error } = await supabase.rpc("lift_disciplinary_removal", {
    target_driver: driverId,
    reason: String(formData.get("explanation") ?? ""),
  });
  if (error) fail(driverId, error.message);
  redirect(`/admin/drivers/${driverId}?saved=1`);
}
