import assert from "node:assert/strict";
import test from "node:test";
import { deliveryLabel } from "@/components/admin/sms-section";
import {
  acceptMessageAlert,
  alertDispatchBlock,
  legacyMessageSms,
  messageAlertBody,
  messageConversationReason,
  offerStateFor,
  planMessageAlert,
  queueThenDispatch,
  reminderDispatchBlock,
  saveThenNotify,
  unreadEpisode,
  type AlertWindow,
  type MessageAlertInput,
  type MessageConversation,
} from "@/lib/notifications/message-sms";
import { planUnreadReminder } from "@/lib/notifications/reminders";
import { planLifecycle, type BookingNotice, type TransactionalSettings } from "@/lib/notifications/transactional";

const settings: TransactionalSettings = {
  enabledAt: "2026-12-02T15:00:00.000Z",
  audience: "eligible",
  adminPhone: "15555550199",
  platformSms: true,
  platformBps: 1500,
  site: "https://pickuplyapp.com",
  pilotOnly: false,
  pilotProfileIds: [],
};

const enabledAt = "2026-12-02T15:00:00.000Z";
const messageAt = "2026-12-02T16:00:00.000Z";

function person(overrides: Partial<BookingNotice> = {}): BookingNotice {
  return {
    id: "driver-1",
    profileId: "driver-1",
    jobId: "job-1",
    kind: "message_alert",
    role: "driver",
    customerId: "customer-1",
    isTest: false,
    jobIsTest: false,
    online: false,
    smsEnabled: true,
    optedOut: false,
    hasConsent: true,
    phone: "15555550123",
    service: "delivery",
    city: "Suwanee",
    urgency: "scheduled",
    priceCents: 5000,
    earningsCents: null,
    createdAt: messageAt,
    checkedAt: null,
    ...overrides,
  };
}

function conversation(overrides: Partial<MessageConversation> = {}): MessageConversation {
  return {
    kind: "job",
    archived: false,
    closed: false,
    jobStatus: "assigned",
    assignedDriverId: "driver-1",
    threadDriverId: "driver-1",
    offerState: "chosen",
    offerExpired: false,
    ...overrides,
  };
}

function alert(overrides: Partial<MessageAlertInput> = {}): MessageAlertInput {
  return {
    threadId: "thread-1",
    messageId: "message-1",
    messageAt,
    enabledAt,
    senderId: "customer-1",
    requesterId: "customer-1",
    driverId: "driver-1",
    jobId: "job-1",
    jobIsTest: false,
    conversation: conversation(),
    recipient: person(),
    settings,
    lastAnchoredAt: null,
    ...overrides,
  };
}

function emptyWindow(): AlertWindow {
  return { anchorAt: null, keys: new Set() };
}

test("a booking detail message still queues the driver's existing message alert", () => {
  const plan = planMessageAlert(alert());
  assert.equal(plan?.status, "queued");
  assert.equal(plan?.profileId, "driver-1");
  assert.equal(plan?.kind, "message_alert");
  assert.match(plan?.body ?? "", /Your customer sent you a message/);
  assert.equal(plan?.body, messageAlertBody("driver", settings.site));
});

test("a customer message to an assigned driver is queued for the driver", () => {
  const plan = planMessageAlert(alert());
  assert.equal(plan?.status, "queued");
  assert.equal(plan?.kind, "message_alert");
  assert.equal(plan?.phone, "+15555550123");
  assert.equal(plan?.body, messageAlertBody("driver", settings.site));
  assert.equal(plan?.body?.includes("secret message"), false);
  assert.ok((plan?.body?.length ?? 0) <= 160);
});

test("a driver message to a booked customer is queued for the customer", () => {
  const plan = planMessageAlert(
    alert({
      senderId: "driver-1",
      messageId: "message-2",
      recipient: person({ id: "customer-1", profileId: "customer-1", role: "customer", phone: "+15555550124", smsEnabled: false }),
    }),
  );
  assert.equal(plan?.status, "queued");
  assert.equal(plan?.profileId, "customer-1");
  assert.equal(plan?.body, "Pickuply: Your driver sent you a message. Read and reply at https://pickuplyapp.com/account");
  assert.equal(plan?.phone, "+15555550124");
});

test("a customer can text a driver who has an active offer before booking", () => {
  const plan = planMessageAlert(
    alert({
      conversation: conversation({
        jobStatus: "open",
        assignedDriverId: null,
        offerState: "active",
      }),
    }),
  );
  assert.equal(plan?.status, "queued");
  assert.equal(plan?.reason, null);
});

test("a driver can reply before booking", () => {
  const plan = planMessageAlert(
    alert({
      senderId: "driver-1",
      recipient: person({ id: "customer-1", profileId: "customer-1", role: "customer", phone: "15555550124" }),
      conversation: conversation({ jobStatus: "open", assignedDriverId: null, offerState: "active" }),
    }),
  );
  assert.equal(plan?.status, "queued");
  assert.match(plan?.body ?? "", /pickuplyapp\.com\/account$/);
});

test("a phone without a leading plus and an E.164 phone both normalize", () => {
  const national = planMessageAlert(alert());
  const e164 = planMessageAlert(alert({ recipient: person({ phone: "+15555550123" }), messageId: "message-e164" }));
  assert.equal(national?.phone, "+15555550123");
  assert.equal(e164?.phone, "+15555550123");
});

test("opted out, missing consent, and a driver's text preference are recorded without sending", () => {
  const optedOut = planMessageAlert(alert({ recipient: person({ optedOut: true }) }));
  const noConsent = planMessageAlert(alert({ recipient: person({ hasConsent: false }), messageId: "message-consent" }));
  const preference = planMessageAlert(alert({ recipient: person({ smsEnabled: false }), messageId: "message-pref" }));
  assert.equal(optedOut?.status, "skipped");
  assert.equal(optedOut?.reason, "opted_out");
  assert.equal(noConsent?.reason, "no_consent");
  assert.equal(preference?.reason, "preference_off");
  assert.notEqual(optedOut?.status, "queued");
});

test("a customer's optional text checkbox does not block a message text", () => {
  const plan = planMessageAlert(
    alert({
      senderId: "driver-1",
      recipient: person({ id: "customer-1", profileId: "customer-1", role: "customer", smsEnabled: false, phone: "15555550124" }),
    }),
  );
  assert.equal(plan?.status, "queued");
});

test("messages inside five minutes are throttled and a later message can send", () => {
  const first = planMessageAlert(alert());
  assert.ok(first);
  const inside = acceptMessageAlert(emptyWindow(), messageAt, first);
  assert.equal(inside.stored === "duplicate" ? "" : inside.stored.status, "queued");
  const second = planMessageAlert(alert({ messageId: "message-2", messageAt: "2026-12-02T16:04:00.000Z" }));
  assert.ok(second);
  const throttled = acceptMessageAlert(inside.window, "2026-12-02T16:04:00.000Z", second);
  assert.equal(throttled.stored === "duplicate" ? "" : throttled.stored.reason, "throttled");
  assert.equal(throttled.window.anchorAt, messageAt);
  const third = planMessageAlert(alert({ messageId: "message-3", messageAt: "2026-12-02T16:06:00.000Z" }));
  assert.ok(third);
  const later = acceptMessageAlert(throttled.window, "2026-12-02T16:06:00.000Z", third);
  assert.equal(later.stored === "duplicate" ? "" : later.stored.status, "queued");
  assert.equal(later.window.anchorAt, "2026-12-02T16:06:00.000Z");
});

test("two driver conversations can each text the same customer", () => {
  const first = planMessageAlert(
    alert({
      threadId: "thread-a",
      driverId: "driver-1",
      senderId: "driver-1",
      recipient: person({ id: "customer-1", profileId: "customer-1", role: "customer", phone: "15555550124" }),
      conversation: conversation({ jobStatus: "open", assignedDriverId: null, threadDriverId: "driver-1", offerState: "active" }),
    }),
  );
  const second = planMessageAlert(
    alert({
      threadId: "thread-b",
      messageId: "message-b",
      driverId: "driver-2",
      senderId: "driver-2",
      recipient: person({ id: "customer-1", profileId: "customer-1", role: "customer", phone: "15555550124" }),
      conversation: conversation({
        jobStatus: "open",
        assignedDriverId: null,
        threadDriverId: "driver-2",
        offerState: "active",
      }),
    }),
  );
  assert.equal(first?.status, "queued");
  assert.equal(second?.status, "queued");
  assert.notEqual(first?.dedupeKey, second?.dedupeKey);
});

test("the same message is stored once when the send is retried", () => {
  const plan = planMessageAlert(alert());
  assert.ok(plan);
  const first = acceptMessageAlert(emptyWindow(), messageAt, plan);
  const retry = acceptMessageAlert(first.window, messageAt, plan);
  assert.equal(retry.stored, "duplicate");
  assert.equal(retry.window.keys.size, 1);
});

test("an unread offer conversation and an unread booking each qualify once", () => {
  const offer = planUnreadReminder(
    {
      threadId: "thread-1",
      jobId: "job-1",
      episodeId: "message-1",
      archived: false,
      currentParticipant: true,
      booked: false,
      enabledAt,
      unreadAt: messageAt,
      sent: false,
      recipient: person(),
      settings,
    },
    new Date("2026-12-02T16:31:00.000Z"),
  );
  const booking = planUnreadReminder(
    {
      threadId: "thread-1",
      jobId: "job-1",
      episodeId: "message-1",
      archived: false,
      currentParticipant: true,
      enabledAt,
      unreadAt: messageAt,
      sent: false,
      recipient: person(),
      settings,
    },
    new Date("2026-12-02T16:31:00.000Z"),
  );
  assert.equal(offer?.kind, "unread_message");
  assert.match(offer?.body ?? "", /Read and reply at https:\/\/pickuplyapp\.com\/driver$/);
  assert.match(booking?.body ?? "", /about your delivery/);
  assert.equal(
    planUnreadReminder(
      {
        threadId: "thread-1",
        jobId: "job-1",
        episodeId: "message-1",
        archived: false,
        currentParticipant: true,
        enabledAt,
        unreadAt: messageAt,
        sent: true,
        recipient: person(),
        settings,
      },
      new Date("2026-12-02T16:40:00.000Z"),
    ),
    null,
  );
});

test("later messages do not restart the unread episode, and reading ends it", () => {
  const messages = [
    { id: "message-1", senderId: "customer-1", createdAt: "2026-12-02T16:00:00.000Z" },
    { id: "message-2", senderId: "customer-1", createdAt: "2026-12-02T16:20:00.000Z" },
  ];
  assert.deepEqual(unreadEpisode(messages, "driver-1", null), { id: "message-1", at: messages[0].createdAt });
  assert.equal(unreadEpisode(messages, "driver-1", "2026-12-02T16:21:00.000Z"), null);
  assert.deepEqual(unreadEpisode(messages, "driver-1", "2026-12-02T16:10:00.000Z"), {
    id: "message-2",
    at: messages[1].createdAt,
  });
});

test("a reminder waits through quiet hours and is checked again before it sends", () => {
  const input = {
    threadId: "thread-1",
    jobId: "job-1",
    episodeId: "message-1",
    archived: false,
    currentParticipant: true,
    enabledAt,
      unreadAt: "2026-12-03T01:40:00.000Z",
    sent: false,
    recipient: person(),
    settings,
  };
  assert.equal(planUnreadReminder(input, new Date("2026-12-03T02:15:00.000Z")), null);
  assert.equal(planUnreadReminder(input, new Date("2026-12-03T13:30:00.000Z"))?.status, "queued");
  assert.equal(reminderDispatchBlock({ conversationReason: null, read: true }), "already_read");
  assert.equal(reminderDispatchBlock({ conversationReason: "archived", read: false }), "archived");
  assert.equal(alertDispatchBlock("replaced"), "replaced");
  assert.equal(alertDispatchBlock(null), null);
});

test("archived, withdrawn, expired, replaced, and cancelled conversations are not sent", () => {
  assert.equal(planMessageAlert(alert({ conversation: conversation({ archived: true }) }))?.reason, "archived");
  assert.equal(
    planMessageAlert(
      alert({
        conversation: conversation({ jobStatus: "open", assignedDriverId: null, offerState: "withdrawn" }),
      }),
    )?.reason,
    "offer_inactive",
  );
  assert.equal(
    planMessageAlert(
      alert({
        conversation: conversation({ jobStatus: "open", assignedDriverId: null, offerState: "active", offerExpired: true }),
      }),
    )?.reason,
    "offer_inactive",
  );
  assert.equal(offerStateFor([{ status: "active", expiresAt: "2026-12-02T15:00:00.000Z" }], new Date(messageAt)).expired, true);
  assert.equal(
    planMessageAlert(alert({ conversation: conversation({ assignedDriverId: "driver-2" }) }))?.reason,
    "replaced",
  );
  assert.equal(planMessageAlert(alert({ conversation: conversation({ jobStatus: "cancelled" }) }))?.reason, "cancelled");
  assert.equal(planMessageAlert(alert({ conversation: conversation({ closed: true }) }))?.reason, "closed");
  assert.equal(
    messageConversationReason(conversation({ jobStatus: "in_transit", assignedDriverId: "driver-1", threadDriverId: "driver-1" })),
    null,
  );
});

test("a competing active offer does not text a driver after another driver is assigned", () => {
  const competing = planMessageAlert(
    alert({
      conversation: conversation({ assignedDriverId: "driver-2", threadDriverId: "driver-1", offerState: "active" }),
    }),
  );
  const assigned = planMessageAlert(
    alert({
      threadId: "thread-2",
      driverId: "driver-2",
      recipient: person({ id: "driver-2", profileId: "driver-2" }),
      conversation: conversation({ assignedDriverId: "driver-2", threadDriverId: "driver-2", offerState: "chosen" }),
    }),
  );
  assert.equal(competing?.reason, "replaced");
  assert.equal(assigned?.status, "queued");
  assert.equal(assigned?.profileId, "driver-2");
});

test("a text failure does not undo the saved message, and a dispatch failure leaves the row queued", async () => {
  const saved = await saveThenNotify(
    async () => "message-1",
    async () => {
      throw new Error("provider down");
    },
  );
  assert.equal(saved, "message-1");
  let queued = false;
  await queueThenDispatch(
    async () => {
      queued = true;
    },
    async () => {
      throw new Error("drain down");
    },
  );
  assert.equal(queued, true);
});

test("a message from before activation is not planned", () => {
  assert.equal(planMessageAlert(alert({ messageAt: "2026-12-02T14:00:00.000Z" })), null);
  assert.equal(planMessageAlert(alert({ enabledAt: null })), null);
});

test("a test account is skipped and the legacy message path does not send its own text", () => {
  const plan = planMessageAlert(alert({ recipient: person({ isTest: true }) }));
  assert.equal(plan?.reason, "test_account");
  assert.equal(plan?.status, "skipped");
  assert.equal(legacyMessageSms("new_message"), true);
  assert.equal(legacyMessageSms("picked_up"), false);
});

test("admin texts can show queued, accepted, delivered, failed, undelivered, and skipped message rows", () => {
  const plan = planMessageAlert(alert({ conversation: conversation({ archived: true }) }));
  assert.equal(plan?.kind, "message_alert");
  assert.equal(plan?.status, "skipped");
  assert.equal(plan?.reason, "archived");
  assert.equal(deliveryLabel("queued"), "Waiting to send");
  assert.equal(deliveryLabel("accepted"), "Accepted");
  assert.equal(deliveryLabel("delivered"), "Delivered");
  assert.equal(deliveryLabel("failed"), "Failed");
  assert.equal(deliveryLabel("undelivered"), "Undelivered");
  assert.equal(deliveryLabel("skipped"), "Skipped");
});

test("booking texts still plan and a message notice is not sent by that planner", () => {
  const booking = planLifecycle(person({ kind: "picked_up", role: "customer", profileId: "customer-1", phone: "15555550124" }), settings);
  assert.equal(booking.some((plan) => plan.kind === "picked_up"), true);
  assert.equal(booking.some((plan) => plan.kind === "message_alert"), false);
  const messageNotice = planLifecycle(person({ kind: "new_message" }), settings);
  assert.equal(messageNotice.length, 0);
});
