import { planRecipientText, type BookingNotice, type PlannedSms, type TransactionalSettings } from "@/lib/notifications/transactional";

/** The first text in a conversation goes immediately. Later texts in this window are recorded as throttled. */
export const messageWindowMs = 5 * 60 * 1000;

export type OfferState = "active" | "chosen" | "withdrawn" | "expired" | "declined" | "none";

export type MessageOffer = {
  status: Exclude<OfferState, "none">;
  expiresAt: string | null;
};

export type MessageConversation = {
  kind: string;
  archived: boolean;
  closed: boolean;
  jobStatus: string | null;
  assignedDriverId: string | null;
  threadDriverId: string | null;
  offerState: OfferState;
  offerExpired: boolean;
};

export type MessageAlertInput = {
  threadId: string;
  messageId: string;
  messageAt: string;
  enabledAt: string | null;
  senderId: string;
  requesterId: string;
  driverId: string;
  jobId: string;
  jobIsTest: boolean;
  conversation: MessageConversation;
  recipient: BookingNotice;
  settings: TransactionalSettings;
  /** The last text that was actually queued for this conversation and recipient. A suppressed text is not an anchor. */
  lastAnchoredAt: string | null;
};

export function messageIsNew(createdAt: string, enabledAt: string | null): boolean {
  return Boolean(enabledAt && createdAt >= enabledAt);
}

export function messageAlertKey(threadId: string, profileId: string, messageId: string): string {
  return `message:${threadId}:${profileId}:${messageId}`;
}

export function legacyMessageSms(kind: string | null): boolean {
  return kind === "new_message";
}

/** Null means this conversation may send a message text. Anything else is the skip reason. */
export function messageConversationReason(input: MessageConversation): string | null {
  if (input.kind !== "job") return "not_job";
  if (input.archived) return "archived";
  if (input.closed) return "closed";
  if (!input.jobStatus || input.jobStatus === "cancelled") return "cancelled";
  if (!input.threadDriverId) return "no_driver";
  if (input.assignedDriverId && input.assignedDriverId === input.threadDriverId) return null;
  if (input.assignedDriverId && input.assignedDriverId !== input.threadDriverId) return "replaced";
  if (input.jobStatus !== "open") return "conversation_inactive";
  if (input.offerExpired || (input.offerState !== "active" && input.offerState !== "chosen")) return "offer_inactive";
  return null;
}

export function offerStateFor(offers: MessageOffer[], now: Date): { state: OfferState; expired: boolean } {
  const usable = offers.filter((offer) => offer.status === "active" || offer.status === "chosen");
  const current = usable.find((offer) => !offer.expiresAt || offer.expiresAt > now.toISOString());
  if (current) return { state: current.status, expired: false };
  if (usable.length > 0) return { state: usable[0].status, expired: true };
  const other = offers[0];
  if (!other) return { state: "none", expired: false };
  const expired = other.status === "expired" || Boolean(other.expiresAt && other.expiresAt <= now.toISOString());
  return { state: other.status, expired };
}

export function messageThrottle(lastAnchoredAt: string | null, messageAt: string): "send" | "throttled" {
  if (!lastAnchoredAt) return "send";
  const elapsed = Date.parse(messageAt) - Date.parse(lastAnchoredAt);
  if (Number.isNaN(elapsed) || elapsed < 0) return "send";
  return elapsed < messageWindowMs ? "throttled" : "send";
}

export function messageAlertBody(role: BookingNotice["role"], site: string): string {
  const root = site.replace(/\/$/, "");
  if (role === "driver") return `Pickuply: Your customer sent you a message. Read and reply at ${root}/driver`;
  return `Pickuply: Your driver sent you a message. Read and reply at ${root}/account`;
}

export function unreadReminderBody(role: BookingNotice["role"], site: string, booked: boolean): string {
  const root = site.replace(/\/$/, "");
  if (role === "driver") {
    const path = `${root}/driver`;
    return booked
      ? `Pickuply: Your customer sent you a message about your delivery. Please read and respond at ${path}`
      : `Pickuply: Your customer sent you a message. Read and reply at ${path}`;
  }
  const path = `${root}/account`;
  return booked
    ? `Pickuply: Your driver sent you a message about your delivery. Please read and respond at ${path}`
    : `Pickuply: Your driver sent you a message. Read and reply at ${path}`;
}

export function planMessageAlert(input: MessageAlertInput): PlannedSms | null {
  if (!messageIsNew(input.messageAt, input.enabledAt)) return null;
  const recipientId = input.recipient.profileId;
  if (!recipientId || recipientId === input.senderId) return null;
  if (recipientId !== input.requesterId && recipientId !== input.driverId) return null;
  const reason = messageConversationReason(input.conversation);
  const base = {
    dedupeKey: messageAlertKey(input.threadId, recipientId, input.messageId),
    sourceId: null,
    profileId: recipientId,
    jobId: input.jobId,
    kind: "message_alert",
    body: messageAlertBody(input.recipient.role, input.settings.site),
  };
  if (reason) {
    return { ...base, phone: null, status: "skipped", reason };
  }
  const gated = planRecipientText(
    { ...input.recipient, customerId: input.requesterId, jobId: input.jobId, jobIsTest: input.jobIsTest, kind: "message_alert" },
    input.settings,
    base,
  );
  if (gated.status === "queued" && messageThrottle(input.lastAnchoredAt, input.messageAt) === "throttled") {
    return { ...gated, phone: null, status: "skipped", reason: "throttled" };
  }
  return gated;
}

export type StoredAlert = PlannedSms | "duplicate";

export type AlertWindow = {
  anchorAt: string | null;
  keys: Set<string>;
};

/** The database lock applies this one message at a time. A suppressed text does not move the window. */
export function acceptMessageAlert(window: AlertWindow, messageAt: string, plan: PlannedSms): { window: AlertWindow; stored: StoredAlert } {
  if (window.keys.has(plan.dedupeKey)) return { window, stored: "duplicate" };
  const keys = new Set(window.keys);
  keys.add(plan.dedupeKey);
  if (plan.status !== "queued") return { window: { ...window, keys }, stored: plan };
  if (messageThrottle(window.anchorAt, messageAt) === "throttled") {
    return {
      window: { ...window, keys },
      stored: { ...plan, phone: null, status: "skipped", reason: "throttled" },
    };
  }
  return { window: { anchorAt: messageAt, keys }, stored: plan };
}

export function unreadEpisode(
  messages: { id: string; senderId: string; createdAt: string }[],
  recipientId: string,
  readAt: string | null,
): { id: string; at: string } | null {
  const unread = messages
    .filter((message) => message.senderId !== recipientId && (!readAt || message.createdAt > readAt))
    .sort((left, right) => (left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0));
  const oldest = unread[0];
  return oldest ? { id: oldest.id, at: oldest.createdAt } : null;
}

/** A pending reminder is checked again immediately before the carrier request. */
export function reminderDispatchBlock(input: {
  conversationReason: string | null;
  read: boolean;
}): string | null {
  if (input.conversationReason) return input.conversationReason;
  if (input.read) return "already_read";
  return null;
}

export function alertDispatchBlock(conversationReason: string | null): string | null {
  return conversationReason;
}

export async function saveThenNotify(save: () => Promise<string>, notify: (messageId: string) => Promise<void>): Promise<string> {
  const messageId = await save();
  try {
    await notify(messageId);
  } catch {
    // The message is already saved. The scheduled text job retries a queued row.
  }
  return messageId;
}

export async function queueThenDispatch(queue: () => Promise<void>, dispatch: () => Promise<void>): Promise<void> {
  await queue();
  try {
    await dispatch();
  } catch {
    // The outbox row stays queued for the five-minute job.
  }
}
