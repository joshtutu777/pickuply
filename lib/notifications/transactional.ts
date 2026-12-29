import { smsSegments } from "@/lib/communications/sms";
import { defaultFeeSettings, offerBreakdown } from "@/lib/fees";
import { deliveryCompleteSms, driverInstructionsSms } from "@/lib/jobs/delivery-confirmation";
import { formatCents } from "@/lib/money";
import { transactionalPhone } from "@/lib/phone";

export type AudienceMode = "eligible" | "online" | "off";

export type TransactionalSettings = {
  enabledAt: string | null;
  audience: AudienceMode;
  adminPhone: string | null;
  platformSms: boolean;
  platformBps: number;
  site: string;
  /** While true, only the listed profiles can receive a booking text. */
  pilotOnly: boolean;
  pilotProfileIds: string[];
};

export type BookingNotice = {
  id: string;
  profileId: string;
  jobId: string | null;
  kind: string;
  role: "customer" | "driver" | "admin" | "other";
  /** The customer on the request. Used so a driver account that posted it is not treated as the assigned driver. */
  customerId?: string | null;
  /** The assigned driver, when a booking has one. */
  assignedDriverId?: string | null;
  /** An admin took an unassigned request off the marketplace. That is not a booking cancellation. */
  marketplaceRemoval?: boolean;
  isTest: boolean;
  jobIsTest: boolean;
  online: boolean;
  smsEnabled: boolean;
  optedOut: boolean;
  hasConsent: boolean;
  phone: string | null;
  /** Saved profile email. Used only when a customer booking text cannot be sent. */
  email?: string | null;
  /** Missing means email is allowed. False means the person turned email off. */
  emailEnabled?: boolean;
  service: string;
  city: string | null;
  urgency: string;
  priceCents: number | null;
  /** Lowest customer total currently available, including the service fee. */
  lowestCents?: number | null;
  offerCount?: number;
  /** When the customer must finish payment. */
  dueAt?: string | null;
  /** Time zone of the job's market. Eastern when absent. */
  timeZone?: string;
  /** Current booking status. Used to skip a confirmation text after the booking is already finished. */
  jobStatus?: string | null;
  customerConfirmedAt?: string | null;
  earningsCents: number | null;
  /** Payout texts use this sentence. It does not include a bank account number. */
  text?: string | null;
  createdAt: string;
  checkedAt: string | null;
};

export type TimerJob = {
  id: string;
  isTest: boolean;
  status: string;
  urgency: string;
  service: string;
  city: string | null;
  priceCents: number | null;
  createdAt: string;
  authorizedAt: string | null;
  acknowledged: boolean;
  offerCount: number;
  /** Non-ASAP no-offer alerts start only for requests created after this time. */
  alertsEnabledAt?: string | null;
  driverId: string | null;
  driver: {
    isTest: boolean;
    online: boolean;
    smsEnabled: boolean;
    optedOut: boolean;
    hasConsent: boolean;
    phone: string | null;
  } | null;
};

export type PlannedSms = {
  dedupeKey: string;
  sourceId: string | null;
  profileId: string | null;
  jobId: string | null;
  kind: string;
  body: string;
  phone: string | null;
  /** Set when a customer booking text is skipped and email is the fallback. */
  email?: string | null;
  status: "queued" | "skipped";
  reason: string | null;
  attempt?: number;
  alreadyClaimed?: boolean;
};

export type SmsOutcome = "accepted" | "temporary" | "rejected" | "ambiguous";

export type SendResult = { ok: boolean; sid: string | null; error: string | null; outcome?: SmsOutcome };

export type TransactionalIo = {
  settings(): Promise<TransactionalSettings>;
  notices(enabledAt: string): Promise<BookingNotice[]>;
  timers(enabledAt: string, now: Date): Promise<PlannedSms[]>;
  claim(plan: PlannedSms): Promise<boolean>;
  send(phone: string, body: string): Promise<SendResult>;
  /** One email for a customer who has no valid text consent. Marketing mail does not use this. */
  sendEmail?(plan: PlannedSms): Promise<boolean>;
  mark(dedupeKey: string, status: "accepted" | "failed" | "retry" | "skipped", sid: string | null, error: string | null): Promise<void>;
  /** Records that the provider request has started. A later crash is not retried. */
  started?(dedupeKey: string): Promise<void>;
  checked(noticeId: string): Promise<void>;
  /** Rows that had a definite temporary provider failure and no message id. */
  retries?(): Promise<PlannedSms[]>;
  /** Queued rows that have not been claimed yet, including a manual follow-up. */
  pending?(): Promise<PlannedSms[]>;
  /** Marks queued rows that never received a provider id so a later switch-on cannot send them. */
  suspendUnsent?(): Promise<void>;
  /** False when the request is no longer open for offers. */
  jobOpen?(jobId: string): Promise<boolean>;
  /** True when this person has replied STOP and has not replied START. */
  optedOut?(profileId: string): Promise<boolean>;
  /** A reason to skip a claimed text. A thrown error leaves the row queued. */
  beforeSend?(plan: PlannedSms): Promise<string | null>;
  /** When the last new-job text was submitted. Used to keep the carrier pace across passes. */
  lastBulkSentAt?(): Promise<number | null>;
  noteBulkSent?(at: number): Promise<void>;
};

export type TransactionalClock = {
  now(): number;
  sleep(ms: number): Promise<void>;
};

export type PassResult = { sent: number; skipped: number; failed: number; remaining: boolean };

const serviceNames: Record<string, string> = {
  delivery: "pickup",
  free_item: "free-item pickup",
  junk: "junk removal",
  construction: "store pickup",
};

const customerKinds = new Set([
  "request_received",
  "offer",
  "driver_confirmed",
  "payment_needed",
  "payment_confirmed",
  "payment_failed",
  "en_route",
  "arrived",
  "picked_up",
  "delivered",
  "completed",
  "cancelled",
]);

const driverKinds = new Set([
  "new_job",
  "assigned",
  "payment_confirmed",
  "cancelled",
  "completed",
  "transfer_sent",
  "connect_needed",
  "tip",
]);

export function knownDriverEarnings(input: {
  pricingMethod: string;
  offerCents: number | null;
  driverPayCents: number | null;
  platformBps: number;
}): number | null {
  if (input.driverPayCents != null && input.driverPayCents > 0) return input.driverPayCents;
  if (input.pricingMethod !== "fixed" || input.offerCents == null) return null;
  try {
    return offerBreakdown(input.offerCents, { ...defaultFeeSettings, platformBps: input.platformBps }).driverEarningsCents;
  } catch {
    return null;
  }
}

export function dueNotices<T extends { createdAt: string; checkedAt: string | null }>(rows: T[], enabledAt: string): T[] {
  return rows.filter((row) => row.checkedAt == null && row.createdAt >= enabledAt);
}

export function transactionalProviderStatus(
  value: string | null,
): "accepted" | "delivered" | "undelivered" | "failed" | "unknown" {
  const status = (value ?? "").trim().toLowerCase();
  if (status === "queued" || status === "accepted" || status === "sending" || status === "sent") return "accepted";
  if (status === "delivered") return "delivered";
  if (status === "undelivered") return "undelivered";
  if (status === "failed") return "failed";
  return "unknown";
}

/** A later callback must not erase a delivered, failed, or undelivered result. */
export function nextTransactionalStatus(current: string, incoming: string): string {
  if (current === "delivered" || current === "undelivered" || current === "failed" || current === "skipped") return current;
  if (incoming === "unknown") return current;
  return incoming;
}

function serviceLabel(service: string): string {
  return serviceNames[service] ?? "request";
}

function place(city: string | null): string {
  return city?.trim() || "your area";
}

function urgencyLabel(value: string): string {
  if (value === "asap") return "ASAP";
  if (value === "today") return "Today";
  return value || "Scheduled";
}

function money(cents: number | null): string {
  return cents == null ? "" : ` ${formatCents(cents)}.`;
}

function link(site: string, path: string): string {
  return `${site.replace(/\/$/, "")}${path}`;
}

function queued(plan: Omit<PlannedSms, "status" | "reason" | "phone"> & { phone: string }): PlannedSms {
  return { ...plan, status: "queued", reason: null };
}

function skipped(plan: Omit<PlannedSms, "status" | "reason">, reason: string): PlannedSms {
  return { ...plan, phone: plan.phone, status: "skipped", reason };
}

/** Consent, opt-out, preference, and phone rules shared with booking texts. */
export function planRecipientText(
  notice: BookingNotice,
  settings: TransactionalSettings,
  base: Omit<PlannedSms, "status" | "reason" | "phone">,
): PlannedSms {
  return personGate(notice, settings, base);
}

function personGate(
  notice: BookingNotice,
  settings: TransactionalSettings,
  base: Omit<PlannedSms, "status" | "reason" | "phone">,
): PlannedSms {
  const phone = transactionalPhone(notice.phone);
  if (notice.isTest || notice.jobIsTest) return skipped({ ...base, phone }, "test_account");
  if (settings.pilotOnly && !settings.pilotProfileIds.includes(notice.profileId)) {
    return skipped({ ...base, phone }, "pilot_limited");
  }
  if (!settings.platformSms) return skipped({ ...base, phone }, "platform_off");
  const broadcast = base.kind === "new_job" || base.kind === "admin_followup";
  if (broadcast && settings.audience === "off") return skipped({ ...base, phone }, "audience_off");
  if (broadcast && settings.audience === "online" && !notice.online) {
    return skipped({ ...base, phone }, "audience_online_only");
  }
  if (notice.optedOut) return skipped(withEmail(notice, base.kind, { ...base, phone }), "opted_out");
  // Customer booking texts follow consent, not the optional job-alert checkbox.
  // Driver new-job texts still require that checkbox. There is no quiet-hours window here.
  if (customerBooking(notice, base.kind)) {
    if (!notice.hasConsent) return skipped(withEmail(notice, base.kind, { ...base, phone }), "no_consent");
  } else {
    if (!notice.smsEnabled) return skipped({ ...base, phone }, "preference_off");
    if (!notice.hasConsent) return skipped({ ...base, phone }, "no_consent");
  }
  if (!phone) return skipped({ ...base, phone: null }, "invalid_phone");
  return queued({ ...base, phone });
}

function customerBooking(notice: BookingNotice, kind: string): boolean {
  if (kind === "new_job" || kind === "admin_followup" || kind === "ack_reminder") return false;
  if (notice.customerId) return notice.profileId === notice.customerId;
  return notice.role === "customer";
}

function withEmail(
  notice: BookingNotice,
  kind: string,
  plan: Omit<PlannedSms, "status" | "reason">,
): Omit<PlannedSms, "status" | "reason"> {
  if (!customerBooking(notice, kind) || notice.emailEnabled === false) return plan;
  const email = notice.email?.trim() ?? "";
  if (!email.includes("@")) return plan;
  return { ...plan, email };
}

function adminGate(
  settings: TransactionalSettings,
  jobIsTest: boolean,
  base: Omit<PlannedSms, "status" | "reason" | "phone">,
): PlannedSms | null {
  if (jobIsTest) return null;
  const phone = transactionalPhone(settings.adminPhone);
  if (!settings.platformSms) return skipped({ ...base, phone }, "platform_off");
  if (!phone) return skipped({ ...base, phone: null }, "invalid_phone");
  return queued({ ...base, phone });
}

function payoutText(notice: BookingNotice, site: string): string {
  const sentence = notice.text?.trim() || "Pickuply has a bank payout update.";
  if (/acct_|ba_|po_|[0-9]{8,}/.test(sentence)) {
    return `Pickuply has a bank payout update. ${link(site, "/driver/earnings")}`;
  }
  return `${sentence} ${link(site, "/driver/earnings")}`;
}

function requestHref(site: string, jobId: string | null): string {
  return link(site, jobId ? `/jobs/${jobId}` : "/account");
}

function offerPriceLine(notice: BookingNotice): string {
  const count = notice.offerCount ?? 0;
  const price = notice.lowestCents != null && notice.lowestCents > 0 ? formatCents(notice.lowestCents) : null;
  if (price && count > 1) return ` The lowest total is ${price} from ${count} drivers.`;
  if (price) return ` The total is ${price}.`;
  if (count > 1) return ` ${count} drivers have offered.`;
  return "";
}

function customerBody(notice: BookingNotice, site: string): { kind: string; body: string; reason: string | null } | null {
  const where = place(notice.city);
  const service = serviceLabel(notice.service);
  const href = requestHref(site, notice.jobId);
  const help = "Reply to this text if you want help.";
  if (notice.kind === "request_received") {
    return { kind: "request_received", body: `Pickuply received your ${service} request in ${where}. We will text you when a driver offers. ${href}`, reason: null };
  }
  if (notice.kind === "offer") {
    return {
      kind: "offer",
      body: `A driver offered on your ${service} request in ${where}.${offerPriceLine(notice)} Choose a driver and continue to payment: ${href} ${help}`,
      reason: null,
    };
  }
  if (notice.kind === "driver_confirmed") {
    const total = notice.priceCents != null && notice.priceCents > 0 ? ` The total is ${formatCents(notice.priceCents)}.` : "";
    const dueAt = notice.dueAt ? new Date(notice.dueAt) : null;
    const due = dueAt && !Number.isNaN(dueAt.getTime())
      ? ` Pay by ${new Intl.DateTimeFormat("en-US", { timeZone: notice.timeZone ?? "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit" }).format(dueAt)} to hold this driver.`
      : "";
    return {
      kind: "driver_selected",
      body: `You chose a driver for your ${service} request in ${where}.${total}${due} Your card is not held until checkout finishes: ${href} ${help}`,
      reason: null,
    };
  }
  if (notice.kind === "payment_needed") return { kind: "payment_needed", body: "", reason: "combined_with_driver_selected" };
  if (notice.kind === "payment_confirmed") {
    return { kind: "payment_authorized", body: `Payment is authorized for your ${service} request in ${where}. Your card is held and your driver can start. ${href}`, reason: null };
  }
  if (notice.kind === "payment_failed") {
    return { kind: "payment_failed", body: `Payment was not approved for your ${service} request in ${where}. Nothing was held. Try another card: ${href} ${help}`, reason: null };
  }
  if (notice.kind === "en_route") return { kind: "en_route", body: `Your driver is on the way for the ${service} in ${where}. ${href}`, reason: null };
  if (notice.kind === "arrived") return { kind: "arrived", body: `Your driver arrived for the pickup in ${where}. ${href}`, reason: null };
  if (notice.kind === "picked_up") return { kind: "picked_up", body: `Your item was picked up in ${where}. ${href}`, reason: null };
  if (notice.kind === "delivered") {
    if (notice.customerConfirmedAt || (notice.jobStatus && notice.jobStatus !== "delivered")) {
      return { kind: "delivered", body: "", reason: "already_completed" };
    }
    return {
      kind: "delivered",
      body: deliveryCompleteSms(site, notice.jobId ?? ""),
      reason: null,
    };
  }
  if (notice.kind === "completed") {
    return { kind: "completed", body: `Your ${service} request in ${where} is complete. Your receipt is ready: ${link(site, `/jobs/${notice.jobId}`)}`, reason: null };
  }
  if (notice.kind === "cancelled") {
    return { kind: "cancelled", body: `Your ${service} request in ${where} was cancelled. ${href} ${help}`, reason: null };
  }
  return null;
}

function driverBody(notice: BookingNotice, site: string): { kind: string; body: string } | null {
  const where = place(notice.city);
  const service = serviceLabel(notice.service);
  const href = link(site, "/driver");
  const earn = notice.earningsCents == null ? "" : ` You earn ${formatCents(notice.earningsCents)}.`;
  if (notice.kind === "new_job") {
    return {
      kind: "new_job",
      body: `New ${service} in ${where}. ${urgencyLabel(notice.urgency)}.${earn} ${href}`,
    };
  }
  if (notice.kind === "assigned") {
    return {
      kind: "driver_selected",
      body: `You were chosen for a ${service} in ${where}. Do not start until Pickuply texts that payment is secured. ${href}`,
    };
  }
  if (notice.kind === "payment_confirmed") {
    return {
      kind: "cleared_to_start",
      body: `Payment is secured for the ${service} in ${where}. You can start the trip. ${href}`,
    };
  }
  if (notice.kind === "cancelled") {
    return { kind: "cancelled", body: `The ${service} in ${where} you were assigned was cancelled. ${href}` };
  }
  if (notice.kind === "completed") {
    return { kind: "completed", body: `The customer confirmed the ${service} in ${where} is complete. ${href}` };
  }
  if (notice.kind === "transfer_sent") {
    return {
      kind: "transfer_sent",
      body: `Your earnings for the ${service} in ${where} are in your Stripe account. This is not a bank deposit. ${link(site, "/driver/earnings")}`,
    };
  }
  if (notice.kind === "connect_needed") {
    return { kind: "payout_setup", body: `Pickuply needs you to finish payout setup before earnings can be sent. ${link(site, "/driver/earnings")}` };
  }
  if (notice.kind === "tip") {
    const amount = notice.text?.match(/\$\d+(?:\.\d{2})?/)?.[0] ?? "a";
    return {
      kind: "tip",
      body: `Pickuply: Great news! Your customer left you a ${amount} tip. The full tip has been added to your earnings. View your earnings in the app.`,
    };
  }
  return null;
}

/** Cancellation texts go to the customer and the assigned driver. A driver account that posted the request is the customer. */
function cancellationParty(notice: BookingNotice): "customer" | "driver" | null {
  if (notice.kind !== "cancelled" || notice.marketplaceRemoval) return null;
  const assignedToThisPerson = Boolean(notice.assignedDriverId) && notice.profileId === notice.assignedDriverId;
  if (assignedToThisPerson && notice.profileId !== notice.customerId) return "driver";
  if (notice.customerId) return notice.profileId === notice.customerId ? "customer" : null;
  if (assignedToThisPerson) return "driver";
  return notice.role === "customer" ? "customer" : null;
}

export function planLifecycle(notice: BookingNotice, settings: TransactionalSettings): PlannedSms[] {
  if (notice.kind === "payout_initiated" || notice.kind === "payout_paid" || notice.kind === "payout_failed") {
    if (notice.role !== "driver") return [];
    const body = payoutText(notice, settings.site);
    return [
      personGate(notice, settings, {
        dedupeKey: `sms:${notice.kind}:${notice.id}`,
        sourceId: notice.id,
        profileId: notice.profileId,
        jobId: notice.jobId,
        kind: notice.kind,
        body,
      }),
    ];
  }
  if (!notice.jobId) return [];
  if (notice.kind === "cancelled" && notice.marketplaceRemoval) return [];
  const party = cancellationParty(notice);
  const plans: PlannedSms[] = [];
  if (party === "customer" || (notice.kind !== "cancelled" && notice.role === "customer" && customerKinds.has(notice.kind))) {
    const copy = customerBody(notice, settings.site);
    if (copy) {
      const base = {
        dedupeKey: `sms:${copy.kind}:${notice.jobId}:${notice.profileId}`,
        sourceId: notice.id,
        profileId: notice.profileId,
        jobId: notice.jobId,
        kind: copy.kind,
        body: copy.body || "Pickuply update",
      };
      plans.push(copy.reason ? skipped({ ...base, phone: transactionalPhone(notice.phone) }, copy.reason) : personGate(notice, settings, base));
    }
  }
  if (party === "driver" || (notice.kind !== "cancelled" && notice.role === "driver" && driverKinds.has(notice.kind))) {
    const copy = driverBody(notice, settings.site);
    if (copy) {
      plans.push(
        personGate(notice, settings, {
          dedupeKey: `sms:${copy.kind}:${notice.jobId}:${notice.profileId}`,
          sourceId: notice.id,
          profileId: notice.profileId,
          jobId: notice.jobId,
          kind: copy.kind,
          body: copy.body,
        }),
      );
    }
    if (notice.kind === "assigned") {
      plans.push(
        personGate(notice, settings, {
          dedupeKey: `sms:driver_instructions:${notice.jobId}:${notice.profileId}`,
          sourceId: notice.id,
          profileId: notice.profileId,
          jobId: notice.jobId,
          kind: "driver_instructions",
          body: driverInstructionsSms(),
        }),
      );
    }
  }
  if (notice.kind === "request_received" || notice.kind === "new_request") {
    const admin = adminGate(settings, notice.jobIsTest, {
      dedupeKey: `admin:new:${notice.jobId}`,
      sourceId: notice.id,
      profileId: null,
      jobId: notice.jobId,
      kind: "admin_new_request",
      body: `New ${serviceLabel(notice.service)} request in ${place(notice.city)}. ${urgencyLabel(notice.urgency)}.${money(notice.priceCents)} ${link(settings.site, `/admin/requests/${notice.jobId}`)}`,
    });
    if (admin) plans.push(admin);
  }
  if (notice.kind === "cancelled" && !notice.marketplaceRemoval) {
    const admin = adminGate(settings, notice.jobIsTest, {
      dedupeKey: `admin:cancel:${notice.jobId}`,
      sourceId: notice.id,
      profileId: null,
      jobId: notice.jobId,
      kind: "admin_cancelled",
      body: `Cancelled ${serviceLabel(notice.service)} request in ${place(notice.city)}. ${urgencyLabel(notice.urgency)}.${money(notice.priceCents)} ${link(settings.site, `/admin/requests/${notice.jobId}`)}`,
    });
    if (admin) plans.push(admin);
  }
  return plans;
}

export function planFollowup(notice: BookingNotice, settings: TransactionalSettings, nonce: string): PlannedSms | null {
  if (notice.role !== "driver" || notice.kind !== "new_job" || !notice.jobId) return null;
  const earn = notice.earningsCents == null ? "" : ` You earn ${formatCents(notice.earningsCents)}.`;
  return personGate(notice, settings, {
    dedupeKey: `followup:${notice.jobId}:${notice.profileId}:${nonce}`,
    sourceId: null,
    profileId: notice.profileId,
    jobId: notice.jobId,
    kind: "admin_followup",
    body: `Follow-up: a ${serviceLabel(notice.service)} in ${place(notice.city)} is still open.${earn} ${link(settings.site, "/driver")}`,
  });
}

function minutesAfter(iso: string | null, minutes: number, now: Date): boolean {
  if (!iso) return false;
  return new Date(iso).getTime() + minutes * 60_000 <= now.getTime();
}

export function planNoOffer(job: TimerJob, settings: TransactionalSettings, now: Date): PlannedSms | null {
  if (job.isTest || job.status !== "open" || job.offerCount > 0) return null;
  if (job.urgency !== "asap") {
    if (!job.alertsEnabledAt) return null;
    if (new Date(job.createdAt).getTime() < new Date(job.alertsEnabledAt).getTime()) return null;
  }
  const wait = job.urgency === "asap" ? 15 : 120;
  if (!minutesAfter(job.createdAt, wait, now)) return null;
  const when = job.urgency === "asap" ? "15 minutes" : "2 hours";
  return adminGate(settings, false, {
    dedupeKey: `admin:no-offer:${job.id}`,
    sourceId: null,
    profileId: null,
    jobId: job.id,
    kind: "admin_no_offer",
    body: `${job.urgency === "asap" ? "ASAP " : ""}${serviceLabel(job.service)} in ${place(job.city)} has no offer after ${when}.${money(job.priceCents)} ${link(settings.site, `/admin/requests/${job.id}`)}`,
  });
}

export function planAckReminder(job: TimerJob, settings: TransactionalSettings, now: Date): PlannedSms | null {
  if (job.status !== "assigned") return null;
  if (job.isTest || job.urgency !== "asap" || job.acknowledged || !job.driverId || !job.driver) return null;
  if (!minutesAfter(job.authorizedAt, 10, now)) return null;
  const driver: BookingNotice = {
    id: `ack:${job.id}`,
    profileId: job.driverId,
    jobId: job.id,
    kind: "ack_reminder",
    role: "driver",
    isTest: job.driver.isTest,
    jobIsTest: job.isTest,
    online: job.driver.online,
    smsEnabled: job.driver.smsEnabled,
    optedOut: job.driver.optedOut,
    hasConsent: job.driver.hasConsent,
    phone: job.driver.phone,
    service: job.service,
    city: job.city,
    urgency: job.urgency,
    priceCents: job.priceCents,
    earningsCents: null,
    createdAt: job.authorizedAt ?? job.createdAt,
    checkedAt: null,
  };
  return personGate(driver, settings, {
    dedupeKey: `ack-reminder:${job.id}:${job.driverId}`,
    sourceId: null,
    profileId: job.driverId,
    jobId: job.id,
    kind: "ack_reminder",
    body: `ASAP ${serviceLabel(job.service)} in ${place(job.city)} is waiting for you to tap I'm on it. ${link(settings.site, "/driver")}`,
  });
}

export function planAdminAck(job: TimerJob, settings: TransactionalSettings, now: Date): PlannedSms | null {
  if (job.status !== "assigned") return null;
  if (job.isTest || job.urgency !== "asap" || job.acknowledged) return null;
  if (!minutesAfter(job.authorizedAt, 20, now)) return null;
  return adminGate(settings, false, {
    dedupeKey: `admin:no-ack:${job.id}`,
    sourceId: null,
    profileId: null,
    jobId: job.id,
    kind: "admin_no_ack",
    body: `ASAP ${serviceLabel(job.service)} in ${place(job.city)} has not been acknowledged 20 minutes after payment.${money(job.priceCents)} ${link(settings.site, `/admin/requests/${job.id}`)}`,
  });
}

/** A provider id, a rejection, or a lost response is never sent again. A temporary refusal can be tried once more. */
export function resolveSmsOutcome(result: SendResult): SmsOutcome {
  if (result.outcome) return result.outcome;
  if (result.ok && result.sid) return "accepted";
  if (result.ok) return "ambiguous";
  return "rejected";
}

/** Registered AT&T throughput for this sole-proprietor campaign. Submission is paced to this rate; carrier delivery can finish later. */
export const carrierMessagesPerSecond = 0.25;

/** One pass stays inside a short serverless limit, then the next request starts immediately. */
export const sliceBudgetMs = 8_000;

/** A bulk submission this recent means a chain is already running. The scheduled job should not start a second one. */
export const chainActiveWindowMs = 15_000;

export const maxNotificationWindowMs = 10 * 60 * 1000;

export const targetNotificationWindowMs = 5 * 60 * 1000;

export function bulkGapMs(segments: number): number {
  const count = Number.isFinite(segments) && segments > 0 ? Math.ceil(segments) : 1;
  return Math.ceil((count * 1000) / carrierMessagesPerSecond);
}

/** Wall-clock time from the first submission to the last. The first text does not wait. */
export function bulkSubmissionMs(count: number, segments = 1): number {
  if (count <= 1) return 0;
  return (count - 1) * bulkGapMs(segments);
}

/** Continue only after this slice moved at least one text. A slice that made no progress must not call itself forever. */
export function shouldContinueDrain(result: PassResult): boolean {
  return result.remaining && result.sent + result.skipped + result.failed > 0;
}

/** One request keeps the carrier pace until this deadline, then hands the rest to a new request. */
export const drainDeadlineMs = 45_000;

/** Stay in this request while the queue remains and the deadline has not been reached. */
export function drainShouldContinue(result: PassResult, elapsedMs: number): boolean {
  return shouldContinueDrain(result) && elapsedMs < drainDeadlineMs;
}

/** A self-call is rejected with HTTP 508 after a short chain, so the handoff happens only at the deadline. */
export function drainShouldHandOff(result: PassResult, elapsedMs: number): boolean {
  return shouldContinueDrain(result) && elapsedMs >= drainDeadlineMs;
}

export function bulkChainIsActive(lastSentAt: number | null, now: number): boolean {
  return lastSentAt != null && now - lastSentAt >= 0 && now - lastSentAt < chainActiveWindowMs;
}

/** Signals from the same places the minute text job reads. A true value means a text may still be due. */
export type SmsIdleSignals = {
  textsEnabled: boolean;
  queued: boolean;
  uncheckedNotices: boolean;
  openJobs: boolean;
  assignedAuthorized: boolean;
  upcomingPickups: boolean;
  pendingMessages: boolean;
  otherDue: boolean;
};

/**
 * The minute job can return before the driver match only when every source it sends from is empty.
 * A queued row still runs, including when texts are switched off, so those rows are marked skipped.
 * Assigned paid bookings stay on the full path so acknowledgement and pickup texts still go out.
 */
export function smsMinuteIsIdle(signals: SmsIdleSignals): boolean {
  if (signals.queued) return false;
  if (!signals.textsEnabled) return true;
  return !(
    signals.uncheckedNotices ||
    signals.openJobs ||
    signals.assignedAuthorized ||
    signals.upcomingPickups ||
    signals.pendingMessages ||
    signals.otherDue
  );
}

export const followupWindowMs = 15 * 60 * 1000;

export function followupWindow(now: Date): string {
  return String(Math.floor(now.getTime() / followupWindowMs));
}

export function followupWindowStart(now: Date): string {
  return new Date(Math.floor(now.getTime() / followupWindowMs) * followupWindowMs).toISOString();
}

export function transactionalRank(kind: string): number {
  switch (kind) {
    case "payment_authorized":
    case "cleared_to_start":
      return 0;
    case "cancelled":
    case "admin_cancelled":
      return 1;
    case "driver_selected":
    case "driver_instructions":
    case "offer":
      return 2;
    case "admin_new_request":
    case "admin_no_offer":
      return 3;
    case "ack_reminder":
    case "admin_no_ack":
    case "pickup_missed":
    case "pickup_urgent":
    case "admin_pickup_late":
      return 4;
    case "support_new":
    case "support_reply":
    case "support_admin_reply":
    case "support_wait":
      return 3;
    case "new_job":
    case "admin_followup":
      return 8;
    case "offer_reminder":
      return 9;
    default:
      return 5;
  }
}

export function isBulkTransactional(kind: string): boolean {
  return kind === "new_job" || kind === "admin_followup";
}

export function smsRetryDecision(outcome: SmsOutcome, attempt: number): "accept" | "retry" | "fail" {
  if (outcome === "accepted") return "accept";
  if (outcome === "temporary" && attempt < 2) return "retry";
  return "fail";
}

async function deliver(io: TransactionalIo, plan: PlannedSms, counts: { sent: number; skipped: number; failed: number }) {
  let current = plan;
  if (current.status === "queued" && io.beforeSend) {
    try {
      const reason = await io.beforeSend(current);
      if (reason) current = { ...current, status: "skipped", reason };
    } catch {
      if (current.alreadyClaimed) {
        await io.mark(current.dedupeKey, "retry", null, "recheck_unavailable").catch(() => undefined);
        counts.failed += 1;
      }
      return;
    }
  }
  if (!current.alreadyClaimed) {
    let claimed = false;
    try {
      claimed = await io.claim(current);
    } catch {
      return;
    }
    if (!claimed) return;
  } else if (current.status === "skipped") {
    await io.mark(current.dedupeKey, "skipped", null, current.reason).catch(() => undefined);
    counts.skipped += 1;
    return;
  }
  plan = current;
  if (plan.status === "skipped") {
    if (plan.email && (plan.reason === "no_consent" || plan.reason === "opted_out")) {
      await io.sendEmail?.(plan).catch(() => false);
    }
    counts.skipped += 1;
    return;
  }
  const attempt = plan.attempt ?? 1;
  try {
    await io.started?.(plan.dedupeKey);
    const result = await io.send(plan.phone ?? "", plan.body);
    if (!result.ok && result.error === "opted_out") {
      await io.mark(plan.dedupeKey, "skipped", null, "opted_out");
      counts.skipped += 1;
      return;
    }
    const decision = smsRetryDecision(resolveSmsOutcome(result), attempt);
    if (decision === "accept") {
      await io.mark(plan.dedupeKey, "accepted", result.sid, null);
      counts.sent += 1;
      return;
    }
    if (decision === "retry") {
      await io.mark(plan.dedupeKey, "retry", null, result.error);
      counts.failed += 1;
      return;
    }
    await io.mark(plan.dedupeKey, "failed", null, result.error ?? "provider_rejected");
    counts.failed += 1;
  } catch {
    await io.mark(plan.dedupeKey, "failed", null, "ambiguous_no_response").catch(() => undefined);
    counts.failed += 1;
  }
}

/** Sends an admin follow-up without using the automatic new-job key. */
export async function deliverPlans(
  io: TransactionalIo,
  plans: PlannedSms[],
): Promise<{ sent: number; skipped: number; failed: number }> {
  const counts = { sent: 0, skipped: 0, failed: 0 };
  for (const plan of plans) await deliver(io, plan, counts);
  return counts;
}

const realtimeClock: TransactionalClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

async function jobStillOpen(
  io: TransactionalIo,
  closedJobs: Set<string>,
  jobId: string,
): Promise<boolean> {
  if (closedJobs.has(jobId)) return false;
  const open = await io.jobOpen!(jobId);
  if (!open) closedJobs.add(jobId);
  return open;
}

/** Sends each planned text once. Critical texts go first. New-job texts keep the carrier pace and continue on the next pass. */
export async function runTransactionalPass(
  io: TransactionalIo,
  now: Date,
  clock: TransactionalClock = realtimeClock,
): Promise<PassResult> {
  const settings = await io.settings();
  const counts: PassResult = { sent: 0, skipped: 0, failed: 0, remaining: false };
  if (!settings.enabledAt) {
    await io.suspendUnsent?.();
    return counts;
  }
  const notices = dueNotices(await io.notices(settings.enabledAt), settings.enabledAt);
  const items: { plan: PlannedSms; noticeId: string | null }[] = [];
  for (const notice of notices) {
    for (const plan of planLifecycle(notice, settings)) items.push({ plan, noticeId: notice.id });
  }
  for (const plan of (await io.pending?.()) ?? []) items.push({ plan, noticeId: null });
  for (const plan of await io.timers(settings.enabledAt, now)) items.push({ plan, noticeId: null });
  for (const plan of (await io.retries?.()) ?? []) {
    items.push({ plan: { ...plan, alreadyClaimed: true }, noticeId: null });
  }
  items.sort((left, right) => transactionalRank(left.plan.kind) - transactionalRank(right.plan.kind));
  const deferred = new Set<string>();
  const closedJobs = new Set<string>();
  const sliceStart = clock.now();
  let lastBulk = (await io.lastBulkSentAt?.()) ?? null;
  let bulkPaused = false;
  for (const item of items) {
    const plan = item.plan;
    const bulk = isBulkTransactional(plan.kind) && plan.status === "queued";
    // The carrier budget is already used. Leave the other driver texts queued and
    // do not ask the database about each of them. Customer texts later in this list still go out.
    if (bulk && bulkPaused) {
      counts.remaining = true;
      if (item.noticeId) deferred.add(item.noticeId);
      continue;
    }
    if (bulk && plan.jobId && io.jobOpen && !(await jobStillOpen(io, closedJobs, plan.jobId))) {
      if (plan.alreadyClaimed) {
        await io.mark(plan.dedupeKey, "skipped", null, "job_unavailable").catch(() => undefined);
        counts.skipped += 1;
      } else {
        await deliver(io, { ...plan, status: "skipped", reason: "job_unavailable" }, counts);
      }
      continue;
    }
    if (bulk && plan.profileId && io.optedOut) {
      let stopped = false;
      try {
        stopped = await io.optedOut(plan.profileId);
      } catch {
        console.error(JSON.stringify({ scope: "sms_drain", reason: "consent_check_failed" }));
      }
      if (stopped) {
        if (plan.alreadyClaimed) {
          await io.mark(plan.dedupeKey, "skipped", null, "opted_out").catch(() => undefined);
          counts.skipped += 1;
        } else {
          await deliver(io, { ...plan, status: "skipped", reason: "opted_out" }, counts);
        }
        continue;
      }
    }
    if (bulk && !plan.alreadyClaimed) {
      const wait = lastBulk == null ? 0 : Math.max(0, bulkGapMs(smsSegments(plan.body)) - (clock.now() - lastBulk));
      const sliceHasProgress = counts.sent + counts.skipped + counts.failed > 0;
      // The first text in a slice always waits out its carrier gap, even when that gap is longer than the slice.
      // Later texts stay in the outbox for the next request instead of holding this one open.
      if (sliceHasProgress && clock.now() + wait - sliceStart > sliceBudgetMs) {
        counts.remaining = true;
        bulkPaused = true;
        if (item.noticeId) deferred.add(item.noticeId);
        continue;
      }
      if (wait > 0) await clock.sleep(wait);
    }
    const attempted = counts.sent + counts.failed;
    await deliver(io, plan, counts);
    if (bulk && counts.sent + counts.failed > attempted) {
      lastBulk = clock.now();
      await io.noteBulkSent?.(lastBulk);
    }
  }
  for (const notice of notices) {
    if (!deferred.has(notice.id)) await io.checked(notice.id).catch(() => undefined);
  }
  return counts;
}
