import assert from "node:assert/strict";
import test from "node:test";
import { nextReminderAction, paymentReminderBody } from "./reminder-copy";

const now = new Date("2026-12-13T18:00:00.000Z");
const deadline = new Date("2026-12-13T20:00:00.000Z");
const morning = new Date("2026-12-14T13:00:00.000Z");

test("the immediate selection text is not sent again", () => {
  const decision = nextReminderAction({
    reminderType: "selected",
    optedOut: false,
    hasConsent: true,
    isTest: false,
    platformSms: true,
    hasPhone: true,
    deadline,
    now,
    quietAllowed: true,
    quietSendAt: now,
  });
  assert.equal(decision.action, "skip");
  assert.equal(decision.reason, "combined_with_driver_selected");
});

test("a reminder during quiet hours waits only when morning is still before the deadline", () => {
  const soon = nextReminderAction({
    reminderType: "before_30",
    optedOut: false,
    hasConsent: true,
    isTest: false,
    platformSms: true,
    hasPhone: true,
    deadline,
    now,
    quietAllowed: false,
    quietSendAt: new Date("2026-12-13T19:00:00.000Z"),
  });
  assert.equal(soon.action, "defer");
  const tooLate = nextReminderAction({
    reminderType: "before_30",
    optedOut: false,
    hasConsent: true,
    isTest: false,
    platformSms: true,
    hasPhone: true,
    deadline,
    now,
    quietAllowed: false,
    quietSendAt: morning,
  });
  assert.equal(tooLate.action, "skip");
});

test("an expiration text waits for morning instead of going out overnight", () => {
  const decision = nextReminderAction({
    reminderType: "expired",
    optedOut: false,
    hasConsent: true,
    isTest: false,
    platformSms: true,
    hasPhone: true,
    deadline,
    now,
    quietAllowed: false,
    quietSendAt: morning,
  });
  assert.equal(decision.action, "defer");
});

test("a payment reminder names the total, the deadline, and the request", () => {
  const body = paymentReminderBody({
    reminderType: "before_10",
    totalCents: 6825,
    deadline: "2026-12-12T02:17:59.000Z",
    city: "Fairburn, 30213",
    href: "https://pickuplyapp.com/jobs/job-1",
  });
  assert.match(body ?? "", /\$68\.25/);
  assert.match(body ?? "", /Fairburn/);
  assert.match(body ?? "", /\/jobs\/job-1/);
  assert.match(body ?? "", /Reply to this text/);
});

test("someone who stopped texts is not reminded", () => {
  const decision = nextReminderAction({
    reminderType: "after_30",
    optedOut: true,
    hasConsent: true,
    isTest: false,
    platformSms: true,
    hasPhone: true,
    deadline,
    now,
    quietAllowed: true,
    quietSendAt: now,
  });
  assert.equal(decision.reason, "no_consent");
});
