"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

export async function setOfferReminderPause(jobId: string, paused: boolean): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("pause_offer_reminders", { target_job: jobId, paused });
  if (error) throw new Error("The reminder pause could not be saved.");
  revalidatePath("/admin/requests");
}
