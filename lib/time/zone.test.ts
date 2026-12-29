import assert from "node:assert/strict";
import test from "node:test";
import { planDelivery } from "../communications/execute";
import { quietWindow, resolveNyWall } from "../communications/sms";
import { addDays, bookingToday, isWithinBookingWindow, localDateISO } from "../dates";
import { confirmationDeadline } from "../jobs/delivery-confirmation";
import { nextOfferReminder, planDeliveryReminders, planOfferReminders, planUnreadReminder } from "../notifications/reminders";
import { planLifecycle, type BookingNotice, type TransactionalSettings } from "../notifications/transactional";
import { checkoutExpiresAt } from "../payments/checkout-expiry";
import { paymentDeadlineLabel, paymentReminderBody, reminderQuiet } from "../payments/reminder-copy";
import { emptyDraft } from "../types";
import { validateStep } from "../validation/request";
import { formatLocalWhen, formatSignupDate, formatUsDay, formatUsWhen } from "./when";
import { embeddedTimeZone, pickupInstant, resolveWallTime, zonedDateISO } from "./zone";

const hour = 3_600_000;
const settings: TransactionalSettings = {
  enabledAt: "2026-01-01T00:00:00.000Z",
  audience: "eligible",
  adminPhone: "15555550199",
  platformSms: true,
  platformBps: 1500,
  site: "https://pickuplyapp.com",
  pilotOnly: false,
  pilotProfileIds: [],
};

function notice(timeZone: string, createdAt: string, overrides: Partial<BookingNotice> = {}): BookingNotice {
  return {
    id: "customer", profileId: "customer-1", jobId: "job-1", kind: "offer", role: "customer", customerId: "customer-1",
    isTest: false, jobIsTest: false, online: false, smsEnabled: true, optedOut: false, hasConsent: true,
    phone: "15555550100", service: "delivery", city: "Dallas", urgency: "scheduled", priceCents: 5000,
    earningsCents: null, createdAt, checkedAt: null, timeZone, ...overrides,
  };
}

const zones = [
  { zone: "America/New_York", standard: 5, daylight: 4 },
  { zone: "America/Chicago", standard: 6, daylight: 5 },
];
const transitions = [
  { day: "2026-03-08", spring: true },
  { day: "2026-11-01", spring: false },
  { day: "2027-03-14", spring: true },
  { day: "2027-11-07", spring: false },
];

/** Expected UTC instant computed by hand from a fixed offset. */
function utc(day: string, localHour: number, minute: number, offset: number): Date {
  return new Date(Date.parse(`${day}T00:00:00Z`) + (localHour + offset) * hour + minute * 60_000);
}
const shift = (at: Date, ms: number) => new Date(at.getTime() + ms);
const plain = (value: string) => value.replace(/\s/g, " ");

for (const { zone, standard, daylight } of zones) {
  for (const { day, spring } of transitions) {
    const before = spring ? standard : daylight;
    const after = spring ? daylight : standard;
    const eve = addDays(day, -1);
    const [y, m, d] = day.split("-").map(Number);
    const label = `${zone} ${day}`;

    test(`${label}: local times convert to UTC`, () => {
      assert.equal(pickupInstant(day, "00:00", zone)?.toISOString(), utc(day, 0, 0, before).toISOString());
      assert.equal(pickupInstant(day, "10:15", zone)?.toISOString(), utc(day, 10, 15, after).toISOString());
      assert.equal(pickupInstant(eve, "10:15", zone)?.toISOString(), utc(eve, 10, 15, before).toISOString());
      const length = pickupInstant(addDays(day, 1), "00:00", zone)!.getTime() - pickupInstant(day, "00:00", zone)!.getTime();
      assert.equal(length, (spring ? 23 : 25) * hour);
    });

    test(`${label}: ${spring ? "a skipped time is refused" : "a repeated time is flagged and uses the later one"}`, () => {
      if (spring) {
        assert.deepEqual(resolveWallTime(y, m, d, 2, 30, zone), { error: "missing" });
        assert.equal(pickupInstant(day, "02:30", zone), null);
        assert.equal(pickupInstant(day, "03:00", zone)?.toISOString(), utc(day, 3, 0, after).toISOString());
      } else {
        assert.deepEqual(resolveWallTime(y, m, d, 1, 30, zone), { error: "ambiguous", later: utc(day, 1, 30, after) });
        assert.equal(pickupInstant(day, "01:30", zone)?.toISOString(), utc(day, 1, 30, after).toISOString());
        assert.match(formatUsWhen(utc(day, 1, 30, before).toISOString(), zone), /1:30 AM/);
        assert.match(formatUsWhen(utc(day, 1, 30, after).toISOString(), zone), /1:30 AM/);
      }
    });

    test(`${label}: quiet hours end at 8 AM local`, () => {
      const opens = utc(day, 8, 0, after);
      for (const night of [utc(eve, 21, 0, before), utc(day, 0, 30, before), shift(opens, -60_000)]) {
        for (const window of [quietWindow(night, zone), reminderQuiet(night, zone)]) {
          assert.equal(window.allowed, false);
          assert.equal(window.sendAt.toISOString(), opens.toISOString());
        }
      }
      assert.equal(quietWindow(opens, zone).allowed, true);
      assert.equal(quietWindow(utc(day, 20, 59, after), zone).allowed, true);
      assert.equal(quietWindow(utc(day, 21, 0, after), zone).sendAt.toISOString(), utc(addDays(day, 1), 8, 0, after).toISOString());
    });

    test(`${label}: reminder texts follow the market's quiet hours`, () => {
      const opens = utc(day, 8, 0, after);
      const early = shift(opens, -30 * 60_000);
      const started = shift(opens, -2 * hour).toISOString();
      const customer = notice(zone, started);
      const enabledAt = settings.enabledAt;
      const offers = {
        jobId: "job-1", status: "open", paused: false, windowPassed: false, activeOfferCount: 1, lowestCents: 5000,
        firstOfferAt: started, enabledAt, sentStages: [], customer,
      };
      const delivery = {
        jobId: "job-1", status: "delivered", deliveredAt: started, confirmedAt: null, paymentStatus: "authorized",
        disputed: false, enabledAt, sentStages: [], customer, settings,
      };
      const unread = {
        threadId: "t", jobId: "job-1", episodeId: "e", archived: false, currentParticipant: true, enabledAt,
        unreadAt: started, sent: false, recipient: customer, settings,
      };
      assert.equal(planOfferReminders(offers, settings, early).length, 0);
      assert.ok(planOfferReminders(offers, settings, opens).length > 0);
      assert.equal(planDeliveryReminders(delivery, early).length, 0);
      assert.ok(planDeliveryReminders(delivery, opens).length > 0);
      assert.equal(planUnreadReminder(unread, early), null);
      assert.ok(planUnreadReminder(unread, opens));
      assert.equal(nextOfferReminder(started, [], early, zone)?.at, opens.toISOString());
      const plan = planDelivery({
        channels: { inApp: true, push: false, sms: true }, title: "Hello", body: "News", href: "/account", id: "1",
        permissionGranted: false, subscriptions: [], promotional: false, promotionalConsent: false,
        smsOptedOut: false, smsEnabled: true, now: early, timeZone: zone,
      });
      assert.equal(plan.smsAt, opens.toISOString());
    });

    test(`${label}: booking dates use the market's calendar day`, () => {
      const midnight = utc(day, 0, 0, before);
      const nextMidnight = utc(addDays(day, 1), 0, 0, after);
      assert.equal(bookingToday(zone, shift(midnight, -60_000)), eve);
      assert.equal(bookingToday(zone, midnight), day);
      assert.equal(bookingToday(zone, shift(nextMidnight, -60_000)), day);
      assert.equal(bookingToday(zone, nextMidnight), addDays(day, 1));
      const today = bookingToday(zone, shift(nextMidnight, -60_000));
      assert.equal(isWithinBookingWindow(eve, today), false);
      assert.equal(isWithinBookingWindow(day, today), true);
      assert.equal(isWithinBookingWindow(addDays(day, 6), today), true);
      assert.equal(isWithinBookingWindow(addDays(day, 7), today), false);
      const draft = { ...emptyDraft("delivery"), timeWindow: "morning" as const };
      assert.equal(validateStep("where", { ...draft, preferredDate: day }, { today }).preferredDate, undefined);
      assert.ok(validateStep("where", { ...draft, preferredDate: eve }, { today }).preferredDate);
    });

    test(`${label}: customer timestamps and payment deadlines show local time`, () => {
      const late = utc(eve, 23, 30, before).toISOString();
      assert.match(formatUsWhen(late, zone), /^Sat, .* · 11:30 PM$/);
      assert.match(formatUsWhen(utc(day, 14, 5, after).toISOString(), zone), /^Sun, .* · 2:05 PM$/);
      assert.equal(formatSignupDate(late, zone).includes(String(Number(eve.slice(8)))), true);
      assert.match(formatUsDay(day, zone), new RegExp(`^Sun, \\w+ ${d}$`));
      if (zone !== "America/New_York") assert.equal(formatLocalWhen(late, zone), formatUsWhen(late, zone));

      const due = utc(day, 9, 45, after).toISOString();
      assert.equal(plain(paymentDeadlineLabel(due, zone)), "Sun 9:45 AM");
      const body = paymentReminderBody({ reminderType: "after_30", totalCents: 5000, deadline: due, city: "Dallas", href: "/jobs/1", timeZone: zone });
      assert.match(plain(body ?? ""), /9:45 AM/);
      const text = planLifecycle(notice(zone, due, { kind: "driver_confirmed", dueAt: due }), settings);
      assert.match(plain(text.map((plan) => plan.body).join(" ")), /Pay by Sun 9:45 AM/);
    });

    test(`${label}: fixed-length deadlines keep their length`, () => {
      const start = utc(day, 0, 30, before);
      assert.equal(Date.parse(confirmationDeadline(start.toISOString(), 24)) - start.getTime(), 24 * hour);
      assert.equal(nextOfferReminder(start.toISOString(), [], start, zone)?.at, shift(start, 30 * 60_000).toISOString());
      const due = start.getTime() + 2 * hour;
      assert.equal(checkoutExpiresAt(due, start.getTime()), due / 1000);
    });
  }
}

test("the general converter agrees with the original New York converter all year", () => {
  for (let day = 0; day < 730; day += 1) {
    const at = new Date(Date.UTC(2026, 0, 1 + day));
    for (const h of [0, 1, 2, 3, 8, 21]) {
      const args = [at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate(), h, 0] as const;
      const old = resolveNyWall(...args);
      const next = resolveWallTime(...args, "America/New_York");
      if ("utc" in old) assert.deepEqual(next, old);
      else assert.equal("error" in next ? next.error : null, old.error);
    }
  }
});

test("Georgia and unresolved jobs keep their earlier behavior", () => {
  const at = new Date("2027-03-14T04:30:00Z");
  assert.equal(embeddedTimeZone(null), "America/New_York");
  assert.equal(embeddedTimeZone({ timezone: "America/Chicago" }), "America/Chicago");
  assert.equal(embeddedTimeZone([{ timezone: "America/Chicago" }]), "America/Chicago");
  assert.equal(bookingToday(null, at), localDateISO(at));
  assert.equal(formatLocalWhen(at.toISOString(), "America/New_York"), at.toLocaleString());
  assert.deepEqual(quietWindow(at), quietWindow(at, "America/New_York"));
  assert.equal(zonedDateISO(new Date("2027-03-14T04:30:00Z"), "America/Chicago"), "2027-03-13");
});
