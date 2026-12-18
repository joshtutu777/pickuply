import assert from "node:assert/strict";
import test from "node:test";
import { adminNavBadges } from "./badges";
import { needsAction, type AdminDriver, type AdminJob } from "./ops";

const now = Date.parse("2026-12-18T12:00:00.000Z");

function job(patch: Partial<AdminJob>): AdminJob {
  return {
    id: "job",
    service: "pickup",
    status: "requested",
    createdAt: "2026-12-18T11:00:00.000Z",
    pricingMethod: "quote",
    pickupArea: "Atlanta",
    zoneId: null,
    paymentStatus: null,
    paymentDueAt: null,
    quoteExpiresAt: null,
    assignedDriverId: null,
    customerId: null,
    preferredDate: "asap",
    itemValueCents: null,
    offerCents: null,
    budgetMinCents: null,
    budgetMaxCents: null,
    priceCents: null,
    openedAt: null,
    quotedAt: null,
    offerCount: 0,
    hasRequestPhotos: false,
    overThousand: false,
    specialty: false,
    detailsOpen: false,
    ...patch,
  };
}

function driver(patch: Partial<AdminDriver>): AdminDriver {
  return {
    id: "driver",
    status: "active",
    homeCity: "Atlanta",
    zoneId: null,
    online: false,
    licenseExpires: null,
    insuranceExpires: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    name: "Driver",
    ...patch,
  };
}

test("navigation badges match the needs list", () => {
  const jobs = [
    job({ id: "new", status: "requested" }),
    job({ id: "quote", status: "quoted", quoteExpiresAt: "2026-12-18T13:00:00.000Z" }),
    job({
      id: "open",
      status: "open",
      openedAt: "2026-12-18T11:00:00.000Z",
      offerCount: 0,
    }),
    job({
      id: "pay",
      status: "assigned",
      paymentStatus: "awaiting_payment",
      paymentDueAt: "2026-12-18T12:10:00.000Z",
    }),
  ];
  const drivers = [driver({ id: "applicant", status: "pending_review" })];
  const badges = adminNavBadges(jobs, drivers, now);
  const needs = needsAction(jobs, drivers, now);
  assert.equal(badges.needsAction, needs.length);
  assert.equal(badges.requests, 2);
  assert.equal(badges.drivers, 1);
  assert.equal(badges.needsAction, 5);
});

test("a request waiting on more details is not a navigation badge", () => {
  const badges = adminNavBadges([job({ status: "in_review", detailsOpen: true })], [], now);
  assert.equal(badges.needsAction, 0);
  assert.equal(badges.requests, 0);
});
