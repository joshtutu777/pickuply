"use server";

import { connection } from "next/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requestOrigin } from "@/lib/payments/connect";
import { startTipCheckout } from "@/lib/payments/tips";
import { tipAmountCents } from "@/lib/tips/amounts";

export async function startTip(formData: FormData): Promise<void> {
  await connection();
  const jobId = String(formData.get("jobId") ?? "");
  const suggested = String(formData.get("suggested") ?? "");
  const custom = String(formData.get("custom") ?? "");
  const amount = suggested ? tipAmountCents(Number(suggested)) : tipAmountCents(custom);
  if (!/^[0-9a-f-]{36}$/i.test(jobId) || amount == null) {
    redirect(`/jobs/${jobId}?tip=invalid`);
  }
  const started = await startTipCheckout(jobId, amount, requestOrigin(await headers()));
  if (!started.ok) {
    redirect(`/jobs/${jobId}?tip=error&reason=${encodeURIComponent(started.message)}`);
  }
  redirect(started.url);
}
