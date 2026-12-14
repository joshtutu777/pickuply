import assert from "node:assert/strict";
import test from "node:test";
import type { BookingNotice, TimerJob, TransactionalSettings } from "./transactional";
import {
  nextOfferReminder,
  planDeliveryReminders,
  lowerOfferChoice,
  planLowerOffer,
  planOfferReminders,
  planPickupReminders,
  planScheduledAck,
  planSupportCase,
  planUnreadReminder,
  type OfferReminderJob,
} from "./reminders";

const settings: TransactionalSettings = {
  enabledAt: "2026-11-26T12:00:00.000Z",
  audience: "eligible",
  adminPhone: "15555550199",
  platformSms: true,
  platformBps: 1500,
  site: "https://pickuplyapp.com",
  pilotOnly: false,
  pilotProfileIds: [],
};

function customer(overrides: Partial<BookingNotice> = {}): BookingNotice {
  return {
    id: "customer",
    profileId: "customer-1",
    jobId: "job-1",
    kind: "offer",
    role: "customer",
    customerId: "customer-1",
    isTest: false,
    jobIsTest: false,
    online: false,
    smsEnabled: true,
    optedOut: false,
    hasConsent: true,
    phone: "15555550100",
    service: "delivery",
    city: "Suwanee",
    urgency: "scheduled",
    priceCents: 5000,
    earningsCents: null,
    createdAt: "2026-11-26T17:00:00.000Z",
    checkedAt: null,
    ...overrides,
  };
}

function offerJob(overrides: Partial<OfferReminderJob> = {}): OfferReminderJob {
  return {
    jobId: "job-1",
    status: "open",
    paused: false,
    windowPassed: false,
    activeOfferCount: 2,
    lowestCents: 6825,
    firstOfferAt: "2026-11-26T17:00:00.000Z",
    enabledAt: "2026-11-26T12:00:00.000Z",
    sentStages: [],
    customer: customer(),
    ...overrides,
  };
}

const afternoon = new Date("2026-11-26T18:00:00.000Z");
const quietNight = new Date("2026-11-27T03:00:00.000Z");
const morning = new Date("2026-11-27T13:00:00.000Z");

test("a request with no offer, a closed request, or a passed window is not reminded", () => {
  assert.equal(planOfferReminders(offerJob({ activeOfferCount: 0 }), settings, afternoon).length, 0);
  assert.equal(planOfferReminders(offerJob({ status: "assigned" }), settings, afternoon).length, 0);
  assert.equal(planOfferReminders(offerJob({ status: "cancelled" }), settings, afternoon).length, 0);
  assert.equal(planOfferReminders(offerJob({ windowPassed: true }), settings, afternoon).length, 0);
  assert.equal(planOfferReminders(offerJob({ firstOfferAt: "2026-11-26T11:00:00.000Z" }), settings, afternoon).length, 0);
});

test("the first reminder waits 30 minutes and later offers do not restart it", () => {
  assert.equal(planOfferReminders(offerJob(), settings, new Date("2026-11-26T17:29:00.000Z")).length, 0);
  const due = planOfferReminders(offerJob({ activeOfferCount: 4 }), settings, afternoon);
  assert.equal(due.length, 1);
  assert.match(due[0].body, /continue to payment/);
  assert.match(due[0].body, /https:\/\/pickuplyapp\.com\/jobs\/job-1/);
  assert.match(due[0].body, /\$68\.25/);
  assert.equal(due[0].dedupeKey, "offer-reminder:job-1:30m");
});

test("quiet hours defer every due reminder and morning sends only the latest", () => {
  assert.equal(planOfferReminders(offerJob(), settings, quietNight).length, 0);
  const morningPlans = planOfferReminders(offerJob(), settings, morning);
  assert.equal(morningPlans.filter((plan) => plan.status === "queued").length, 1);
  assert.match(morningPlans.find((plan) => plan.status === "queued")?.body ?? "", /still open/);
  assert.deepEqual(
    morningPlans.filter((plan) => plan.status === "skipped").map((plan) => plan.dedupeKey),
    ["offer-reminder:job-1:30m", "offer-reminder:job-1:2h"],
  );
  const next = nextOfferReminder("2026-11-26T17:00:00.000Z", [], quietNight);
  assert.equal(next?.id, "30m");
  assert.notEqual(next?.at, "2026-11-26T17:30:00.000Z");
});

test("a lower price texts once, waits two hours, and ignores offers from before the alert was turned on", () => {
  const offers = [
    { id: "old", createdAt: "2026-11-26T16:00:00.000Z", totalCents: 10000 },
    { id: "drop", createdAt: "2026-11-26T18:00:00.000Z", totalCents: 8000 },
  ];
  const now = new Date("2026-11-26T18:05:00.000Z");
  assert.equal(lowerOfferChoice({ offers, sentIds: [], lastSentAt: null, enabledAt: "2026-11-26T17:00:00.000Z", now })?.id, "drop");
  assert.equal(lowerOfferChoice({ offers, sentIds: [], lastSentAt: null, enabledAt: "2026-11-26T19:00:00.000Z", now }), null);
  assert.equal(
    lowerOfferChoice({ offers, sentIds: [], lastSentAt: "2026-11-26T17:30:00.000Z", enabledAt: "2026-11-26T12:00:00.000Z", now }),
    null,
  );
  const plans = planLowerOffer({
    jobId: "job-1",
    status: "open",
    paused: false,
    windowPassed: false,
    enabledAt: "2026-11-26T17:00:00.000Z",
    offers,
    sentIds: [],
    lastSentAt: null,
    activeCount: 2,
    customer: customer(),
    settings,
    now,
  });
  assert.match(plans[0]?.body ?? "", /lower price/);
  assert.match(plans[0]?.body ?? "", /\$80/);
  assert.match(plans[0]?.body ?? "", /\/jobs\/job-1/);
  const blocked = lowerOfferChoice({
    offers: [
      { id: "gone", createdAt: "2026-11-26T16:30:00.000Z", totalCents: 4000, available: false },
      { id: "open", createdAt: "2026-11-26T17:30:00.000Z", totalCents: 9000, available: true },
      { id: "better", createdAt: "2026-11-26T18:00:00.000Z", totalCents: 7000, available: true },
    ],
    sentIds: [],
    lastSentAt: null,
    enabledAt: "2026-11-26T17:00:00.000Z",
    now,
  });
  assert.equal(blocked?.id, "better");
  assert.equal(
    lowerOfferChoice({
      offers: [
        { id: "still", createdAt: "2026-11-26T17:30:00.000Z", totalCents: 5000, available: true },
        { id: "higher", createdAt: "2026-11-26T18:00:00.000Z", totalCents: 7000, available: true },
      ],
      sentIds: [],
      lastSentAt: null,
      enabledAt: "2026-11-26T17:00:00.000Z",
      now,
    }),
    null,
  );
});

test("a sent stage is not repeated and a pause stops the schedule", () => {
  const second = planOfferReminders(offerJob({ sentStages: ["30m"] }), settings, new Date("2026-11-26T19:30:00.000Z"));
  assert.equal(second[0]?.dedupeKey, "offer-reminder:job-1:2h");
  assert.equal(planOfferReminders(offerJob({ paused: true }), settings, afternoon).length, 0);
  assert.equal(planOfferReminders(offerJob({ customer: customer({ optedOut: true }) }), settings, afternoon).length, 0);
  assert.equal(planOfferReminders(offerJob({ customer: customer({ isTest: true }) }), settings, afternoon).length, 0);
});

test("a scheduled booking reminds the driver at 10 minutes and an admin at 20", () => {
  const waiting: TimerJob = {
    id: "job-1",
    isTest: false,
    status: "assigned",
    urgency: "today",
    service: "delivery",
    city: "Suwanee",
    priceCents: 5000,
    createdAt: "2026-11-26T17:00:00.000Z",
    authorizedAt: "2026-11-26T18:00:00.000Z",
    acknowledged: false,
    offerCount: 1,
    driverId: "driver-1",
    driver: {
      isTest: false,
      online: true,
      smsEnabled: true,
      optedOut: false,
      hasConsent: true,
      phone: "15555550101",
    },
  };
  assert.equal(planScheduledAck(waiting, settings, new Date("2026-11-26T18:09:00.000Z"), settings.enabledAt).length, 0);
  const driver = planScheduledAck(waiting, settings, new Date("2026-11-26T18:11:00.000Z"), settings.enabledAt);
  assert.match(driver[0]?.body ?? "", /waiting for your confirmation/);
  assert.equal(planScheduledAck({ ...waiting, acknowledged: true }, settings, new Date("2026-11-26T18:30:00.000Z"), settings.enabledAt).length, 0);
  assert.equal(planScheduledAck({ ...waiting, status: "en_route" }, settings, new Date("2026-11-26T18:30:00.000Z"), settings.enabledAt).length, 0);
  assert.equal(planScheduledAck({ ...waiting, urgency: "asap" }, settings, new Date("2026-11-26T18:30:00.000Z"), settings.enabledAt).length, 0);
  const admin = planScheduledAck(waiting, settings, new Date("2026-11-26T18:21:00.000Z"), settings.enabledAt);
  assert.equal(admin.some((plan) => plan.kind === "admin_no_ack"), true);
});

test("pickup reminders follow the scheduled time until the pickup is confirmed", () => {
  const pickup = {
    jobId: "job-1",
    status: "assigned",
    isTest: false,
    pickupAt: "2026-11-26T20:00:00.000Z",
    enabledAt: "2026-11-26T12:00:00.000Z",
    sent: [] as string[],
    driverId: "driver-1",
    driver: customer({ profileId: "driver-1", role: "driver", phone: "15555550101" }),
    settings,
  };
  assert.equal(planPickupReminders({ ...pickup, pickupAt: null }, new Date("2026-11-26T19:40:00.000Z")).length, 0);
  const upcoming = planPickupReminders(pickup, new Date("2026-11-26T19:40:00.000Z"));
  assert.equal(upcoming[0]?.kind, "pickup_upcoming");
  const late = planPickupReminders(pickup, new Date("2026-11-26T20:20:00.000Z"));
  assert.equal(late.filter((plan) => plan.status === "queued" && plan.kind !== "admin_pickup_late").length, 1);
  assert.equal(late.find((plan) => plan.status === "queued" && plan.profileId)?.kind, "pickup_urgent");
  assert.equal(late.some((plan) => plan.kind === "admin_pickup_late"), true);
  assert.equal(planPickupReminders({ ...pickup, status: "en_route" }, new Date("2026-11-26T20:20:00.000Z")).some((plan) => plan.kind === "pickup_urgent"), true);
  assert.equal(planPickupReminders({ ...pickup, status: "arrived" }, new Date("2026-11-26T20:20:00.000Z")).some((plan) => plan.kind === "pickup_urgent"), true);
  assert.equal(planPickupReminders({ ...pickup, status: "item_check" }, new Date("2026-11-26T20:20:00.000Z")).length, 0);
  assert.equal(planPickupReminders({ ...pickup, pickupAt: "2026-11-26T11:00:00.000Z" }, new Date("2026-11-26T20:20:00.000Z")).length, 0);
});

test("one unread episode is reminded once and an archived thread is not", () => {
  const base = {
    threadId: "thread-1",
    jobId: "job-1",
    episodeId: "message-1",
    archived: false,
    currentParticipant: true,
    enabledAt: "2026-11-26T12:00:00.000Z",
    unreadAt: "2026-11-26T18:00:00.000Z",
    sent: false,
    recipient: customer({ role: "driver", profileId: "driver-1", phone: "15555550101" }),
    settings,
  };
  assert.equal(planUnreadReminder(base, new Date("2026-11-26T18:20:00.000Z")), null);
  const due = planUnreadReminder(base, new Date("2026-11-26T18:31:00.000Z"));
  assert.match(due?.body ?? "", /Your customer sent you a message/);
  assert.equal(planUnreadReminder({ ...base, sent: true }, new Date("2026-11-26T18:40:00.000Z")), null);
  assert.equal(planUnreadReminder({ ...base, archived: true }, new Date("2026-11-26T18:40:00.000Z")), null);
  assert.equal(planUnreadReminder({ ...base, currentParticipant: false }, new Date("2026-11-26T18:40:00.000Z")), null);
  const customerText = planUnreadReminder(
    { ...base, recipient: customer() },
    new Date("2026-11-26T18:31:00.000Z"),
  );
  assert.match(customerText?.body ?? "", /https:\/\/pickuplyapp\.com\/account$/);
});

test("support alerts the admin immediately and escalates until an admin replies", () => {
  const support = {
    id: "case-1",
    label: "1042",
    linkPath: "/admin/help/case-1",
    isTest: false,
    status: "open",
    enabledAt: "2026-11-26T12:00:00.000Z",
    owner: customer(),
    ownerRole: "customer" as const,
    events: [{ id: "opened", at: "2026-11-26T18:00:00.000Z", party: "customer" as const, firstName: "Ava" }],
    sentKeys: [],
    settings,
  };
  const opened = planSupportCase(support, new Date("2026-11-26T18:00:00.000Z"));
  assert.match(opened[0]?.body ?? "", /support case #1042/);
  assert.equal(opened[0]?.body.includes("secret details"), false);
  const waiting = planSupportCase(support, new Date("2026-11-26T18:31:00.000Z"));
  assert.equal(waiting.some((plan) => plan.dedupeKey.includes("wait:30m")), true);
  const late = planSupportCase({ ...support, sentKeys: ["support:new:case-1:opened", "support:wait:30m:case-1:2026-11-26T18:00:00.000Z"] }, new Date("2026-11-26T20:01:00.000Z"));
  assert.equal(late.some((plan) => plan.dedupeKey.includes("wait:2h")), true);
  const answered = planSupportCase(
    {
      ...support,
      events: [
        ...support.events,
        { id: "admin-1", at: "2026-11-26T18:20:00.000Z", party: "admin", firstName: "Admin" },
      ],
    },
    new Date("2026-11-26T20:30:00.000Z"),
  );
  assert.equal(answered.some((plan) => plan.kind === "support_wait"), false);
  assert.equal(answered.some((plan) => plan.kind === "support_admin_reply"), true);
  assert.equal(planSupportCase({ ...support, status: "resolved" }, new Date("2026-11-26T20:30:00.000Z")).length, 0);
  const reopened = planSupportCase(
    {
      ...support,
      status: "open",
      sentKeys: ["support:new:case-1:opened"],
      events: [
        ...support.events,
        { id: "reply-1", at: "2026-11-26T21:00:00.000Z", party: "customer", firstName: "Ava" },
      ],
    },
    new Date("2026-11-26T21:00:00.000Z"),
  );
  assert.equal(reopened.some((plan) => plan.kind === "support_reply"), true);
  assert.equal(planSupportCase(support, new Date("2026-11-26T18:00:00.000Z"))[0]?.dedupeKey, opened[0]?.dedupeKey);
});

test("delivery confirmation reminders stop when the customer confirms, reports an issue, or the capture window ends", () => {
  const job = {
    jobId: "588c21d4-47e1-4ce9-9897-7a1ee9bf6dcf",
    status: "delivered",
    deliveredAt: "2026-12-02T15:00:00.000Z",
    confirmedAt: null,
    paymentStatus: "authorized",
    disputed: false,
    enabledAt: "2026-12-01T12:00:00.000Z",
    sentStages: [] as string[],
    customer: customer(),
    settings,
  };
  assert.equal(planDeliveryReminders(job, new Date("2026-12-02T15:20:00.000Z")).length, 0);
  const first = planDeliveryReminders(job, new Date("2026-12-02T15:40:00.000Z"));
  assert.equal(first.filter((plan) => plan.status === "queued").length, 1);
  assert.match(first[0]?.body ?? "", /awaiting confirmation/);
  assert.match(first[0]?.body ?? "", /\/jobs\/588c21d4-47e1-4ce9-9897-7a1ee9bf6dcf$/);
  const overlapped = planDeliveryReminders(job, new Date("2026-12-02T17:30:00.000Z"));
  assert.equal(overlapped.filter((plan) => plan.status === "queued").length, 1);
  assert.equal(overlapped.some((plan) => plan.reason === "consolidated"), true);
  assert.equal(planDeliveryReminders({ ...job, sentStages: ["30m", "2h"] }, new Date("2026-12-03T13:00:00.000Z")).some((plan) => plan.body.includes("report any issue")), true);
  assert.equal(planDeliveryReminders({ ...job, confirmedAt: "2026-12-02T16:00:00.000Z" }, new Date("2026-12-02T17:30:00.000Z")).length, 0);
  assert.equal(planDeliveryReminders({ ...job, disputed: true }, new Date("2026-12-02T17:30:00.000Z")).length, 0);
  assert.equal(planDeliveryReminders({ ...job, paymentStatus: "captured" }, new Date("2026-12-02T17:30:00.000Z")).length, 0);
  assert.equal(planDeliveryReminders({ ...job, customer: customer({ optedOut: true }) }, new Date("2026-12-02T17:30:00.000Z")).length, 0);
  assert.equal(planDeliveryReminders({ ...job, customer: customer({ hasConsent: false }) }, new Date("2026-12-02T17:30:00.000Z")).length, 0);
  assert.equal(planDeliveryReminders({ ...job, deliveredAt: "2026-12-02T01:00:00.000Z" }, new Date("2026-12-02T02:00:00.000Z")).length, 0);
  assert.equal(planDeliveryReminders(job, new Date("2026-12-03T15:00:00.000Z")).length, 0);
  const again = planDeliveryReminders({ ...job, sentStages: ["30m"] }, new Date("2026-12-02T15:40:00.000Z"));
  assert.equal(again.length, 0);
});
