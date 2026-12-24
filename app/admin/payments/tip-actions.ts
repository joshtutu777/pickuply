"use server";

import { connection } from "next/server";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth/session";
import { parseDollarsToCents } from "@/lib/money";
import { refundTip } from "@/lib/payments/tips";

export async function refundTipPayment(formData: FormData): Promise<void> {
  await connection();
  await requireAdmin("/admin/payments");
  const tipId = String(formData.get("tipId") ?? "");
  const amount = parseDollarsToCents(String(formData.get("amount") ?? ""));
  const reason = String(formData.get("reason") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(tipId) || amount == null || amount <= 0) {
    redirect("/admin/payments?error=Enter%20a%20tip%20refund%20amount.");
  }
  try {
    await refundTip(tipId, amount, reason);
  } catch (error) {
    const message = error instanceof Error ? error.message : "The tip refund could not be started.";
    redirect(`/admin/payments?error=${encodeURIComponent(message)}`);
  }
  redirect("/admin/payments?refunded=tip");
}
