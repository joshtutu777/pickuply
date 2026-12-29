import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { adminNavCurrent } from "../admin/ops";
import { georgiaSectionNote } from "../driver/georgia-feed";
import { manualAddressError } from "../maps/address";
import { newBookingChargeDecision, newLiveChargeDecision } from "../payments/paid-bookings";
import {
  clearanceExpiry, clearanceLabel, coordinate, credentialLabel, marketActionError, requirementKey,
  type Clearance, type Credential,
} from "./admin";
import {
  acceptedState, areaZip, georgiaBox, hasOtherMarket, interleave, marketRequestError, membershipLabel,
  placeBoxes, placePurpose, requestMarketProblem, searchableMarkets, type Market,
} from "./rules";

const georgia: Market = {
  id: "ga", slug: "georgia", name: "Georgia", state_code: "GA", timezone: "America/New_York", timezone_label: "ET",
  recruitment_open: true, requests_open: true, paid_bookings_open: true, legacy_operating: true,
  places_south: 30.3556, places_west: -85.6052, places_north: 35.0008, places_east: -80.8408,
};
const dallas: Market = {
  id: "dfw", slug: "dallas-fort-worth", name: "Dallas-Fort Worth", state_code: "TX", timezone: "America/Chicago",
  timezone_label: "CT", recruitment_open: false, requests_open: false, paid_bookings_open: false,
  legacy_operating: false, places_south: 32.5, places_west: -97.12, places_north: 33.12, places_east: -96.47,
};
const seeded = [georgia, dallas];

test("with the seeded flags, address search stays exactly Georgia", () => {
  for (const purpose of ["requests", "recruitment"] as const) {
    const markets = searchableMarkets(seeded, purpose);
    assert.deepEqual(markets, [georgia]);
    assert.equal(hasOtherMarket(markets), false);
    assert.deepEqual(placeBoxes(markets), [georgiaBox]);
    assert.equal(acceptedState("TX", markets), null);
    assert.equal(acceptedState("", markets), "GA");
  }
  assert.deepEqual(placeBoxes([]), [georgiaBox]);
  assert.equal(placePurpose("anything"), "requests");
  const place = { line1: "1 Main St", city: "Atlanta", zip: "" };
  assert.equal(manualAddressError(place), "Enter a 5-digit Georgia ZIP code.");
  assert.equal(manualAddressError(place, true), "Enter a 5-digit ZIP code.");
});

test("opening recruitment does not open customer requests", () => {
  const markets = [georgia, { ...dallas, recruitment_open: true }];
  assert.equal(searchableMarkets(markets, "recruitment").length, 2);
  assert.deepEqual(searchableMarkets(markets, "requests"), [georgia]);
  assert.equal(acceptedState("TX", searchableMarkets(markets, "recruitment")), "TX");
  assert.equal(acceptedState("FL", searchableMarkets(markets, "recruitment")), null);
  assert.equal(placeBoxes(markets).length, 2);
  assert.deepEqual(interleave([[1, 2, 3], [4]], 3), [1, 4, 2]);
});

test("the server refuses requests outside an open market", () => {
  const open = { ...dallas, requests_open: true };
  const base = { pickupZip: "30303", pickup: georgia, needsDropoff: true, dropoffZip: "30024", dropoff: georgia, onlyGeorgia: true };
  assert.equal(requestMarketProblem(base), null);
  assert.equal(requestMarketProblem({ ...base, needsDropoff: false, dropoffZip: null, dropoff: null }), null);
  assert.match(requestMarketProblem({ ...base, pickupZip: null, pickup: null }) ?? "", /pickup ZIP/);
  assert.equal(requestMarketProblem({ ...base, pickup: null }), "Pickuply currently serves Georgia ZIP codes only.");
  assert.equal(requestMarketProblem({ ...base, pickup: null, onlyGeorgia: false }), "Pickuply does not serve that ZIP code.");
  assert.match(requestMarketProblem({ ...base, pickup: dallas, dropoff: dallas }) ?? "", /not taking requests/);
  assert.match(requestMarketProblem({ ...base, pickup: { ...georgia, requests_open: false } }) ?? "", /not taking requests/);
  assert.match(requestMarketProblem({ ...base, dropoffZip: null, dropoff: null }) ?? "", /drop-off ZIP/);
  assert.match(requestMarketProblem({ ...base, dropoff: null }) ?? "", /Georgia ZIP/);
  assert.match(requestMarketProblem({ ...base, dropoff: open }) ?? "", /same service area/);
  assert.match(requestMarketProblem({ ...base, pickup: open }) ?? "", /same service area/);
  assert.equal(requestMarketProblem({ ...base, pickup: open, dropoff: open, onlyGeorgia: false }), null);
  assert.equal(areaZip("Dallas, 75201"), "75201");
  assert.equal(areaZip("Dallas"), null);
  assert.match(marketRequestError("the market does not match the pickup ZIP") ?? "", /different areas/);
  assert.equal(marketRequestError("something else"), null);
});

test("Georgia checkout matches the earlier global decision", () => {
  for (const paymentsMode of ["test", "live"] as const) {
    for (const paidBookings of [undefined, "", "false", "TRUE", "true"]) {
      const earlier = newLiveChargeDecision({ paymentsMode, paidBookings });
      const now = newBookingChargeDecision({ paymentsMode, paidBookings, marketOpen: true });
      assert.equal(now, earlier === "allow" ? "allow" : "global_block");
    }
  }
});

test("a market cannot override the global switch, and a closed or unknown market blocks", () => {
  assert.equal(newBookingChargeDecision({ paymentsMode: "live", paidBookings: "false", marketOpen: true }), "global_block");
  for (const marketOpen of [false, null, undefined, "true"]) {
    assert.equal(newBookingChargeDecision({ paymentsMode: "live", paidBookings: "true", marketOpen }), "market_block");
    assert.equal(newBookingChargeDecision({ paymentsMode: "test", paidBookings: undefined, marketOpen }), "market_block");
  }
});

test("checkout checks both gates and tips keep only the global gate", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const checkout = read("../../app/jobs/pay/actions.ts");
  assert.ok(checkout.indexOf("newLiveChargeDecision({") < checkout.indexOf("job_accepts_new_payment"));
  assert.ok(checkout.indexOf("newBookingChargeDecision({") < checkout.indexOf('rpc("prepare_checkout"'));
  const tips = read("../payments/tips.ts");
  assert.match(tips, /newLiveChargeDecision/);
  assert.doesNotMatch(tips, /job_accepts_new_payment|newBookingChargeDecision/);
});

test("clearance and credential labels reflect expiry and revocation", () => {
  const now = new Date("2027-06-01T12:00:00Z");
  const cleared: Clearance = {
    id: "1", market_id: "dfw", legal_status: "approved", insurance_status: "approved", legal_document_ref: "memo",
    insurance_document_ref: "policy", reviewed_by: "a", approved_at: "2027-01-01T00:00:00Z", expires_at: null,
    revoked_at: null, revocation_reason: null, notes: "notes", created_at: "2027-01-01T00:00:00Z",
  };
  assert.equal(clearanceLabel(undefined, now), "No clearance recorded");
  assert.equal(clearanceLabel(cleared, now), "Cleared");
  assert.equal(clearanceLabel({ ...cleared, expires_at: "2027-06-01T12:00:00Z" }, now), "Expired");
  assert.equal(clearanceLabel({ ...cleared, revoked_at: "2027-05-01T00:00:00Z" }, now), "Revoked");
  assert.equal(clearanceLabel({ ...cleared, insurance_status: "pending", approved_at: null }, now), "Review in progress");
  assert.equal(clearanceExpiry("2027-03-13", "America/Chicago"), "2027-03-14T06:00:00.000Z");
  assert.equal(clearanceExpiry("nope", "America/Chicago"), null);
  const credential = { status: "approved", expires_on: "2027-05-31" } as Credential;
  assert.equal(credentialLabel(credential, "2027-05-31"), "Approved");
  assert.equal(credentialLabel(credential, "2027-06-01"), "Expired");
  assert.equal(credentialLabel(undefined, "2027-06-01"), "Not reviewed");
});

test("admin form helpers and labels", () => {
  assert.equal(requirementKey(" City Hauling Permit "), "city_hauling_permit");
  assert.equal(coordinate(""), null);
  assert.equal(coordinate("-97.3"), -97.3);
  assert.equal(marketActionError({ code: "P0001", message: "add a reason" }), "Add a reason");
  assert.match(marketActionError({ code: "42501", message: "permission denied" }), /could not be saved/);
  assert.equal(membershipLabel("pending"), "Waiting for review");
  assert.equal(adminNavCurrent("/admin/markets", ""), "markets");
  const feed = { loaded: true, matched: 0, shown: 0, filteredTotal: 0, unfilteredTotal: 0 };
  assert.equal(georgiaSectionNote(feed), "No open requests in Georgia right now.");
  assert.equal(georgiaSectionNote({ ...feed, marketName: "Dallas-Fort Worth" }), "No open requests in Dallas-Fort Worth right now.");
});
