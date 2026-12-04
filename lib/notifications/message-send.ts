import "server-only";

import { publicSiteUrl } from "@/lib/blog/site";
import {
  offerStateFor,
  planMessageAlert,
  queueThenDispatch,
  type MessageOffer,
} from "@/lib/notifications/message-sms";
import { scheduleMessageTexts } from "@/lib/notifications/transactional-send";
import type { AudienceMode, BookingNotice, TransactionalSettings } from "@/lib/notifications/transactional";
import { createServiceClient } from "@/lib/supabase/service";

const audiences = new Set<AudienceMode>(["eligible", "online", "off"]);
const offerStatuses = new Set(["active", "chosen", "withdrawn", "expired", "declined"]);

/** Queues one message text after the message is saved. A text failure does not remove the message. */
export async function queueMessageAlert(threadId: string, messageId: string): Promise<void> {
  try {
    let queued = false;
    await queueThenDispatch(
      async () => {
        queued = (await insertMessageAlert(threadId, messageId)) === "queued";
      },
      async () => {
        if (queued) scheduleMessageTexts();
      },
    );
  } catch {
    console.error(JSON.stringify({ scope: "message_sms", reason: "queue_failed" }));
  }
}

async function insertMessageAlert(threadId: string, messageId: string): Promise<string> {
  const supabase = createServiceClient();
  const { data: message, error: messageError } = await supabase
    .from("messages")
    .select("id, thread_id, sender_id, created_at, deleted_at")
    .eq("id", messageId)
    .eq("thread_id", threadId)
    .maybeSingle();
  if (messageError || !message) throw new Error("message missing");
  if (message.deleted_at) return "inactive";
  const { data: thread, error: threadError } = await supabase
    .from("message_threads")
    .select("id, job_id, driver_id, requester_id, kind, archived_at, resolved_at, closes_at")
    .eq("id", threadId)
    .maybeSingle();
  if (threadError || !thread?.job_id || !thread.driver_id || !thread.requester_id) return "inactive";
  const senderId = message.sender_id as string;
  const recipientId = senderId === thread.driver_id ? (thread.requester_id as string) : senderId === thread.requester_id ? (thread.driver_id as string) : null;
  if (!recipientId) return "inactive";
  const now = new Date();
  const [{ data: job, error: jobError }, { data: offerRows, error: offerError }, settings, recipient] = await Promise.all([
    supabase.from("jobs").select("id, status, assigned_driver_id, is_test, service").eq("id", thread.job_id).maybeSingle(),
    supabase.from("job_offers").select("status, expires_at").eq("job_id", thread.job_id).eq("driver_id", thread.driver_id),
    loadSettings(supabase),
    loadRecipient(supabase, recipientId),
  ]);
  if (jobError || offerError || !job || !recipient) throw new Error("message context missing");
  const offers = (offerRows ?? [])
    .filter((offer) => offerStatuses.has(String(offer.status)))
    .map((offer) => ({ status: offer.status as MessageOffer["status"], expiresAt: (offer.expires_at as string | null) ?? null }));
  const offer = offerStateFor(offers, now);
  const plan = planMessageAlert({
    threadId,
    messageId,
    messageAt: String(message.created_at),
    enabledAt: settings.messageEnabledAt,
    senderId,
    requesterId: thread.requester_id as string,
    driverId: thread.driver_id as string,
    jobId: job.id as string,
    jobIsTest: Boolean(job.is_test),
    conversation: {
      kind: String(thread.kind),
      archived: Boolean(thread.archived_at),
      closed: Boolean(thread.resolved_at) || Boolean(thread.closes_at && String(thread.closes_at) <= now.toISOString()),
      jobStatus: job.status as string,
      assignedDriverId: (job.assigned_driver_id as string | null) ?? null,
      threadDriverId: thread.driver_id as string,
      offerState: offer.state,
      offerExpired: offer.expired,
    },
    recipient: { ...recipient, role: recipientId === thread.driver_id ? "driver" : "customer" },
    settings: settings.transactional,
    lastAnchoredAt: null,
  });
  if (!plan?.profileId) return "inactive";
  const { data, error } = await supabase.rpc("enqueue_message_alert", {
    target_message: messageId,
    target_thread: threadId,
    target_profile: plan.profileId,
    target_job: plan.jobId,
    target_body: plan.body,
    target_phone: plan.phone,
    target_status: plan.status,
    target_reason: plan.reason,
  });
  if (error) throw new Error("enqueue failed");
  return typeof data === "string" ? data : "inactive";
}

async function loadSettings(supabase: ReturnType<typeof createServiceClient>): Promise<{
  messageEnabledAt: string | null;
  transactional: TransactionalSettings;
}> {
  const [{ data, error }, { data: privateSettings }] = await Promise.all([
    supabase
      .from("platform_settings")
      .select("transactional_sms_enabled_at, driver_job_sms_audience, sms_enabled, platform_bps, transactional_pilot_only, message_sms_enabled_at")
      .eq("id", 1)
      .single(),
    supabase.from("booking_text_private").select("admin_alert_phone, pilot_profile_ids").eq("id", 1).maybeSingle(),
  ]);
  if (error || !data) throw new Error("settings missing");
  const audience = audiences.has(data.driver_job_sms_audience as AudienceMode)
    ? (data.driver_job_sms_audience as AudienceMode)
    : "eligible";
  return {
    messageEnabledAt: (data.message_sms_enabled_at as string | null) ?? null,
    transactional: {
      enabledAt: (data.transactional_sms_enabled_at as string | null) ?? null,
      audience,
      adminPhone: (privateSettings?.admin_alert_phone as string | null) ?? null,
      platformSms: Boolean(data.sms_enabled),
      platformBps: Number(data.platform_bps ?? 1500),
      site: publicSiteUrl(),
      pilotOnly: data.transactional_pilot_only !== false,
      pilotProfileIds: ((privateSettings?.pilot_profile_ids ?? []) as string[]).filter(Boolean),
    },
  };
}

async function loadRecipient(supabase: ReturnType<typeof createServiceClient>, profileId: string): Promise<BookingNotice | null> {
  const [{ data: profile }, { data: prefs }, { data: consent }, userResult] = await Promise.all([
    supabase.from("profiles").select("id, role, is_test").eq("id", profileId).maybeSingle(),
    supabase.from("notification_preferences").select("sms_enabled").eq("profile_id", profileId).maybeSingle(),
    supabase.from("sms_consents").select("opted_out_at, consented_at").eq("profile_id", profileId).order("consented_at", { ascending: false }).limit(1),
    supabase.auth.admin.getUserById(profileId),
  ]);
  if (!profile) return null;
  const latest = consent?.[0];
  const role = profile.role === "driver" || profile.role === "customer" || profile.role === "admin" ? profile.role : "other";
  return {
    id: profileId,
    profileId,
    jobId: null,
    kind: "message_alert",
    role,
    isTest: Boolean(profile.is_test),
    jobIsTest: false,
    online: false,
    smsEnabled: Boolean(prefs?.sms_enabled),
    optedOut: Boolean(latest?.opted_out_at),
    hasConsent: Boolean(latest) && !latest?.opted_out_at,
    phone: userResult.data.user?.phone ?? null,
    service: "",
    city: null,
    urgency: "",
    priceCents: null,
    earningsCents: null,
    createdAt: new Date(0).toISOString(),
    checkedAt: null,
  };
}
