import assert from "node:assert/strict";
import test from "node:test";
import { coverageArea, type CoverageAreaRow } from "./coverage";
import { coverageHref, coveragePromptCopy, coveragePrompts, needsCoverageSetup } from "./coverage-prompt";

const row: CoverageAreaRow = {
  market_id: "tx",
  name: "Dallas",
  state_code: "TX",
  places: [["75201", "Dallas"]],
  is_home: false,
  status: "approved",
  account_status: "active",
  saved: false,
};
const area = (change: Partial<CoverageAreaRow> = {}) => coverageArea({ ...row, ...change });

test("an approved extra area without coverage needs setup", () => {
  assert.equal(needsCoverageSetup(area()), true);
  assert.equal(needsCoverageSetup(area({ account_status: "approved_new" })), true);
  assert.equal(needsCoverageSetup(area({ name: "Georgia", status: "follows_account" })), true);
});

test("home, configured, unapproved, and inactive areas need no prompt", () => {
  assert.equal(needsCoverageSetup(area({ is_home: true })), false);
  assert.equal(needsCoverageSetup(area({ saved: true, whole_market: true })), false);
  assert.equal(needsCoverageSetup(area({ saved: true, cities: ["Dallas"] })), false);
  for (const status of ["pending", "paused", "removed"]) assert.equal(needsCoverageSetup(area({ status })), false);
  for (const account_status of ["pending_review", "paused", "removed"]) {
    assert.equal(needsCoverageSetup(area({ account_status })), false);
  }
});

test("each area is judged on its own", () => {
  const areas = [
    area({ market_id: "ga", name: "Georgia", is_home: true, status: "follows_account", saved: true, radius_miles: 25 }),
    area(),
    area({ market_id: "atx", name: "Austin", saved: true, whole_market: true }),
  ];
  assert.deepEqual(coveragePrompts(areas), [{ id: "tx", name: "Dallas", awaitingLaunch: false }]);
  assert.deepEqual(coveragePrompts(areas, ["tx"]), [{ id: "tx", name: "Dallas", awaitingLaunch: true }]);
  assert.equal(coverageHref("tx"), "/driver/areas#coverage-tx");
});

test("the prompt explains browsing, matches, and alerts", () => {
  const open = coveragePromptCopy({ name: "Dallas", awaitingLaunch: false });
  assert.equal(open.title, "Finish setting up Dallas");
  assert.equal(open.body, "You can browse available jobs in Dallas. You won't get matched jobs or job alerts there until you choose where you want to work in Dallas.");
  assert.equal(open.link, "Choose where to work in Dallas");
  const waiting = coveragePromptCopy({ name: "Dallas", awaitingLaunch: true });
  assert.doesNotMatch(waiting.body, /browse/);
  assert.match(waiting.body, /matched jobs or job alerts/);
});
