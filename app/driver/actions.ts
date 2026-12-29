"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { loadDriverTerms } from "@/lib/legal/driver-terms-server";
import { checkShownDriverTerms, driverTermsErrorCode } from "@/lib/legal/driver-terms-version";
import { createClient } from "@/lib/supabase/server";

export async function acceptDriverTerms(formData: FormData) {
  const checked = checkShownDriverTerms(formData.get("termsVersion"), await loadDriverTerms());
  if ("error" in checked) redirect(`/driver?error=${checked.error}`);
  const supabase = await createClient();
  const { error } = await supabase.rpc("accept_driver_terms", { shown_version: checked.version });
  if (error) redirect(`/driver?error=${driverTermsErrorCode(error.message)}`);
  redirect("/driver?saved=terms");
}

export async function dismissOnlinePrompt() {
  const jar = await cookies();
  jar.set("pickuply.online-prompt", "dismissed", {
    path: "/",
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 365,
  });
  redirect("/driver");
}
