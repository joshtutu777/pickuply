import assert from "node:assert/strict";
import test from "node:test";
import { assignedAckDue, pickupReminderDue } from "./sms-due";

const now = Date.parse("2026-12-18T12:00:00.000Z");
const enabledAt = "2026-12-01T00:00:00.000Z";

test("an assigned authorized booking is not due before the acknowledgement wait", () => {
  assert.equal(
    assignedAckDue({
      urgency: "asap",
      paymentStatus: "authorized",
      authorizedAt: "2026-12-18T11:55:00.000Z",
      acknowledged: false,
      driverId: "driver",
      enabledAt,
      scheduledEnabledAt: enabledAt,
      now,
      driverKeyPresent: false,
      adminKeyPresent: false,
    }),
    false,
  );
});

test("an acknowledgement text is due after 10 minutes until it is recorded", () => {
  const base = {
    urgency: "asap",
    paymentStatus: "authorized",
    authorizedAt: "2026-12-18T11:40:00.000Z",
    acknowledged: false,
    driverId: "driver",
    enabledAt,
    scheduledEnabledAt: enabledAt,
    now,
    driverKeyPresent: false,
    adminKeyPresent: false,
  };
  assert.equal(assignedAckDue(base), true);
  assert.equal(assignedAckDue({ ...base, driverKeyPresent: true, adminKeyPresent: true }), false);
  assert.equal(assignedAckDue({ ...base, acknowledged: true }), false);
  assert.equal(
    assignedAckDue({
      ...base,
      authorizedAt: "2026-12-18T11:45:00.000Z",
      driverKeyPresent: true,
    }),
    false,
  );
});

test("the admin acknowledgement text becomes due at 20 minutes", () => {
  assert.equal(
    assignedAckDue({
      urgency: "scheduled",
      paymentStatus: "paid",
      authorizedAt: "2026-12-18T11:35:00.000Z",
      acknowledged: false,
      driverId: "driver",
      enabledAt,
      scheduledEnabledAt: enabledAt,
      now,
      driverKeyPresent: true,
      adminKeyPresent: false,
    }),
    true,
  );
});

test("a pickup reminder is due only when its stage has arrived", () => {
  assert.equal(
    pickupReminderDue({
      pickupAt: "2026-12-18T13:00:00.000Z",
      enabledAt,
      now,
      sent: new Set(),
    }),
    false,
  );
  assert.equal(
    pickupReminderDue({
      pickupAt: "2026-12-18T12:20:00.000Z",
      enabledAt,
      now,
      sent: new Set(),
    }),
    true,
  );
  assert.equal(
    pickupReminderDue({
      pickupAt: "2026-12-18T12:20:00.000Z",
      enabledAt,
      now,
      sent: new Set(["upcoming"]),
    }),
    false,
  );
});
