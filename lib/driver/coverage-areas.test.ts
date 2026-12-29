import assert from "node:assert/strict";
import test from "node:test";
import {
  areaCities,
  areasSummary,
  canMeasureFromHome,
  coverageArea,
  coverageForArea,
  coverageNote,
  coveragePayload,
  coverageSummary,
  defaultCoverage,
  hasCoverage,
  searchCities,
  searchZips,
  type CoverageAreaRow,
} from "./coverage";
import { cleanZip, HOME_ZIP_MESSAGES, homeLocationError, homeZipResult, zipShapeProblem } from "./home-zip";

const georgia: CoverageAreaRow = {
  market_id: "ga",
  name: "Georgia",
  state_code: "GA",
  is_home: true,
  status: "follows_account",
  account_status: "active",
  home_zip: "30303",
  saved: true,
  radius_miles: 25,
  places: [["30096", "Duluth"], ["30132", "Dallas"], ["30157", "Dallas"], ["30303", "Atlanta"]],
};
const dallas: CoverageAreaRow = {
  market_id: "tx",
  name: "Dallas",
  state_code: "TX",
  is_home: false,
  status: "pending",
  account_status: "active",
  home_zip: "30303",
  saved: false,
  places: [["75040", "Garland"], ["75060", "Irving"], ["75201", "Dallas"]],
};

test("home ZIP shape problems have their own messages", () => {
  assert.equal(zipShapeProblem("  ")?.kind, "empty");
  assert.equal(zipShapeProblem("303")?.kind, "incomplete");
  for (const bad of ["30a03", "303033", "00000", "00499"]) assert.equal(zipShapeProblem(bad)?.kind, "invalid");
  for (const good of ["30096", "30303", "30132", "75201", "75060", "75040", "78701", "37402"]) {
    assert.equal(zipShapeProblem(good), null);
  }
  assert.equal(cleanZip(" 30303-1234 "), "30303");
});

test("a looked-up ZIP decides the city and state", () => {
  assert.deepEqual(homeZipResult({ zip: "30132", city: "Dallas", stateCode: "GA", recruiting: true }), {
    kind: "ok", zip: "30132", city: "Dallas", stateCode: "GA",
  });
  assert.deepEqual(homeZipResult({ zip: "75201", city: "Dallas", stateCode: "TX", recruiting: true }), {
    kind: "ok", zip: "75201", city: "Dallas", stateCode: "TX",
  });
  assert.equal(homeZipResult({ zip: "75201", city: "Dallas", stateCode: "TX", recruiting: false }).kind, "closed");
  assert.equal(homeZipResult(null).kind, "unsupported");
  for (const message of Object.values(HOME_ZIP_MESSAGES)) assert.doesNotMatch(message, /market/i);
});

test("an application waits for a checked ZIP", () => {
  const ok = homeZipResult({ zip: "30303", city: "Atlanta", stateCode: "GA", recruiting: true });
  const place = { line1: "10 Test Street", zip: "30303" };
  assert.equal(homeLocationError(ok, place), null);
  assert.equal(homeLocationError({ kind: "empty" }, place), HOME_ZIP_MESSAGES.empty);
  assert.equal(homeLocationError({ kind: "checking" }, place), HOME_ZIP_MESSAGES.checking);
  assert.equal(homeLocationError(ok, { ...place, zip: "30096" }), HOME_ZIP_MESSAGES.checking);
  assert.equal(homeLocationError(homeZipResult(null), place), HOME_ZIP_MESSAGES.unsupported);
  assert.equal(homeLocationError(ok, { ...place, line1: " " }), "Enter the street address.");
});

test("city and ZIP search", () => {
  const { places } = coverageArea(georgia);
  const cities = areaCities(places);
  assert.deepEqual(cities, ["Atlanta", "Dallas", "Duluth"]);
  assert.deepEqual(searchCities(cities, ""), []);
  assert.deepEqual(searchCities(["East Point", "Point", "Pointville"], "point"), ["Point", "Pointville", "East Point"]);
  assert.deepEqual(searchCities(cities, "d", ["Dallas"]), ["Duluth"]);
  assert.deepEqual(searchZips(places, "301").map((p) => p.zip), ["30132", "30157"]);
  assert.deepEqual(searchZips(places, "dul").map((p) => p.zip), ["30096"]);
  assert.deepEqual(searchZips(places, "75201"), []);
});

test("changing to another area resets signup choices", () => {
  const ga = coverageArea(georgia);
  const tx = coverageArea({ ...dallas, is_home: true, home_zip: "75201" });
  const chosen = { ...coverageForArea(defaultCoverage, ga), cities: ["Dallas"], wholeArea: true };
  assert.deepEqual(coverageForArea(chosen, ga), chosen);
  assert.deepEqual(coverageForArea(chosen, tx), { ...defaultCoverage, areaId: "tx", forZip: "75201" });
});

test("whole-area coverage is enough on its own", () => {
  const draft = { cities: [], zips: [], radius: null, radiusZip: "", wholeArea: true, areaId: "ga" };
  assert.equal(hasCoverage(draft), true);
  assert.equal(hasCoverage({ ...draft, wholeArea: false }), false);
  assert.deepEqual(coveragePayload(draft), { market_id: "ga", whole_market: true, cities: [], zips: [], radius: null, radius_zip: null });
});

test("summaries and notes per area", () => {
  const ga = coverageArea(georgia);
  const tx = coverageArea(dallas);
  assert.equal(areasSummary([ga, tx]), undefined);
  assert.equal(areasSummary([coverageArea({ ...georgia, whole_market: true })]), "All of Georgia");
  const both = coverageArea({ ...dallas, saved: true, cities: ["Irving"], radius_miles: 10, radius_zip: "75040" });
  assert.equal(areasSummary([ga, both]), "Georgia: Within 25 mi; Dallas: Irving +10 mi");
  assert.equal(coverageSummary({ cities: [], zips: [], radiusMiles: 25, summary: "All of Georgia" }), "All of Georgia");
  assert.equal(canMeasureFromHome(ga), true);
  assert.equal(canMeasureFromHome(tx), false);
  assert.equal(coverageNote(ga), null);
  assert.match(coverageNote(tx) ?? "", /preferred areas/);
  assert.match(coverageNote({ ...tx, status: "paused" }) ?? "", /paused/);
});
