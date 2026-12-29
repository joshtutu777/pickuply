import assert from "node:assert/strict";
import test from "node:test";
import { georgiaBox, placeBoxes, searchableMarkets, type Market, type PlaceBox } from "../markets/rules";
import { addressFromComponents, type PlaceSuggestion } from "./address";
import { hintParam } from "./autocomplete";
import { planMarketSearch, queryZip, searchMarkets, zipsToLookUp, type SearchResult } from "./market-routing";
import { resolvePlaceDetails, type ZipLookup } from "./place-details";

const georgia: Market = {
  id: "ga", slug: "georgia", name: "Georgia", state_code: "GA", timezone: "America/New_York", timezone_label: "ET",
  recruitment_open: true, requests_open: true, paid_bookings_open: true, legacy_operating: true,
  places_south: 30.3556, places_west: -85.6052, places_north: 35.0008, places_east: -80.8408,
};
const dallas: Market = {
  id: "dfw", slug: "dallas-fort-worth", name: "Dallas-Fort Worth", state_code: "TX", timezone: "America/Chicago",
  timezone_label: "CT", recruitment_open: true, requests_open: true, paid_bookings_open: false,
  legacy_operating: false, places_south: 32.5, places_west: -97.12, places_north: 33.12, places_east: -96.47,
};
const closedDallas: Market = { ...dallas, recruitment_open: false, requests_open: false };
const both = [georgia, dallas];
const owners = { "30132": "ga", "30303": "ga", "75201": "dfw" };

const table = [
  { zip: "30132", city: "Dallas", market_id: "ga" },
  { zip: "30303", city: "Atlanta", market_id: "ga" },
  { zip: "75201", city: "Dallas", market_id: "dfw" },
];
const lookup: ZipLookup = async (zip, ids) => ({
  data: table.find((row) => row.zip === zip && (ids ?? ["ga"]).includes(row.market_id)) ?? null,
  error: null,
});

function place(state: string, zip: string, city = "Dallas") {
  return {
    place: addressFromComponents(
      [
        { types: ["street_number"], longText: "100" },
        { types: ["route"], longText: "Main Street" },
        { types: ["locality"], longText: city },
        { types: ["administrative_area_level_1"], shortText: state },
        { types: ["postal_code"], longText: zip },
      ],
      { latitude: 33, longitude: -90 },
    ),
    paused: false,
  };
}

const suggestion = (label: string): PlaceSuggestion => ({ label, line1: "", city: "", zip: "", lat: null, lng: null, placeId: label });

function plan(query: string, hint?: string) {
  const result = planMarketSearch(query, both, owners, hint);
  return `${result.reason}:${result.markets.map((market) => market.id).join(",")}`;
}

test("Dallas alone and unclear searches cover both markets", () => {
  for (const query of ["Dallas", "dallas", "100 Main St Dallas", "100 Main St, Dallas", "Carrollton", "100 Main", "30303 Main St", "3578 GA-120", "123 Georgia", "123 Garland", "200 N Fifth St ga"]) {
    assert.equal(plan(query), "ambiguous:ga,dfw", query);
  }
});

test("a typed ZIP, state, or distinctive city picks one market", () => {
  assert.equal(plan("11 N Johnston St Dallas GA 30132"), "zip:ga");
  assert.equal(plan("1500 Marilla St, Dallas, TX 75201-1234, USA"), "zip:dfw");
  assert.equal(plan("1500 Marilla St 75201"), "zip:dfw");
  assert.equal(plan("2060 K Ave 75074"), "zip:dfw");
  assert.equal(plan("Dallas, GA"), "state:ga");
  assert.equal(plan("Dallas ga"), "state:ga");
  assert.equal(plan("Dallas Georgia"), "state:ga");
  assert.equal(plan("Dallas TX"), "state:dfw");
  assert.equal(plan("1500 Marilla St dallas texas"), "state:dfw");
  assert.equal(plan("206 Washington St SW Atlanta"), "city:ga");
  assert.equal(plan("Duluth"), "city:ga");
  assert.equal(plan("825 W Irving Blvd Irving"), "city:dfw");
  assert.equal(plan("200 N Fifth St, Garland"), "city:dfw");
  assert.equal(plan("Dallas GA 75201"), "ambiguous:ga,dfw");
  assert.equal(queryZip("30303 Main St"), null);
});

test("the hint ZIP narrows only to a searchable market and yields to a typed state or ZIP", () => {
  assert.equal(plan("100 Main", "75201"), "hint:dfw");
  assert.equal(plan("Dallas", "30132"), "hint:ga");
  assert.equal(plan("100 Main St, Dallas, TX", "30132"), "state:dfw");
  assert.equal(plan("100 Main St 30132", "75201"), "zip:ga");
  assert.equal(plan("100 Main", "78701"), "ambiguous:ga,dfw");
  assert.equal(plan("100 Main", "dfw"), "ambiguous:ga,dfw");
  assert.equal(planMarketSearch("100 Main", both, { "99999": "closed" }, "99999").reason, "ambiguous");
  assert.deepEqual(zipsToLookUp("1 Main St 30132", "30132"), ["30132"]);
  assert.deepEqual(zipsToLookUp("1 Main St", "abc"), []);
  assert.equal(hintParam(" 75201 "), "&near=75201");
  assert.equal(hintParam(undefined), "");
  assert.equal(hintParam("7520&x=1"), "");
});

test("a market without a city list turns off city guesses", () => {
  const other = { ...dallas, id: "x", slug: "houston" };
  assert.equal(planMarketSearch("Irving", [...both, other]).reason, "ambiguous");
});

test("Georgia alone stays one unchanged box", () => {
  const markets = searchableMarkets([georgia, closedDallas], "requests");
  const result = planMarketSearch("1500 Marilla St Dallas TX 75201", markets, owners, "75201");
  assert.deepEqual(placeBoxes(result.markets), [georgiaBox]);
});

async function run(query: string, answer: (id: string) => SearchResult, hint?: string) {
  const calls: string[] = [];
  const result = await searchMarkets(planMarketSearch(query, both, owners, hint), both, async (box: PlaceBox) => {
    const id = box.low.latitude === georgiaBox.low.latitude ? "ga" : "dfw";
    assert.deepEqual(box, placeBoxes([id === "ga" ? georgia : dallas])[0]);
    calls.push(id);
    return answer(id);
  });
  return { calls, labels: result.suggestions.map((item) => item.label), paused: result.paused };
}

test("searches call only the boxes they need", async () => {
  const some = (id: string) => ({ suggestions: [suggestion(id)], paused: false });
  const onlyGeorgia = (id: string) => ({ suggestions: id === "ga" ? [suggestion(id)] : [], paused: false });
  assert.deepEqual((await run("Dallas", some)).labels, ["ga", "dfw"]);
  assert.deepEqual((await run("100 Main St Irving", some)).calls, ["dfw"]);
  assert.deepEqual(await run("100 Main St Irving", onlyGeorgia), { calls: ["dfw", "ga"], labels: ["ga"], paused: false });
  assert.deepEqual((await run("100 Main", onlyGeorgia, "75201")).calls, ["dfw", "ga"]);
  assert.deepEqual((await run("100 Main St, TX", onlyGeorgia)).calls, ["dfw"]);
  assert.deepEqual((await run("Irving", () => ({ suggestions: null, paused: false }))).calls, ["dfw"]);
  assert.deepEqual(await run("Irving", () => ({ suggestions: null, paused: true })), { calls: ["dfw"], labels: [], paused: true });
});

test("Dallas, Georgia and Dallas, Texas stay separate", async () => {
  const ga = await resolvePlaceDetails(place("GA", "30132"), both, lookup);
  const tx = await resolvePlaceDetails(place("TX", "75201"), both, lookup);
  assert.deepEqual([ga.place?.state, ga.place?.zip, ga.place?.verified], ["GA", "30132", true]);
  assert.deepEqual([tx.place?.state, tx.place?.zip, tx.place?.verified], ["TX", "75201", true]);
  const refused = { place: null, unsupported: true, googlePaused: false };
  assert.deepEqual(await resolvePlaceDetails(place("GA", "75201"), both, lookup), refused);
  assert.deepEqual(await resolvePlaceDetails(place("TX", "30132"), both, lookup), refused);
});

test("places outside a searchable market are refused", async () => {
  for (const zip of ["78701", "75074", "76010"]) {
    assert.deepEqual(await resolvePlaceDetails(place("TX", zip), both, lookup), { place: null, unsupported: true, googlePaused: false });
  }
  assert.deepEqual(await resolvePlaceDetails(place("FL", "32301"), both, lookup), { place: null, googlePaused: false });
  const recruiting = searchableMarkets([georgia, { ...closedDallas, recruitment_open: true }], "requests");
  assert.deepEqual(await resolvePlaceDetails(place("TX", "75201"), recruiting, lookup), { place: null, googlePaused: false });
  assert.deepEqual(await resolvePlaceDetails({ place: null, paused: true }, both, lookup), { place: null, googlePaused: true });
});

test("Georgia-only details keep their earlier response", async () => {
  const seen: (string[] | null)[] = [];
  const spy: ZipLookup = (zip, ids) => {
    seen.push(ids);
    return lookup(zip, ids);
  };
  const known = await resolvePlaceDetails(place("GA", "30303", "Downtown"), [georgia], spy);
  assert.equal(
    JSON.stringify(known),
    '{"place":{"line1":"100 Main Street","city":"Atlanta","zip":"30303","state":"GA","lat":33,"lng":-90,"verified":true},"googlePaused":false}',
  );
  const unknown = await resolvePlaceDetails(place("", "39999"), [], spy);
  assert.equal(
    JSON.stringify(unknown),
    '{"place":{"line1":"100 Main Street","city":"Dallas","zip":"39999","state":"GA","lat":null,"lng":null,"verified":false},"googlePaused":false}',
  );
  assert.deepEqual(seen, [null, null]);
});
