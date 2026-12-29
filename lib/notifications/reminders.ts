import { quietWindow } from "@/lib/communications/sms";
import { formatCents } from "@/lib/money";
import {
  awaitingConfirmation,
  confirmationAutoCompleteHours,
  confirmationReminderSms,
  confirmationReminderStages,
} from "@/lib/jobs/delivery-confirmation";
import { transactionalPhone } from "@/lib/phone";
import { unreadReminderBody } from "@/lib/notifications/message-sms";
import {
  planAdminAck,
  planAckReminder,
  planRecipientText,
  type BookingNotice,
  type PlannedSms,
  type TimerJob,
  type TransactionalSettings,
} from "@/lib/notifications/transactional";

export const offerReminderStages = [
  { id: "30m", minutes: 30 },
  { id: "2h", minutes: 120 },
  { id: "12h", minutes: 720 },
  { id: "24h", minutes: 1440 },
] as const;

const lowerOfferCooldownMs = 2 * 60 * 60 * 1000;
const lowerOfferLimit = 3;

export type OfferReminderJob = {
  jobId: string;
  status: string;
  paused: boolean;
  windowPassed: boolean;
  activeOfferCount: number;
  lowestCents: number | null;
  firstOfferAt: string | null;
  enabledAt: string | null;
  sentStages: string[];
  customer: BookingNotice;
};

export type PickupReminderJob = {
  jobId: string;
  status: string;
  isTest: boolean;
  pickupAt: string | null;
  enabledAt: string | null;
  sent: string[];
  driverId: string | null;
  driver: BookingNotice | null;
  settings: TransactionalSettings;
};

export type UnreadReminder = {
  threadId: string;
  jobId: string;
  episodeId: string;
  archived: boolean;
  currentParticipant: boolean;
  enabledAt: string | null;
  unreadAt: string | null;
  sent: boolean;
  /** False for a conversation that is still an offer, before a driver is assigned. */
  booked?: boolean;
  recipient: BookingNotice;
  settings: TransactionalSettings;
};

export type SupportParty = "customer" | "driver" | "admin" | "other";

export type SupportEvent = {
  id: string;
  at: string;
  party: SupportParty;
  firstName: string;
};

export type SupportCase = {
  id: string;
  label: string;
  linkPath: string;
  isTest: boolean;
  status: string;
  enabledAt: string | null;
  owner: BookingNotice | null;
  ownerRole: "customer" | "driver";
  events: SupportEvent[];
  sentKeys: string[];
  settings: TransactionalSettings;
};

function accountLink(site: string, path: string): string {
  return `${site.replace(/\/$/, "")}${path}`;
}

function requestLink(site: string, jobId: string): string {
  return accountLink(site, `/jobs/${jobId}`);
}

export function offerReminderText(stageId: string, input: { count: number; lowestCents: number | null; href: string }): string {
  const count = input.count > 0 ? input.count : 1;
  const drivers = count === 1 ? "1 driver offer" : `${count} driver offers`;
  const price = input.lowestCents != null && input.lowestCents > 0 ? ` The lowest total is ${formatCents(input.lowestCents)}.` : "";
  const help = "Reply to this text if you want help.";
  if (stageId === "2h") {
    return `Still deciding? ${drivers} are waiting.${price} Choosing one takes you to secure payment: ${input.href} ${help}`;
  }
  if (stageId === "12h") {
    return `Your request is still open.${price} You can book whenever you're ready: ${input.href} ${help}`;
  }
  if (stageId === "24h") {
    return `Last reminder for now. ${drivers} are still available.${price} ${input.href} ${help}`;
  }
  return `You have ${drivers} waiting.${price} Pick one and continue to payment: ${input.href} ${help}`;
}

export type LowerOffer = {
  id: string;
  createdAt: string;
  totalCents: number;
  /** Withdrawn, expired, and unavailable offers stay out of the price comparison. */
  available?: boolean;
};

/** One text when a new available offer is cheaper than the offers the customer can still choose. */
export function lowerOfferChoice(input: {
  offers: LowerOffer[];
  sentIds: string[];
  lastSentAt: string | null;
  enabledAt: string | null;
  now: Date;
}): LowerOffer | null {
  if (!input.enabledAt || input.sentIds.length >= lowerOfferLimit) return null;
  if (input.lastSentAt && input.now.getTime() - new Date(input.lastSentAt).getTime() < lowerOfferCooldownMs) return null;
  const ordered = [...input.offers].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  let floor: number | null = null;
  let choice: LowerOffer | null = null;
  for (const offer of ordered) {
    if (offer.available === false) continue;
    const fresh = offer.createdAt >= input.enabledAt;
    if (fresh && floor != null && offer.totalCents < floor && !input.sentIds.includes(offer.id)) choice = offer;
    floor = floor == null ? offer.totalCents : Math.min(floor, offer.totalCents);
  }
  return choice;
}

function queued(plan: Omit<PlannedSms, "status" | "reason" | "phone"> & { phone: string | null }): PlannedSms {
  return { ...plan, phone: plan.phone, status: "queued", reason: null };
}

function skipped(plan: Omit<PlannedSms, "status" | "reason" | "phone">, reason: string): PlannedSms {
  return { ...plan, phone: null, status: "skipped", reason };
}

function startedAfter(at: string | null, enabledAt: string | null): boolean {
  return Boolean(enabledAt && at && at >= enabledAt);
}

function safeName(value: string): string {
  const name = value.replace(/[^A-Za-z .'-]/g, "").trim().slice(0, 40);
  return name || "A customer";
}

/** One follow-up at a time. Earlier overdue stages are recorded as skipped so they do not all send at 8 AM. */
export function planOfferReminders(job: OfferReminderJob, settings: TransactionalSettings, now: Date): PlannedSms[] {
  if (!startedAfter(job.firstOfferAt, job.enabledAt)) return [];
  if (job.paused || job.status !== "open" || job.windowPassed || job.activeOfferCount < 1) return [];
  if (job.customer.isTest || job.customer.jobIsTest) return [];
  const sent = new Set(job.sentStages);
  const due = offerReminderStages.filter((stage) => {
    if (sent.has(stage.id)) return false;
    return new Date(job.firstOfferAt as string).getTime() + stage.minutes * 60_000 <= now.getTime();
  });
  if (due.length === 0) return [];
  if (!quietWindow(now, job.customer.timeZone).allowed) return [];
  const href = requestLink(settings.site, job.jobId);
  const latest = due[due.length - 1];
  const copyFor = (stageId: string) =>
    offerReminderText(stageId, { count: job.activeOfferCount, lowestCents: job.lowestCents, href });
  const plans = due.slice(0, -1).map((stage) =>
    skipped(
      {
        dedupeKey: `offer-reminder:${job.jobId}:${stage.id}`,
        sourceId: null,
        profileId: job.customer.profileId,
        jobId: job.jobId,
        kind: "offer_reminder",
        body: copyFor(stage.id),
      },
      "consolidated",
    ),
  );
  const notice = { ...job.customer, kind: "offer_reminder", role: "customer" as const, customerId: job.customer.profileId };
  const gated = gateCustomer(notice, settings, {
    dedupeKey: `offer-reminder:${job.jobId}:${latest.id}`,
    sourceId: null,
    profileId: job.customer.profileId,
    jobId: job.jobId,
    kind: "offer_reminder",
    body: copyFor(latest.id),
  });
  if (!gated) return [];
  return [...plans, gated];
}

export function planLowerOffer(input: {
  jobId: string;
  status: string;
  paused: boolean;
  windowPassed: boolean;
  enabledAt: string | null;
  offers: LowerOffer[];
  sentIds: string[];
  lastSentAt: string | null;
  activeCount: number;
  customer: BookingNotice;
  settings: TransactionalSettings;
  now: Date;
}): PlannedSms[] {
  if (input.paused || input.status !== "open" || input.windowPassed) return [];
  if (!quietWindow(input.now, input.customer.timeZone).allowed) return [];
  const choice = lowerOfferChoice({
    offers: input.offers,
    sentIds: input.sentIds,
    lastSentAt: input.lastSentAt,
    enabledAt: input.enabledAt,
    now: input.now,
  });
  if (!choice) return [];
  const href = requestLink(input.settings.site, input.jobId);
  const drivers = input.activeCount === 1 ? "1 driver" : `${input.activeCount} drivers`;
  const body = `Good news — a lower price just came in. The lowest total is now ${formatCents(choice.totalCents)} from ${drivers}. ${href} Reply to this text if you want help.`;
  const notice = { ...input.customer, kind: "offer_lower", role: "customer" as const, customerId: input.customer.profileId };
  const gated = gateCustomer(notice, input.settings, {
    dedupeKey: `offer-lower:${input.jobId}:${choice.id}`,
    sourceId: null,
    profileId: input.customer.profileId,
    jobId: input.jobId,
    kind: "offer_lower",
    body,
  });
  return gated ? [gated] : [];
}

export function nextOfferReminder(firstOfferAt: string, sentStages: string[], now: Date, timeZone?: string): { id: string; at: string } | null {
  const sent = new Set(sentStages);
  const waiting = offerReminderStages.find((stage) => !sent.has(stage.id));
  if (!waiting) return null;
  const at = new Date(new Date(firstOfferAt).getTime() + waiting.minutes * 60_000);
  if (at.getTime() <= now.getTime() && !quietWindow(now, timeZone).allowed) {
    return { id: waiting.id, at: quietWindow(now, timeZone).sendAt.toISOString() };
  }
  return { id: waiting.id, at: at.toISOString() };
}

/** Scheduled bookings use the same 10- and 20-minute waits. ASAP keeps its existing texts. */
export function planScheduledAck(job: TimerJob, settings: TransactionalSettings, now: Date, enabledAt: string | null): PlannedSms[] {
  if (job.urgency === "asap" || !startedAfter(job.authorizedAt, enabledAt)) return [];
  const plans: PlannedSms[] = [];
  const driver = planAckReminder({ ...job, urgency: "asap" }, settings, now);
  const admin = planAdminAck({ ...job, urgency: "asap" }, settings, now);
  if (driver) {
    plans.push({
      ...driver,
      kind: "ack_reminder",
      body: `Pickuply: Your customer is waiting for your confirmation. Please acknowledge your booking at ${accountLink(settings.site, "/driver")}`,
    });
  }
  if (admin) {
    plans.push({
      ...admin,
      body: `Pickuply: A confirmed booking has not been acknowledged by the assigned driver after 20 minutes. Please review the booking in Admin. ${accountLink(settings.site, `/admin/requests/${job.id}`)}`,
    });
  }
  return plans;
}

const beforePickup = new Set(["assigned", "en_route", "arrived"]);

export function planPickupReminders(job: PickupReminderJob, now: Date): PlannedSms[] {
  if (!job.pickupAt || !startedAfter(job.pickupAt, job.enabledAt)) return [];
  if (job.isTest || !beforePickup.has(job.status) || !job.driverId || !job.driver) return [];
  const pickup = new Date(job.pickupAt).getTime();
  const sent = new Set(job.sent);
  const stages = [
    { id: "upcoming", at: pickup - 30 * 60_000, kind: "pickup_upcoming", body: `Pickuply: Your scheduled pickup is approaching. Please prepare for your delivery and update your status at ${accountLink(job.settings.site, "/driver")}` },
    { id: "missed", at: pickup, kind: "pickup_missed", body: `Pickuply: Your scheduled pickup time has passed. Please contact your customer and update your delivery status at ${accountLink(job.settings.site, "/driver")}` },
    { id: "urgent", at: pickup + 15 * 60_000, kind: "pickup_urgent", body: `Pickuply: Your customer is waiting and your pickup is overdue. Please update your status immediately at ${accountLink(job.settings.site, "/driver")}` },
  ].filter((stage) => stage.at <= now.getTime() && !sent.has(stage.id));
  if (stages.length === 0) return [];
  const latest = stages[stages.length - 1];
  const plans: PlannedSms[] = stages.slice(0, -1).map((stage) =>
    skipped(
      {
        dedupeKey: `pickup:${job.jobId}:${job.driverId}:${stage.id}`,
        sourceId: null,
        profileId: job.driverId,
        jobId: job.jobId,
        kind: stage.kind,
        body: stage.body,
      },
      "consolidated",
    ),
  );
  const driver = gateDriver(job.driver, job.settings, {
    dedupeKey: `pickup:${job.jobId}:${job.driverId}:${latest.id}`,
    sourceId: null,
    profileId: job.driverId,
    jobId: job.jobId,
    kind: latest.kind,
    body: latest.body,
  });
  if (!driver) return [];
  plans.push(driver);
  const adminPhone = transactionalPhone(job.settings.adminPhone);
  if (latest.id !== "upcoming" && !sent.has("admin") && adminPhone && job.settings.platformSms) {
    plans.push(
      queued({
        dedupeKey: `admin:pickup-late:${job.jobId}`,
        sourceId: null,
        profileId: null,
        jobId: job.jobId,
        kind: "admin_pickup_late",
        phone: adminPhone,
        body: `Pickuply: An assigned driver has missed the scheduled pickup time. Please review the booking in Late Pickups. ${accountLink(job.settings.site, "/admin/attention")}`,
      }),
    );
  }
  return plans;
}

export type DeliveryReminderJob = {
  jobId: string;
  status: string;
  deliveredAt: string | null;
  confirmedAt: string | null;
  paymentStatus: string | null;
  disputed: boolean;
  enabledAt: string | null;
  sentStages: string[];
  customer: BookingNotice;
  settings: TransactionalSettings;
};

/** Follow-ups only. The delivery text itself is immediate and is not held for quiet hours. */
export function planDeliveryReminders(job: DeliveryReminderJob, now: Date): PlannedSms[] {
  if (!startedAfter(job.deliveredAt, job.enabledAt) || job.customer.isTest || job.customer.jobIsTest) return [];
  const open = awaitingConfirmation({
    status: job.status,
    confirmedAt: job.confirmedAt,
    paymentStatus: job.paymentStatus,
    disputed: job.disputed,
    deliveredAt: job.deliveredAt,
  });
  if (!open || !job.deliveredAt) return [];
  const delivered = new Date(job.deliveredAt).getTime();
  if (now.getTime() >= delivered + confirmationAutoCompleteHours * 60 * 60_000) return [];
  const sent = new Set(job.sentStages);
  const due = confirmationReminderStages.filter((stage) => {
    if (sent.has(stage.id)) return false;
    return delivered + stage.minutes * 60_000 <= now.getTime();
  });
  if (due.length === 0 || !quietWindow(now, job.customer.timeZone).allowed) return [];
  const latest = due[due.length - 1];
  const plans = due.slice(0, -1).map((stage) =>
    skipped(
      {
        dedupeKey: `delivery-confirm:${job.jobId}:${stage.id}`,
        sourceId: null,
        profileId: job.customer.profileId,
        jobId: job.jobId,
        kind: "delivery_confirm_reminder",
        body: confirmationReminderSms(job.settings.site, job.jobId, stage.id) ?? "",
      },
      "consolidated",
    ),
  );
  const gated = gateCustomer(
    { ...job.customer, kind: "delivery_confirm_reminder", role: "customer", customerId: job.customer.profileId },
    job.settings,
    {
      dedupeKey: `delivery-confirm:${job.jobId}:${latest.id}`,
      sourceId: null,
      profileId: job.customer.profileId,
      jobId: job.jobId,
      kind: "delivery_confirm_reminder",
      body: confirmationReminderSms(job.settings.site, job.jobId, latest.id) ?? "",
    },
  );
  if (!gated) return [];
  return [...plans, gated];
}

export function planUnreadReminder(input: UnreadReminder, now: Date): PlannedSms | null {
  if (!input.unreadAt || !startedAfter(input.unreadAt, input.enabledAt) || input.sent || input.archived || !input.currentParticipant) {
    return null;
  }
  if (new Date(input.unreadAt).getTime() + 30 * 60_000 > now.getTime()) return null;
  if (!quietWindow(now, input.recipient.timeZone).allowed) return null;
  return planRecipientText(input.recipient, input.settings, {
    dedupeKey: `unread:${input.threadId}:${input.recipient.profileId}:${input.episodeId}`,
    sourceId: null,
    profileId: input.recipient.profileId,
    jobId: input.jobId,
    kind: "unread_message",
    body: unreadReminderBody(input.recipient.role, input.settings.site, input.booked !== false),
  });
}

export function planSupportCase(support: SupportCase, now: Date): PlannedSms[] {
  if (support.isTest || !support.enabledAt) return [];
  if (support.status === "resolved" || support.status === "closed") return [];
  const sent = new Set(support.sentKeys);
  const plans: PlannedSms[] = [];
  const link = accountLink(support.settings.site, support.linkPath);
  const fresh = support.events.filter((event) => event.at >= (support.enabledAt as string));
  for (const event of fresh) {
    if (event.party === "admin") {
      const key = `support:admin:${support.id}:${event.id}`;
      if (sent.has(key) || !support.owner) continue;
      const path = support.ownerRole === "driver" ? "/driver" : "/account";
      const owner = { ...support.owner, role: support.ownerRole, customerId: support.ownerRole === "customer" ? support.owner.profileId : null };
      const reply = (support.ownerRole === "driver" ? gateDriver : gateCustomer)(
        owner,
        support.settings,
        {
          dedupeKey: key,
          sourceId: null,
          profileId: support.owner.profileId,
          jobId: null,
          kind: "support_admin_reply",
          body: `Pickuply Support: We have responded to your support request. View our response at ${accountLink(support.settings.site, path)}`,
        },
      );
      if (reply) plans.push(reply);
      continue;
    }
    const key = event.party === "other" ? "" : `support:${event.id === "opened" ? "new" : "reply"}:${support.id}:${event.id}`;
    if (!key || sent.has(key)) continue;
    const name = safeName(event.firstName);
    const body =
      event.id === "opened"
        ? `Pickuply: A new support case #${support.label} has been submitted by ${name}. Please review and respond in the admin dashboard. ${link}`
        : `Pickuply: ${name} replied to support case #${support.label}. Please review the latest message in Admin. ${link}`;
    const admin = adminText(support.settings, {
      dedupeKey: key,
      sourceId: null,
      profileId: null,
      jobId: null,
      kind: event.id === "opened" ? "support_new" : "support_reply",
      body,
    });
    if (admin) plans.push(admin);
  }
  const attention = [...fresh].reverse().find((event) => event.party !== "admin");
  const answered = fresh.some((event) => event.party === "admin" && attention && event.at >= attention.at);
  if (attention && !answered) {
    const waits = [
      { id: "30m", minutes: 30, body: `Pickuply: Support case #${support.label} has been awaiting an administrator response for 30 minutes. Please review. ${link}` },
      { id: "2h", minutes: 120, body: `Pickuply: Support case #${support.label} remains unanswered after 2 hours. Please review and respond. ${link}` },
    ].filter((stage) => new Date(attention.at).getTime() + stage.minutes * 60_000 <= now.getTime());
    const pending = waits.filter((stage) => !sent.has(`support:wait:${stage.id}:${support.id}:${attention.at}`));
    const latest = pending[pending.length - 1];
    for (const stage of pending.slice(0, -1)) {
      plans.push(
        skipped(
          {
            dedupeKey: `support:wait:${stage.id}:${support.id}:${attention.at}`,
            sourceId: null,
            profileId: null,
            jobId: null,
            kind: "support_wait",
            body: stage.body,
          },
          "consolidated",
        ),
      );
    }
    if (latest) {
      const admin = adminText(support.settings, {
        dedupeKey: `support:wait:${latest.id}:${support.id}:${attention.at}`,
        sourceId: null,
        profileId: null,
        jobId: null,
        kind: "support_wait",
        body: latest.body,
      });
      if (admin) plans.push(admin);
    }
  }
  return plans;
}

function gateCustomer(
  notice: BookingNotice,
  settings: TransactionalSettings,
  base: Omit<PlannedSms, "status" | "reason" | "phone">,
): PlannedSms | null {
  if (notice.isTest || notice.jobIsTest || notice.optedOut || !notice.hasConsent) return null;
  const phone = transactionalPhone(notice.phone);
  if (!settings.platformSms || !phone) return null;
  return queued({ ...base, phone });
}

function gateDriver(
  notice: BookingNotice,
  settings: TransactionalSettings,
  base: Omit<PlannedSms, "status" | "reason" | "phone">,
): PlannedSms | null {
  if (notice.isTest || notice.jobIsTest || notice.optedOut || !notice.hasConsent || !notice.smsEnabled) return null;
  if (settings.pilotOnly && !settings.pilotProfileIds.includes(notice.profileId)) return null;
  const phone = transactionalPhone(notice.phone);
  if (!settings.platformSms || !phone) return null;
  return queued({ ...base, phone });
}

function adminText(
  settings: TransactionalSettings,
  base: Omit<PlannedSms, "status" | "reason" | "phone">,
): PlannedSms | null {
  const phone = transactionalPhone(settings.adminPhone);
  if (!settings.platformSms || !phone) return null;
  return queued({ ...base, phone });
}
