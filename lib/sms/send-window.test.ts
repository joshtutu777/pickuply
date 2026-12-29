import assert from "node:assert/strict";
import test from "node:test";
import { planDelivery } from "../communications/execute";
import { quietWindow } from "../communications/sms";
import { easternLabel, runSmsDispatch, scheduledInstant, type DispatchIo } from "./center";
import { audienceZoneKey, closedWindowError, entryZone, scheduleHint, sendWindow, zoneList, zoneNotice, zonedLabel } from "./send-window";

const et = ["America/New_York"];
const ct = ["America/Chicago"];
const both = ["America/New_York", "America/Chicago"];
const apart = ["Etc/GMT", "Etc/GMT+8", "Etc/GMT-8"];
const at = (iso: string) => new Date(iso);

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries({ purpose: "promotional", ...fields })) data.set(key, value);
  return data;
}
const later = (time: string, extra: Record<string, string> = {}) => form({ delivery: "later", date: "2027-01-12", time, ...extra });
const now = at("2027-01-11T17:00:00Z");

test("zones are listed once with Eastern first", () => {
  assert.deepEqual(zoneList(["America/Chicago", "America/New_York", "America/Chicago"]), both);
  assert.deepEqual(zoneList(undefined), et);
  assert.deepEqual(zoneList(["Not/AZone"]), et);
  assert.equal(entryZone(ct), "America/Chicago");
  assert.equal(entryZone(["America/Los_Angeles", "America/Chicago"]), "America/Chicago");
});

test("Eastern-only results match the original window all year", () => {
  for (let hour = 0; hour < 24 * 366; hour += 7) {
    const moment = new Date(Date.UTC(2027, 0, 1, hour, 17));
    assert.deepEqual(sendWindow(moment, et), quietWindow(moment));
  }
  assert.equal(zonedLabel(now, et), easternLabel(now));
  assert.equal(scheduleHint(et, true), "Choose a date and an Eastern time between 8:00 AM and 9:00 PM.");
  assert.equal(scheduleHint(et, false), "Choose a date and an Eastern time.");
  assert.equal(zoneNotice(et), null);
  assert.deepEqual(scheduledInstant(form({ delivery: "later" }), now, et), { error: "Choose an Eastern date and time." });
});

test("several zones open only while all are open", () => {
  assert.equal(sendWindow(at("2027-01-12T13:30:00Z"), both).sendAt?.toISOString(), "2027-01-12T14:00:00.000Z");
  assert.equal(sendWindow(at("2027-01-13T02:30:00Z"), both).sendAt?.toISOString(), "2027-01-13T14:00:00.000Z");
  assert.equal(sendWindow(at("2027-01-12T18:00:00Z"), both).allowed, true);
  assert.equal(sendWindow(at("2027-03-14T03:00:00Z"), both).sendAt?.toISOString(), "2027-03-14T13:00:00.000Z");
  assert.equal(sendWindow(at("2027-11-07T03:00:00Z"), ct).sendAt?.toISOString(), "2027-11-07T14:00:00.000Z");
  assert.deepEqual(sendWindow(now, apart), { allowed: false, sendAt: null });
});

test("scheduling reads the audience's clock and window", () => {
  assert.deepEqual(scheduledInstant(later("20:30"), now, ct), { at: at("2027-01-13T02:30:00Z"), deferred: false });
  assert.deepEqual(scheduledInstant(later("07:30"), now, ct), { error: "Choose a time between 8:00 AM and 9:00 PM Central." });
  assert.deepEqual(scheduledInstant(later("08:30"), now, both), {
    error: "Choose a time between 8:00 AM and 9:00 PM in every recipient's time zone (Eastern and Central).",
  });
  assert.deepEqual(scheduledInstant(later("09:00"), now, both), { at: at("2027-01-12T14:00:00Z"), deferred: false });
  assert.deepEqual(scheduledInstant(later("03:00", { purpose: "operational" }), now, ct), { at: at("2027-01-12T09:00:00Z"), deferred: false });
  assert.deepEqual(scheduledInstant(form({ delivery: "later" }), now, ct), { error: "Choose a Central date and time." });
  assert.deepEqual(scheduledInstant(later("02:30", { date: "2027-03-14" }), now, ct), { error: "That Central Time does not exist." });
  assert.ok("error" in scheduledInstant(later("12:00"), now, apart));
});

test("send now waits for the audience's morning", () => {
  const early = at("2027-01-12T13:30:00Z");
  const refused = scheduledInstant(form({ delivery: "now" }), early, ct);
  assert.ok("error" in refused && refused.error.includes("8:00 AM CST"));
  assert.deepEqual(scheduledInstant(form({ delivery: "now", acceptQuiet: "yes" }), early, ct), { at: at("2027-01-12T14:00:00Z"), deferred: true });
  assert.deepEqual(scheduledInstant(form({ delivery: "now" }), at("2027-01-13T02:30:00Z"), ct), { at: at("2027-01-13T02:30:00Z"), deferred: false });
});

test("a time confirmed on another clock is asked again", () => {
  assert.deepEqual(scheduledInstant(later("12:00", { timeZone: "America/New_York" }), now, ct), {
    error: "This audience uses Central time. Check the time and try again.",
  });
  const stale = form({ delivery: "now", acceptQuiet: "yes", quietAt: "2027-01-12T13:00:00.000Z" });
  assert.ok("error" in scheduledInstant(stale, at("2027-01-12T12:00:00Z"), ct));
});

test("labels name the audience's zones", () => {
  assert.equal(scheduleHint(ct, true), "Choose a date and a Central time between 8:00 AM and 9:00 PM.");
  assert.match(scheduleHint(both, true), /Eastern and Central/);
  assert.match(zoneNotice(ct) ?? "", /Central time/);
  assert.match(zoneNotice(both) ?? "", /Enter the time in Eastern/);
  assert.match(zonedLabel(at("2027-01-12T14:00:00Z"), both), /9:00 AM EST \(8:00 AM CST\)/);
  assert.equal(closedWindowError(et), "Choose a time between 8:00 AM and 9:00 PM Eastern.");
  assert.equal(audienceZoneKey("promotional", { kind: "selected", ids: ["B", "a"] }), audienceZoneKey("promotional", { kind: "selected", ids: ["a", "b"] }));
});

async function dispatch(timeZones: string[], moment: string) {
  let claimed = false;
  const result = { sent: 0, deferred: "" };
  const io: DispatchIo = {
    async claim() {
      if (claimed) return null;
      claimed = true;
      return { id: "c", purpose: "promotional", audience: { kind: "customers" }, body: "Pickuply: Hi. Reply STOP to opt out.", laneTest: false, timeZones };
    },
    async defer(_id, sendAt) {
      result.deferred = sendAt.toISOString();
    },
    async recipients() {
      return [{ phone: "+12145550100", profileId: "p", optedOut: false, isTest: false, laneTest: false, promotional: true, smsEnabled: true, suspended: false, role: "customer", driverEligible: false, online: false }];
    },
    async reserve() {
      return "m";
    },
    async mark() {},
    async finish() {},
    async send() {
      result.sent += 1;
      return { ok: true, sid: "SM1" };
    },
  };
  await runSmsDispatch(io, at(moment));
  return result;
}

test("dispatch checks the audience's zones again", async () => {
  assert.deepEqual(await dispatch(ct, "2027-01-12T13:30:00Z"), { sent: 0, deferred: "2027-01-12T14:00:00.000Z" });
  assert.deepEqual(await dispatch(ct, "2027-01-13T02:30:00Z"), { sent: 1, deferred: "" });
  assert.deepEqual(await dispatch(both, "2027-01-13T02:30:00Z"), { sent: 0, deferred: "2027-01-13T14:00:00.000Z" });
  assert.deepEqual(await dispatch(apart, "2027-01-12T17:00:00Z"), { sent: 0, deferred: "2027-01-13T17:00:00.000Z" });
});

test("a planned delivery for several zones waits for all of them", () => {
  const plan = planDelivery({
    channels: { inApp: true, push: false, sms: true },
    title: "News",
    body: "New jobs this week",
    href: "/driver",
    id: "a1",
    permissionGranted: false,
    subscriptions: [],
    promotional: true,
    promotionalConsent: true,
    smsOptedOut: false,
    smsEnabled: true,
    now: at("2027-01-12T13:30:00Z"),
    timeZones: both,
  });
  assert.equal(plan.sms, "deferred");
  assert.equal(plan.smsAt, "2027-01-12T14:00:00.000Z");
});
