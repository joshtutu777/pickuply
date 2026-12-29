import { publicSiteUrl } from "@/lib/blog/site";
import { embeddedTimeZone } from "@/lib/time/zone";
import { nextReminderAction, paymentReminderBody, reminderQuiet } from "@/lib/payments/reminder-copy";
import { sendTransactionalSms } from "@/lib/sms";
import { smsOptedOut } from "@/lib/sms/gateway";
import { createServiceClient } from "@/lib/supabase/service";

type Claim = {
  id: string;
  jobId: string;
  reminderType: string;
  deadline: string;
  phone: string | null;
  optedOut: boolean;
  isTest: boolean;
  totalCents?: number | null;
  city?: string | null;
};

type Service = ReturnType<typeof createServiceClient>;

function claimOf(value: unknown): Claim | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || typeof row.jobId !== "string" || typeof row.reminderType !== "string") return null;
  return {
    id: row.id,
    jobId: row.jobId,
    reminderType: row.reminderType,
    deadline: typeof row.deadline === "string" ? row.deadline : "",
    phone: typeof row.phone === "string" ? row.phone : null,
    optedOut: row.optedOut === true,
    isTest: row.isTest === true,
    totalCents: typeof row.totalCents === "number" ? row.totalCents : null,
    city: typeof row.city === "string" ? row.city : null,
  };
}

async function consentFor(supabase: Service, customerId: string): Promise<boolean> {
  const { data } = await supabase
    .from("sms_consents")
    .select("consented_at, opted_out_at")
    .eq("profile_id", customerId)
    .order("consented_at", { ascending: false })
    .limit(1);
  const row = data?.[0];
  return Boolean(row?.consented_at) && !row?.opted_out_at;
}

async function finish(supabase: Service, id: string, status: "sent" | "skipped" | "failed" | "unknown" | "pending", sid: string | null, reason: string | null) {
  await supabase.rpc("finish_payment_reminder", {
    target: id,
    next_status: status,
    provider_sid: sid,
    failure_reason: reason,
  });
}

async function sendClaim(supabase: Service, claim: Claim, platformSms: boolean): Promise<"sent" | "skipped" | "deferred"> {
  const job = await supabase
    .from("jobs")
    .select("customer_id, pickup_area, price_cents, service, is_test, markets(timezone)")
    .eq("id", claim.jobId)
    .maybeSingle();
  const customerId = typeof job.data?.customer_id === "string" ? job.data.customer_id : "";
  const hasConsent = customerId ? await consentFor(supabase, customerId) : false;
  const timeZone = embeddedTimeZone(job.data?.markets);
  const quiet = reminderQuiet(new Date(), timeZone);
  const deadline = new Date(claim.deadline);
  const decision = nextReminderAction({
    reminderType: claim.reminderType,
    optedOut: claim.optedOut,
    hasConsent,
    isTest: claim.isTest || job.data?.is_test === true,
    platformSms,
    hasPhone: Boolean(claim.phone),
    deadline,
    now: new Date(),
    quietAllowed: quiet.allowed,
    quietSendAt: quiet.sendAt,
  });
  if (decision.action === "defer") {
    await supabase.rpc("defer_payment_reminder", { target: claim.id, next_send: quiet.sendAt.toISOString() });
    return "deferred";
  }
  if (decision.action === "skip") {
    await finish(supabase, claim.id, "skipped", null, decision.reason);
    return "skipped";
  }
  const href = `${publicSiteUrl().replace(/\/$/, "")}/jobs/${claim.jobId}`;
  const body = paymentReminderBody({
    reminderType: claim.reminderType,
    totalCents: claim.totalCents ?? (typeof job.data?.price_cents === "number" ? job.data.price_cents : null),
    deadline: claim.deadline,
    city: claim.city ?? (typeof job.data?.pickup_area === "string" ? job.data.pickup_area : null),
    href,
    timeZone,
  });
  if (!body || !claim.phone) {
    await finish(supabase, claim.id, "skipped", null, "invalid_phone");
    return "skipped";
  }
  const sent = await sendTransactionalSms(claim.phone, body);
  if (sent.ok && sent.sid) {
    await supabase.rpc("note_payment_reminder_sid", { target: claim.id, provider_sid: sent.sid });
    await finish(supabase, claim.id, "sent", sent.sid, null);
    return "sent";
  }
  if (sent.errorCode === smsOptedOut) {
    await finish(supabase, claim.id, "skipped", null, smsOptedOut);
    return "skipped";
  }
  if (sent.outcome === "temporary") {
    await finish(supabase, claim.id, "pending", null, null);
    return "deferred";
  }
  if (sent.outcome === "ambiguous") {
    await finish(supabase, claim.id, "unknown", null, "no_response");
    return "skipped";
  }
  await finish(supabase, claim.id, "failed", null, sent.errorCode);
  return "skipped";
}

/** Sends due payment reminders. Already-skipped historical rows are left alone. */
export async function sendDuePaymentReminders(): Promise<{ sent: number; skipped: number; deferred: number }> {
  const supabase = createServiceClient();
  const settings = await supabase.from("platform_settings").select("sms_enabled").eq("id", 1).maybeSingle();
  const platformSms = settings.data?.sms_enabled !== false;
  const totals = { sent: 0, skipped: 0, deferred: 0 };
  for (let index = 0; index < 8; index += 1) {
    const claimed = await supabase.rpc("claim_due_payment_reminder");
    const claim = claimOf(claimed.data);
    if (!claim) break;
    const result = await sendClaim(supabase, claim, platformSms);
    totals[result === "sent" ? "sent" : result === "deferred" ? "deferred" : "skipped"] += 1;
  }
  for (let index = 0; index < 8; index += 1) {
    const claimed = await supabase.rpc("claim_expired_payment_notice");
    const claim = claimOf(claimed.data);
    if (!claim) break;
    const result = await sendClaim(supabase, claim, platformSms);
    totals[result === "sent" ? "sent" : result === "deferred" ? "deferred" : "skipped"] += 1;
  }
  return totals;
}
