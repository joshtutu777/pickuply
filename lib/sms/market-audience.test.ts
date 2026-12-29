import assert from "node:assert/strict";
import test from "node:test";
import { runSmsDispatch, type DispatchIo } from "./center";
import {
  applyMarketChoice,
  audienceChoiceKey,
  audienceReviewKey,
  composeAudienceFromForm,
  describeMarketAudience,
  isMarketAudience,
  marketAudience,
  marketSendBlock,
  marketTimeZones,
  previewAppliedFilters,
  savedAudienceRule,
  smsMarket,
  storedMarketAudience,
  type MarketAudience,
  type SmsMarket,
} from "./market-audience";

const ga = "11111111-1111-4111-8111-111111111111";
const dfw = "22222222-2222-4222-8222-222222222222";
const markets: SmsMarket[] = [
  { id: ga, name: "Georgia", timezone: "America/New_York", legacy_operating: true, closed: false },
  { id: dfw, name: "Dallas-Fort Worth", timezone: "America/Chicago", legacy_operating: false, closed: false },
];
const audience: MarketAudience = { kind: "drivers", market_ids: [ga, dfw], driver_status: "approved" };

function form(values: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) {
    for (const item of Array.isArray(value) ? value : [value]) data.append(name, item);
  }
  return data;
}

test("a driver campaign needs at least one market and a status", () => {
  assert.deepEqual(composeAudienceFromForm(form({ audience: "drivers" })), { error: "Choose at least one market." });
  assert.deepEqual(composeAudienceFromForm(form({ audience: "online_drivers" })), { error: "Choose at least one market." });
  assert.deepEqual(composeAudienceFromForm(form({ audience: "drivers", marketIds: ga })), { error: "Choose approved drivers or pending applicants." });
  assert.deepEqual(marketAudience("drivers", [ga], "removed"), { error: "Choose approved drivers or pending applicants." });
  assert.deepEqual(marketAudience("online_drivers", [ga], "pending"), { error: "Only approved drivers can be chosen for an online driver text." });
});

test("malformed market ids refuse the whole audience", () => {
  assert.deepEqual(composeAudienceFromForm(form({ audience: "drivers", marketIds: [ga, "georgia"], driverStatus: "approved" })), {
    error: "A chosen market was not found.",
  });
});

test("chosen markets are kept once in a fixed order", () => {
  assert.deepEqual(composeAudienceFromForm(form({ audience: "drivers", marketIds: [dfw, ga, dfw], driverStatus: "approved" })), { audience });
  assert.deepEqual(marketAudience("drivers", [ga], "pending"), { audience: { kind: "drivers", market_ids: [ga], driver_status: "pending" } });
});

test("customer and other audiences are unchanged", () => {
  assert.deepEqual(composeAudienceFromForm(form({ audience: "customers", marketIds: ga, driverStatus: "approved" })), { audience: { kind: "customers" } });
  assert.deepEqual(composeAudienceFromForm(form({ audience: "people", ids: ga })), { audience: { kind: "person", ids: [ga] } });
  assert.deepEqual(composeAudienceFromForm(form({})), { error: "Choose who receives this text." });
  assert.equal(isMarketAudience({ kind: "customers" }), false);
  assert.equal(savedAudienceRule({ kind: "customers" }, markets, true), "All eligible customers");
});

test("saved choices replace the visible inputs", () => {
  const data = form({ audience: "drivers", marketIds: dfw, confirm: "yes" });
  applyMarketChoice(data, { marketIds: [ga], status: "both", intent: "preview", reviewKey: "", confirmed: false });
  assert.deepEqual(data.getAll("marketIds"), [ga]);
  assert.equal(data.get("driverStatus"), "both");
  assert.equal(data.get("intent"), "preview");
  assert.equal(data.get("confirm"), null);
});

test("audiences are described in plain words", () => {
  assert.equal(describeMarketAudience(audience, markets), "Approved drivers in Georgia and Dallas-Fort Worth");
  assert.equal(describeMarketAudience({ ...audience, market_ids: [dfw], driver_status: "pending" }, markets), "Pending applicants in Dallas-Fort Worth");
  assert.equal(describeMarketAudience({ ...audience, market_ids: [ga], driver_status: "both" }, markets), "Approved drivers and pending applicants in Georgia");
  assert.equal(describeMarketAudience({ ...audience, kind: "online_drivers", market_ids: [ga] }, markets), "Approved drivers who are Online in Georgia");
  assert.equal(describeMarketAudience(audience, []), "Approved drivers in 2 other markets");
});

test("an older waiting driver campaign is shown as Georgia only", () => {
  assert.equal(savedAudienceRule({ kind: "drivers" }, markets, true), "All eligible drivers in Georgia");
  assert.equal(savedAudienceRule({ kind: "drivers" }, markets, false), "All eligible drivers");
  assert.equal(savedAudienceRule(audience, markets, false), "Approved drivers in Georgia and Dallas-Fort Worth");
  assert.equal(savedAudienceRule(null, markets, true), "Chosen audience");
});

test("stored filters are read back only when complete", () => {
  assert.deepEqual(storedMarketAudience({ ...audience, market_ids: [dfw, ga] }), audience);
  assert.equal(storedMarketAudience({ kind: "drivers" }), null);
  assert.equal(storedMarketAudience({ ...audience, market_ids: [] }), null);
  assert.equal(storedMarketAudience({ ...audience, kind: "customers" }), null);
  assert.equal(isMarketAudience(audience), true);
});

test("a preview that ignored the filters is not trusted", () => {
  assert.equal(previewAppliedFilters(audience, { market_ids: [dfw, ga], driver_status: "approved" }), true);
  assert.equal(previewAppliedFilters(audience, {}), false);
  assert.equal(previewAppliedFilters(audience, null), false);
  assert.equal(previewAppliedFilters(audience, { market_ids: [ga], driver_status: "approved" }), false);
  assert.equal(previewAppliedFilters(audience, { market_ids: [ga, dfw], driver_status: "both" }), false);
});

test("sending needs a reviewed audience and confirmation", () => {
  const key = audienceReviewKey("operational", audience, 5);
  assert.equal(key, audienceReviewKey("operational", { ...audience, market_ids: [dfw, ga] }, 5));
  assert.notEqual(audienceChoiceKey("promotional", audience), audienceChoiceKey("operational", audience));
  assert.equal(marketSendBlock(form({ confirm: "yes" }), key), "Review the audience before sending.");
  assert.equal(marketSendBlock(form({ reviewKey: audienceReviewKey("operational", audience, 4), confirm: "yes" }), key), "The audience changed. Review it and confirm again.");
  assert.equal(marketSendBlock(form({ reviewKey: key }), key), "Check the box to confirm this text.");
  assert.equal(marketSendBlock(form({ reviewKey: key, confirm: "yes" }), key), null);
});

test("closed markets and other time zones are marked", () => {
  const row = { id: dfw, name: "Dallas-Fort Worth", timezone: "America/Chicago", legacy_operating: false, recruitment_open: false, requests_open: false, paid_bookings_open: false };
  assert.equal(smsMarket(row).closed, true);
  assert.equal(smsMarket({ ...row, recruitment_open: true }).closed, false);
  assert.deepEqual(marketTimeZones([dfw], markets), ["America/Chicago"]);
  assert.deepEqual(marketTimeZones([ga], markets), ["America/New_York"]);
});

test("a filtered campaign sends once per phone and still skips opted-out people", async () => {
  const sent: string[] = [];
  let claimed = false;
  const person = { optedOut: false, isTest: false, laneTest: false, promotional: false, smsEnabled: true, suspended: false, role: "driver", driverEligible: true, online: false };
  const io: DispatchIo = {
    async claim() {
      if (claimed) return null;
      claimed = true;
      return { id: "c1", purpose: "operational", audience, body: "Pickuply: Hello.", laneTest: false };
    },
    async defer() {},
    async recipients() {
      return [
        { ...person, phone: "+14045550100", profileId: "p1" },
        { ...person, phone: "(404) 555-0100", profileId: "p1" },
        { ...person, optedOut: true, phone: "+14045550101", profileId: "p2" },
        { ...person, suspended: true, phone: "+14045550102", profileId: "p3" },
      ];
    },
    async reserve(_campaign, phone) {
      return phone;
    },
    async mark() {},
    async finish() {},
    async send(phone) {
      sent.push(phone);
      return { ok: true, sid: "SM1" };
    },
  };
  await runSmsDispatch(io, new Date("2026-12-29T15:00:00.000Z"));
  assert.deepEqual(sent, ["+14045550100"]);
});
