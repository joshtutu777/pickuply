"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { requireSignedIn } from "@/lib/auth/session";
import { isUuid, marketActionError } from "@/lib/markets/admin";
import { createClient } from "@/lib/supabase/server";

export async function requestMarket(formData: FormData) {
  await connection();
  await requireSignedIn("/driver/profile");
  const marketId = String(formData.get("marketId") ?? "");
  if (!isUuid(marketId)) redirect("/driver/profile?marketError=Choose%20an%20area.#markets");
  const supabase = await createClient();
  const { error } = await supabase.rpc("request_driver_market", { target_market: marketId });
  revalidatePath("/driver/profile");
  if (error) redirect(`/driver/profile?marketError=${encodeURIComponent(marketActionError(error))}#markets`);
  redirect("/driver/profile?marketSaved=1#markets");
}
