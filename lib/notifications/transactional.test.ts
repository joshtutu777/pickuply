import assert from "node:assert/strict";
import test from "node:test";
import {
  dueNotices,
  knownDriverEarnings,
  nextTransactionalStatus,
  planAckReminder,
  planAdminAck,
  bulkChainIsActive,
  smsMinuteIsIdle,
  bulkGapMs,
  bulkSubmissionMs,
  drainDeadlineMs,
  drainShouldContinue,
  drainShouldHandOff,
  shouldContinueDrain,
  followupWindow,
  isBulkTransactional,
  maxNotificationWindowMs,
  planFollowup,
  planLifecycle,
  planNoOffer,
  resolveSmsOutcome,
  runTransactionalPass,
  smsRetryDecision,
  targetNotificationWindowMs,
  transactionalRank,
  type TransactionalClock,
  transactionalProviderStatus,
  type BookingNotice,
  type PlannedSms,
  type TimerJob,
  type TransactionalIo,
  type TransactionalSettings,
} from "./transactional";

const settings: TransactionalSettings = {
  enabledAt: "2026-11-26T18:00:00.000Z",
  audience: "eligible",
  adminPhone: "15555550199",
  platformSms: true,
  platformBps: 1500,
  site: "https://pickuplyapp.com",
  pilotOnly: false,
  pilotProfileIds: [],
};

function notice(overrides: Partial<BookingNotice> = {}): BookingNotice {
  return {
    id: "notice-1",
    profileId: "profile-1",
    jobId: "job-1",
    kind: "request_received",
    role: "customer",
    isTest: false,
    jobIsTest: false,
    online: false,
    smsEnabled: true,
    optedOut: false,
    hasConsent: true,
    phone: "15555550100",
    service: "free_item",
    city: "Marietta",
    urgency: "asap",
    priceCents: 4000,
    earningsCents: 3400,
    createdAt: "2026-11-26T18:05:00.000Z",
    checkedAt: null,
    ...overrides,
  };
}

function job(overrides: Partial<TimerJob> = {}): TimerJob {
  return {
    id: "job-1",
    isTest: false,
    status: "assigned",
    urgency: "asap",
    service: "free_item",
    city: "Marietta",
    priceCents: 4000,
    createdAt: "2026-11-26T18:00:00.000Z",
    authorizedAt: "2026-11-26T18:00:00.000Z",
    acknowledged: false,
    offerCount: 0,
    driverId: "driver-1",
    driver: {
      isTest: false,
      online: false,
      smsEnabled: true,
      optedOut: false,
      hasConsent: true,
      phone: "15555550101",
    },
    ...overrides,
  };
}

test("quote jobs do not get an invented earnings amount", () => {
  assert.equal(knownDriverEarnings({ pricingMethod: "quote", offerCents: null, driverPayCents: null, platformBps: 1500 }), null);
  assert.equal(knownDriverEarnings({ pricingMethod: "fixed", offerCents: 4000, driverPayCents: null, platformBps: 1500 }), 3400);
  assert.equal(knownDriverEarnings({ pricingMethod: "fixed", offerCents: 4000, driverPayCents: 3400, platformBps: 1500 }), 3400);
});

test("old and already checked alerts are not sent again", () => {
  const rows = [
    notice({ id: "old", createdAt: "2026-11-26T17:00:00.000Z" }),
    notice({ id: "done", checkedAt: "2026-11-26T18:06:00.000Z" }),
    notice({ id: "new" }),
  ];
  assert.deepEqual(dueNotices(rows, settings.enabledAt!).map((row) => row.id), ["new"]);
});

test("a stored 11-digit number is texted and an invalid number is skipped", () => {
  const sent = planLifecycle(notice(), settings);
  assert.equal(sent[0]?.phone, "+15555550100");
  assert.equal(sent[0]?.status, "queued");
  const skipped = planLifecycle(notice({ phone: "0000000000" }), settings);
  assert.equal(skipped[0]?.status, "skipped");
  assert.equal(skipped[0]?.reason, "invalid_phone");
});

test("selecting a driver and securing payment stay two different driver texts", () => {
  const tip = planLifecycle(notice({ role: "driver", kind: "tip", text: "You got a $10 tip from Casey!", earningsCents: null }), settings)[0];
  assert.equal(tip?.status, "queued");
  assert.equal(tip?.body, "Pickuply: Great news! Your customer left you a $10 tip. The full tip has been added to your earnings. View your earnings in the app.");
  assert.equal(planLifecycle(notice({ role: "driver", kind: "tip", text: "You got a $10 tip from Casey!", optedOut: true }), settings)[0]?.reason, "opted_out");
  assert.equal(planLifecycle(notice({ role: "driver", kind: "tip", text: "You got a $10 tip from Casey!", isTest: true }), settings)[0]?.reason, "test_account");
  assert.equal(planLifecycle(notice({ role: "customer", kind: "tip_receipt", text: "Your $10 tip is paid." }), settings).length, 0);
  assert.equal(planLifecycle(notice({ role: "driver", kind: "transfer_sent" }), settings)[0]?.body.includes("not a bank deposit"), true);
  assert.equal(planLifecycle(notice({ role: "driver", kind: "transfer_sent" }), settings)[0]?.body.includes("payout was sent"), false);
  const payout = planLifecycle(notice({
    role: "driver",
    kind: "payout_initiated",
    jobId: null,
    text: "Pickuply started a bank payout of $72.25. Stripe's expected arrival date is December 8, 2026. The bank may post later. This is not a guaranteed time.",
  }), settings)[0];
  assert.match(payout?.body ?? "", /December 8, 2026/);
  assert.equal(payout?.dedupeKey, "sms:payout_initiated:notice-1");
  assert.equal(planLifecycle(notice({ role: "driver", kind: "payout_initiated", jobId: null, text: "Bank account 123456789" }), settings)[0]?.body.includes("123456789"), false);
  assert.equal(planLifecycle(notice({ role: "driver", kind: "payout_paid", jobId: null, optedOut: true, text: "Stripe marked your bank payout paid." }), settings)[0]?.reason, "opted_out");

  const selectedPlans = planLifecycle(notice({ role: "driver", kind: "assigned", earningsCents: null }), settings);
  const selected = selectedPlans.find((plan) => plan.kind === "driver_selected");
  const instructions = selectedPlans.find((plan) => plan.kind === "driver_instructions");
  const cleared = planLifecycle(notice({ role: "driver", kind: "payment_confirmed", earningsCents: null }), settings)[0];
  assert.match(selected?.body ?? "", /Do not start/);
  assert.equal(selected?.body.includes("can start"), false);
  assert.match(cleared?.body ?? "", /You can start the trip/);
  assert.match(selected?.body ?? "", /https:\/\/pickuplyapp\.com\/driver$/);
  assert.equal(selected?.body.includes("/jobs/"), false);
  assert.notEqual(selected?.dedupeKey, cleared?.dedupeKey);
  assert.equal(selectedPlans.length, 2);
  assert.equal(
    instructions?.body,
    "Pickuply: Update every delivery stage in the app, upload required photos, mark delivery complete, and ask the customer to confirm receipt to finalize payment.",
  );
  assert.notEqual(instructions?.dedupeKey, selected?.dedupeKey);
});

test("the customer gets one selection text that includes the payment step", () => {
  const selected = planLifecycle(notice({ kind: "driver_confirmed" }), settings)[0];
  const payment = planLifecycle(notice({ kind: "payment_needed" }), settings)[0];
  const delivered = planLifecycle(notice({ kind: "delivered", jobStatus: "delivered" }), settings)[0];
  const finished = planLifecycle(notice({ kind: "delivered", jobStatus: "completed" }), settings)[0];
  const confirmed = planLifecycle(notice({ kind: "delivered", jobStatus: "delivered", customerConfirmedAt: "2026-11-26T19:00:00.000Z" }), settings)[0];
  assert.match(selected?.body ?? "", /not held until checkout finishes/);
  assert.match(selected?.body ?? "", /https:\/\/pickuplyapp\.com\/jobs\/job-1/);
  assert.match(selected?.body ?? "", /\$40/);
  assert.equal(payment?.status, "skipped");
  assert.equal(payment?.reason, "combined_with_driver_selected");
  assert.match(delivered?.body ?? "", /Please confirm receipt in the app/);
  assert.match(delivered?.body ?? "", /https:\/\/pickuplyapp\.com\/jobs\/job-1/);
  assert.equal(delivered?.status, "queued");
  assert.equal(finished?.reason, "already_completed");
  assert.equal(confirmed?.reason, "already_completed");
});

test("the two new booking texts keep one key and follow consent and opt-out", () => {
  const assigned = { role: "driver" as const, kind: "assigned", earningsCents: null };
  const first = planLifecycle(notice(assigned), settings);
  const again = planLifecycle(notice(assigned), settings);
  const instructions = first.find((plan) => plan.kind === "driver_instructions");
  const delivered = planLifecycle(notice({ kind: "delivered", jobStatus: "delivered" }), settings)[0];
  assert.equal(instructions?.dedupeKey, "sms:driver_instructions:job-1:profile-1");
  assert.equal(again.find((plan) => plan.kind === "driver_instructions")?.dedupeKey, instructions?.dedupeKey);
  assert.equal(delivered?.dedupeKey, "sms:delivered:job-1:profile-1");
  assert.equal(planLifecycle(notice({ ...assigned, optedOut: true }), settings).find((plan) => plan.kind === "driver_instructions")?.reason, "opted_out");
  assert.equal(planLifecycle(notice({ ...assigned, hasConsent: false }), settings).find((plan) => plan.kind === "driver_instructions")?.reason, "no_consent");
  assert.equal(planLifecycle(notice({ ...assigned, smsEnabled: false }), settings).find((plan) => plan.kind === "driver_instructions")?.reason, "preference_off");
  assert.equal(planLifecycle(notice({ kind: "delivered", jobStatus: "delivered", optedOut: true }), settings)[0]?.reason, "opted_out");
  assert.equal(planLifecycle(notice({ kind: "delivered", jobStatus: "delivered", hasConsent: false }), settings)[0]?.reason, "no_consent");
  assert.equal(planLifecycle(notice({ kind: "delivered", jobStatus: "delivered", smsEnabled: false }), settings)[0]?.status, "queued");
  for (const kind of ["payment_confirmed", "en_route", "arrived", "picked_up", "delivered", "completed"]) {
    assert.equal(planLifecycle(notice({ role: "driver", kind }), settings).some((plan) => plan.kind === "driver_instructions"), false);
  }
});

test("a new job text includes earnings only when they are known and reaches an offline driver", () => {
  const priced = planLifecycle(notice({ role: "driver", kind: "new_job", online: false }), settings)[0];
  const quote = planLifecycle(notice({ role: "driver", kind: "new_job", earningsCents: null, online: false }), settings)[0];
  assert.match(priced?.body ?? "", /You earn \$34/);
  assert.equal(quote?.body.includes("You earn"), false);
  assert.equal(priced?.status, "queued");
  const narrowed = planLifecycle(notice({ role: "driver", kind: "new_job", online: false }), { ...settings, audience: "online" })[0];
  assert.equal(narrowed?.reason, "audience_online_only");
});

test("test requests and opt-outs do not send, and a customer preference is not required", () => {
  assert.equal(planLifecycle(notice({ jobIsTest: true }), settings).find((plan) => plan.kind === "admin_new_request"), undefined);
  assert.equal(planLifecycle(notice({ isTest: true }), settings)[0]?.reason, "test_account");
  assert.equal(planLifecycle(notice({ optedOut: true }), settings)[0]?.reason, "opted_out");
  assert.equal(planLifecycle(notice({ smsEnabled: false }), settings)[0]?.status, "queued");
  assert.equal(planLifecycle(notice({ role: "driver", kind: "new_job", smsEnabled: false }), settings)[0]?.reason, "preference_off");
  assert.equal(planLifecycle(notice({ hasConsent: false }), settings)[0]?.reason, "no_consent");
});

test("an admin follow-up uses a different key from the first new-job text", () => {
  const first = planLifecycle(notice({ role: "driver", kind: "new_job" }), settings)[0];
  const follow = planFollowup(notice({ role: "driver", kind: "new_job" }), settings, "click-1");
  assert.equal(first?.kind, "new_job");
  assert.equal(follow?.kind, "admin_followup");
  assert.match(first?.body ?? "", /https:\/\/pickuplyapp\.com\/driver$/);
  assert.match(follow?.body ?? "", /https:\/\/pickuplyapp\.com\/driver$/);
  assert.equal(first?.body.includes("/jobs/"), false);
  assert.notEqual(first?.dedupeKey, follow?.dedupeKey);
});

test("ASAP reminders wait 10 and 20 minutes and do not fire after acknowledgment", () => {
  const now = new Date("2026-11-26T18:21:00.000Z");
  const waiting = job({ authorizedAt: "2026-11-26T18:00:00.000Z" });
  assert.equal(planAckReminder(waiting, settings, new Date("2026-11-26T18:09:00.000Z")), null);
  assert.equal(planAckReminder(waiting, settings, now)?.kind, "ack_reminder");
  assert.match(planAckReminder(waiting, settings, now)?.body ?? "", /https:\/\/pickuplyapp\.com\/driver$/);
  assert.equal(planAdminAck(waiting, settings, new Date("2026-11-26T18:19:00.000Z")), null);
  assert.equal(planAdminAck(waiting, settings, now)?.kind, "admin_no_ack");
  assert.equal(planAckReminder(job({ acknowledged: true }), settings, now), null);
  assert.equal(planAdminAck(job({ acknowledged: true }), settings, now), null);
  assert.equal(planAckReminder(job({ urgency: "today" }), settings, now), null);
  const quiet = job({ status: "open", createdAt: "2026-11-26T18:00:00.000Z", offerCount: 0 });
  assert.equal(planNoOffer(quiet, settings, new Date("2026-11-26T18:14:00.000Z")), null);
  assert.equal(planNoOffer(quiet, settings, new Date("2026-11-26T18:16:00.000Z"))?.kind, "admin_no_offer");
  assert.equal(planNoOffer(job({ status: "open", offerCount: 1, createdAt: "2026-11-26T18:00:00.000Z" }), settings, now), null);
  const scheduled = job({
    status: "open",
    urgency: "today",
    offerCount: 0,
    createdAt: "2026-11-26T18:00:00.000Z",
    alertsEnabledAt: "2026-11-26T12:00:00.000Z",
  });
  assert.equal(planNoOffer(scheduled, settings, new Date("2026-11-26T19:00:00.000Z")), null);
  assert.equal(planNoOffer(scheduled, settings, new Date("2026-11-26T20:00:00.000Z"))?.kind, "admin_no_offer");
  assert.equal(
    planNoOffer({ ...scheduled, alertsEnabledAt: "2026-11-26T19:00:00.000Z" }, settings, new Date("2026-11-26T21:00:00.000Z")),
    null,
  );
});

test("admin alerts do not use the pilot list, and a manual follow-up does", () => {
  const limited = { ...settings, pilotOnly: true, pilotProfileIds: [] };
  const plans = planLifecycle(notice({ kind: "request_received" }), limited);
  assert.equal(plans.find((plan) => plan.kind === "admin_new_request")?.status, "queued");
  assert.equal(plans.find((plan) => plan.kind === "request_received")?.reason, "pilot_limited");
  const follow = planFollowup(notice({ role: "driver", kind: "new_job" }), limited, followupWindow(new Date("2026-11-26T18:00:00.000Z")));
  assert.equal(follow?.reason, "pilot_limited");
  const first = planFollowup(notice({ role: "driver", kind: "new_job", profileId: "profile-2" }), { ...limited, pilotProfileIds: ["profile-2"] }, "100");
  const repeat = planFollowup(notice({ role: "driver", kind: "new_job", profileId: "profile-2" }), { ...limited, pilotProfileIds: ["profile-2"] }, "100");
  assert.equal(first?.dedupeKey, repeat?.dedupeKey);
  assert.notEqual(first?.dedupeKey, planFollowup(notice({ role: "driver", kind: "new_job", profileId: "profile-2" }), { ...limited, pilotProfileIds: ["profile-2"] }, "101")?.dedupeKey);
});

test("a pilot list blocks every driver who is not on it, including a valid consenting driver", () => {
  const limited = { ...settings, pilotOnly: true, pilotProfileIds: ["profile-2"] };
  const blocked = planLifecycle(notice(), limited)[0];
  const allowed = planLifecycle(notice({ profileId: "profile-2" }), limited)[0];
  assert.equal(blocked?.reason, "pilot_limited");
  assert.equal(allowed?.status, "queued");
  assert.equal(planLifecycle(notice({ isTest: true }), limited)[0]?.reason, "test_account");
});

test("starting the trip counts as acknowledgment", () => {
  const now = new Date("2026-11-26T18:21:00.000Z");
  const started = job({ status: "en_route", acknowledged: false });
  assert.equal(planAckReminder(started, settings, now), null);
  assert.equal(planAdminAck(started, settings, now), null);
});

test("a temporary provider refusal can be tried once, and a lost response cannot", () => {
  assert.equal(smsRetryDecision("temporary", 1), "retry");
  assert.equal(smsRetryDecision("temporary", 2), "fail");
  assert.equal(smsRetryDecision("ambiguous", 1), "fail");
  assert.equal(smsRetryDecision("rejected", 1), "fail");
  assert.equal(smsRetryDecision("accepted", 1), "accept");
  assert.equal(resolveSmsOutcome({ ok: true, sid: null, error: null }), "ambiguous");
  assert.equal(resolveSmsOutcome({ ok: false, sid: "SM1", error: null, outcome: "accepted" }), "accepted");
});

test("provider statuses stay distinct and a delivered text is not rewritten", () => {
  assert.equal(transactionalProviderStatus("undelivered"), "undelivered");
  assert.equal(transactionalProviderStatus("sent"), "accepted");
  assert.equal(nextTransactionalStatus("delivered", "failed"), "delivered");
  assert.equal(nextTransactionalStatus("accepted", "undelivered"), "undelivered");
});

test("a failed send, a repeat, and two workers do not throw or send twice", async () => {
  const claimed = new Set<string>();
  const sent: string[] = [];
  const rows = [notice({ kind: "payment_confirmed" })];
  const io = fakeIo(rows, claimed, sent, async () => {
    throw new Error("provider down");
  });
  const first = await runTransactionalPass(io, new Date("2026-11-26T18:10:00.000Z"));
  assert.equal(first.failed, 1);
  assert.equal(sent.length, 1);
  rows[0] = notice({ kind: "payment_confirmed", checkedAt: "2026-11-26T18:10:00.000Z" });
  const second = await runTransactionalPass(io, new Date("2026-11-26T18:11:00.000Z"));
  assert.equal(second.sent, 0);

  const open = [notice({ id: "race", kind: "payment_failed" })];
  const shared = new Set<string>();
  const calls: string[] = [];
  const racing = fakeIo(open, shared, calls, async () => ({ ok: true, sid: "SM1", error: null }));
  const [left, right] = await Promise.all([
    runTransactionalPass(racing, new Date("2026-11-26T18:10:00.000Z")),
    runTransactionalPass(racing, new Date("2026-11-26T18:10:00.000Z")),
  ]);
  assert.equal(left.sent + right.sent, 1);
  assert.equal(calls.length, 1);
});

test("turning the feature off sends nothing and holds queued texts", async () => {
  const calls: string[] = [];
  let held = 0;
  const io = fakeIo([notice()], new Set(), calls, async () => ({ ok: true, sid: "SM1", error: null }));
  io.settings = async () => ({ ...settings, enabledAt: null });
  io.suspendUnsent = async () => {
    held += 1;
  };
  const result = await runTransactionalPass(io, new Date("2026-11-26T18:10:00.000Z"));
  assert.deepEqual(result, { sent: 0, skipped: 0, failed: 0, remaining: false });
  assert.equal(calls.length, 0);
  assert.equal(held, 1);
});

function newJobPlan(index: number): PlannedSms {
  return {
    dedupeKey: `sms:new_job:job-1:driver-${index}`,
    sourceId: null,
    profileId: `driver-${index}`,
    jobId: "job-1",
    kind: "new_job",
    body: "New pickup in Marietta.",
    phone: `+1555555${String(1000 + index)}`,
    status: "queued",
    reason: null,
  };
}

function pacedClock(startMs: number): { clock: TransactionalClock; elapsed: () => number } {
  let nowMs = startMs;
  return {
    clock: {
      now: () => nowMs,
      sleep: async (ms: number) => {
        nowMs += ms;
      },
    },
    elapsed: () => nowMs - startMs,
  };
}

test("sixty one-segment texts fit the registered carrier pace", () => {
  assert.equal(bulkGapMs(1), 4_000);
  assert.equal(bulkGapMs(2), 8_000);
  assert.equal(bulkSubmissionMs(60, 1), 59 * 4_000);
  assert.ok(bulkSubmissionMs(60, 1) <= targetNotificationWindowMs);
  assert.ok(bulkSubmissionMs(60, 1) < maxNotificationWindowMs);
  assert.ok(transactionalRank("admin_new_request") < transactionalRank("new_job"));
  assert.ok(transactionalRank("offer") < transactionalRank("new_job"));
  assert.ok(transactionalRank("cleared_to_start") < transactionalRank("ack_reminder"));
});

test("sixty new-job texts are submitted within five minutes, after critical texts", async () => {
  const start = Date.parse("2026-11-26T18:00:00.000Z");
  const { clock, elapsed } = pacedClock(start);
  const sent: string[] = [];
  const claimed = new Set<string>();
  let last: number | null = null;
  const plans = Array.from({ length: 60 }, (_, index) => newJobPlan(index));
  const payment = notice({ id: "pay", kind: "payment_confirmed", phone: "15555550110" });
  const io = fakeIo([payment], claimed, sent, async () => ({ ok: true, sid: "SM1", error: null }));
  io.timers = async () => plans.filter((plan) => !claimed.has(plan.dedupeKey));
  io.jobOpen = async () => true;
  io.lastBulkSentAt = async () => last;
  io.noteBulkSent = async (at) => {
    last = at;
  };
  let remaining = true;
  let guard = 0;
  while (remaining && guard < 40) {
    const result = await runTransactionalPass(io, new Date(clock.now()), clock);
    remaining = result.remaining;
    guard += 1;
  }
  assert.equal(remaining, false);
  assert.equal(sent[0], "+15555550110");
  assert.equal(sent.length, 61);
  assert.equal(elapsed(), bulkSubmissionMs(60, 1));
  assert.ok(elapsed() <= targetNotificationWindowMs);
  assert.equal(isBulkTransactional("new_job"), true);
});

test("one slice submits a few new-job texts and leaves the rest queued", async () => {
  const start = Date.parse("2026-11-26T18:00:00.000Z");
  const { clock } = pacedClock(start);
  const sent: string[] = [];
  const claimed = new Set<string>();
  const plans = Array.from({ length: 60 }, (_, index) => newJobPlan(index));
  let checks = 0;
  const reminder = {
    ...newJobPlan(0),
    dedupeKey: "sms:offer_reminder:job-1:customer",
    kind: "offer_reminder",
    profileId: "customer-1",
    phone: "+15555550199",
  };
  const io = fakeIo([], claimed, sent, async () => ({ ok: true, sid: "SM1", error: null }));
  io.pending = async () => plans.filter((plan) => !claimed.has(plan.dedupeKey));
  io.timers = async () => [reminder].filter((plan) => !claimed.has(plan.dedupeKey));
  io.jobOpen = async () => {
    checks += 1;
    return true;
  };
  const result = await runTransactionalPass(io, new Date(start), clock);
  assert.equal(result.remaining, true);
  assert.equal(result.sent, 4);
  assert.equal(claimed.size, 4);
  assert.equal(checks, 4);
  assert.equal(sent.at(-1), "+15555550199");
  assert.equal(shouldContinueDrain(result), true);
  assert.equal(drainShouldContinue(result, drainDeadlineMs - 1), true);
  assert.equal(drainShouldHandOff(result, drainDeadlineMs - 1), false);
  assert.equal(drainShouldContinue(result, drainDeadlineMs), false);
  assert.equal(drainShouldHandOff(result, drainDeadlineMs), true);
  assert.equal(shouldContinueDrain({ sent: 0, skipped: 0, failed: 0, remaining: true }), false);
  assert.equal(shouldContinueDrain({ sent: 0, skipped: 0, failed: 1, remaining: true }), true);
  assert.equal(bulkChainIsActive(start, start + 14_000), true);
  assert.equal(bulkChainIsActive(start, start + 15_000), false);
  assert.equal(bulkChainIsActive(null, start), false);
  const quiet = {
    textsEnabled: true,
    queued: false,
    uncheckedNotices: false,
    openJobs: false,
    assignedAuthorized: false,
    upcomingPickups: false,
    pendingMessages: false,
    otherDue: false,
  };
  assert.equal(smsMinuteIsIdle(quiet), true);
  assert.equal(smsMinuteIsIdle({ ...quiet, assignedAuthorized: true }), false);
  assert.equal(smsMinuteIsIdle({ ...quiet, queued: true }), false);
  assert.equal(smsMinuteIsIdle({ ...quiet, textsEnabled: false, queued: true }), false);
  assert.equal(smsMinuteIsIdle({ ...quiet, textsEnabled: false }), true);
  assert.equal(smsMinuteIsIdle({ ...quiet, pendingMessages: true }), false);
});

test("a fresh slice still submits when the carrier gap is longer than the slice", async () => {
  const start = Date.parse("2026-11-26T18:00:00.000Z");
  const { clock, elapsed } = pacedClock(start);
  const sent: string[] = [];
  const claimed = new Set<string>();
  const long = { ...newJobPlan(0), body: "a".repeat(320) };
  const next = newJobPlan(1);
  const io = fakeIo([], claimed, sent, async () => ({ ok: true, sid: "SM1", error: null }));
  io.pending = async () => [long, next].filter((plan) => !claimed.has(plan.dedupeKey));
  io.jobOpen = async () => true;
  io.lastBulkSentAt = async () => start;
  const result = await runTransactionalPass(io, new Date(start), clock);
  assert.equal(result.sent, 1);
  assert.equal(result.remaining, true);
  assert.equal(elapsed(), bulkGapMs(3));
  assert.deepEqual(sent, ["+15555551000"]);
});

test("a queued driver text is not sent after STOP", async () => {
  const sent: string[] = [];
  const claimed = new Set<string>();
  const io = fakeIo([], claimed, sent, async () => ({ ok: true, sid: "SM1", error: null }));
  io.pending = async () => [newJobPlan(0)];
  io.jobOpen = async () => true;
  io.optedOut = async () => true;
  const result = await runTransactionalPass(io, new Date("2026-11-26T18:00:00.000Z"));
  assert.equal(sent.length, 0);
  assert.equal(result.skipped, 1);
  assert.equal(result.sent, 0);
});

test("a request that is no longer open does not keep sending new-job texts", async () => {
  const { clock } = pacedClock(Date.parse("2026-11-26T18:00:00.000Z"));
  const sent: string[] = [];
  const claimed = new Set<string>();
  let last: number | null = null;
  let open = true;
  const plans = Array.from({ length: 20 }, (_, index) => newJobPlan(index));
  const io = fakeIo([], claimed, sent, async () => {
    if (sent.length >= 10) open = false;
    return { ok: true, sid: "SM1", error: null };
  });
  io.timers = async () => plans.filter((plan) => !claimed.has(plan.dedupeKey));
  io.jobOpen = async () => open;
  io.lastBulkSentAt = async () => last;
  io.noteBulkSent = async (at) => {
    last = at;
  };
  let remaining = true;
  let guard = 0;
  while (remaining && guard < 20) {
    const result = await runTransactionalPass(io, new Date(clock.now()), clock);
    remaining = result.remaining;
    guard += 1;
  }
  assert.equal(sent.length, 10);
  assert.equal(remaining, false);
});

test("two workers submit each new-job text once", async () => {
  const { clock } = pacedClock(Date.parse("2026-11-26T18:00:00.000Z"));
  const sent: string[] = [];
  const claimed = new Set<string>();
  let last: number | null = null;
  const plans = Array.from({ length: 60 }, (_, index) => newJobPlan(index));
  const make = () => {
    const io = fakeIo([], claimed, sent, async () => ({ ok: true, sid: "SM1", error: null }));
    io.timers = async () => plans.filter((plan) => !claimed.has(plan.dedupeKey));
    io.jobOpen = async () => true;
    io.lastBulkSentAt = async () => last;
    io.noteBulkSent = async (at) => {
      last = at;
    };
    return io;
  };
  const drain = async () => {
    let remaining = true;
    let guard = 0;
    while (remaining && guard < 40) {
      const result = await runTransactionalPass(make(), new Date(clock.now()), clock);
      remaining = result.remaining;
      guard += 1;
    }
  };
  await Promise.all([drain(), drain()]);
  assert.equal(sent.length, 60);
  assert.equal(new Set(sent).size, 60);
});

function fakeIo(
  rows: BookingNotice[],
  claimed: Set<string>,
  calls: string[],
  send: TransactionalIo["send"],
): TransactionalIo {
  return {
    settings: async () => settings,
    notices: async () => rows,
    timers: async () => [],
    claim: async (plan: PlannedSms) => {
      if (claimed.has(plan.dedupeKey)) return false;
      claimed.add(plan.dedupeKey);
      return true;
    },
    send: async (phone, body) => {
      calls.push(phone);
      return send(phone, body);
    },
    mark: async () => undefined,
    checked: async (id) => {
      const row = rows.find((item) => item.id === id);
      if (row) row.checkedAt = "2026-11-26T18:10:00.000Z";
    },
  };
}

test("a customer booking text ignores the optional alert setting and has no quiet hours", () => {
  const overnight = planLifecycle(
    notice({
      kind: "offer",
      smsEnabled: false,
      hasConsent: true,
      customerId: "profile-1",
      createdAt: "2026-11-29T08:00:00.000Z",
    }),
    settings,
  )[0];
  assert.equal(overnight?.status, "queued");
  assert.equal(overnight?.body.includes("A driver offered"), true);
});

test("a customer without text consent gets an email fallback and no text", () => {
  const missing = planLifecycle(
    notice({ kind: "offer", smsEnabled: false, hasConsent: false, email: "customer@example.com" }),
    settings,
  )[0];
  assert.equal(missing?.status, "skipped");
  assert.equal(missing?.reason, "no_consent");
  assert.equal(missing?.email, "customer@example.com");

  const stopped = planLifecycle(
    notice({ kind: "cancelled", optedOut: true, email: "customer@example.com", emailEnabled: true }),
    settings,
  )[0];
  assert.equal(stopped?.reason, "opted_out");
  assert.equal(stopped?.email, "customer@example.com");

  const emailOff = planLifecycle(
    notice({ kind: "offer", hasConsent: false, email: "customer@example.com", emailEnabled: false }),
    settings,
  )[0];
  assert.equal(emailOff?.email, undefined);
});

test("the email fallback is sent once and does not send a text", async () => {
  const emails: string[] = [];
  const claimed = new Set<string>();
  const io = fakeIo(
    [notice({ kind: "offer", hasConsent: false, smsEnabled: false, email: "customer@example.com" })],
    claimed,
    [],
    async () => ({ ok: true, sid: "SM1", error: null }),
  );
  io.sendEmail = async (plan) => {
    emails.push(plan.email ?? "");
    return true;
  };
  await runTransactionalPass(io, new Date("2026-11-29T08:30:00.000Z"));
  await runTransactionalPass(io, new Date("2026-11-29T08:31:00.000Z"));
  assert.deepEqual(emails, ["customer@example.com"]);
});

test("marketplace cleanup does not send a cancellation text", () => {
  const plans = planLifecycle(
    notice({
      kind: "cancelled",
      role: "driver",
      profileId: "customer-driver",
      customerId: "customer-driver",
      assignedDriverId: null,
      marketplaceRemoval: true,
    }),
    settings,
  );
  assert.equal(plans.length, 0);
});

test("a real cancellation texts the customer, the assigned driver, and admin only", () => {
  const customer = planLifecycle(
    notice({
      kind: "cancelled",
      role: "driver",
      profileId: "customer-driver",
      customerId: "customer-driver",
      assignedDriverId: "assigned-driver",
      service: "delivery",
      city: "Buford",
    }),
    settings,
  );
  assert.equal(customer.some((plan) => plan.body.includes("you were assigned")), false);
  assert.equal(customer.some((plan) => plan.body.includes("Your pickup request in Buford was cancelled.")), true);
  assert.equal(customer.filter((plan) => plan.kind === "admin_cancelled").length, 1);

  const assigned = planLifecycle(
    notice({
      kind: "cancelled",
      role: "driver",
      profileId: "assigned-driver",
      customerId: "customer-driver",
      assignedDriverId: "assigned-driver",
      service: "delivery",
      city: "Buford",
    }),
    settings,
  );
  assert.equal(assigned.some((plan) => plan.body.includes("The pickup in Buford you were assigned was cancelled.")), true);
  assert.equal(assigned.some((plan) => plan.kind === "admin_cancelled"), true);

  const bystander = planLifecycle(
    notice({
      kind: "cancelled",
      role: "driver",
      profileId: "other-driver",
      customerId: "customer-driver",
      assignedDriverId: "assigned-driver",
    }),
    settings,
  );
  assert.equal(bystander.some((plan) => plan.profileId === "other-driver"), false);
  assert.deepEqual(bystander.map((plan) => plan.kind), ["admin_cancelled"]);
});
