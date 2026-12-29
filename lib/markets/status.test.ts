import assert from "node:assert/strict";
import test from "node:test";
import { activationStageProblem, stageAuthorized, stageBlockedMessage } from "./launch-stages";
import {
  customerMarketStage,
  customerMarketsIn,
  joinNames,
  marketPublicName,
  marketStage,
  operationalMarkets,
  recruitingMarkets,
  recruitmentMarketForCampaign,
} from "./status";

const georgia = { slug: "georgia", name: "Georgia", public_name: null, legacy_operating: true, recruitment_open: true, requests_open: true, campaign_tag: "atl" };
const dallas = { slug: "dallas-fort-worth", name: "Dallas-Fort Worth", public_name: "Dallas", legacy_operating: false, recruitment_open: true, requests_open: false, campaign_tag: "dfw" };
const austin = { slug: "austin", name: "Austin", public_name: null, legacy_operating: false, recruitment_open: false, requests_open: false, campaign_tag: "atx" };
const all = [georgia, dallas, austin];

test("markets are operational, recruiting, or closed", () => {
  assert.equal(marketStage(georgia), "operational");
  assert.equal(marketStage(dallas), "recruiting");
  assert.equal(marketStage(austin), "closed");
  assert.equal(marketStage({ recruitment_open: false, requests_open: true }), "operational");
  assert.equal(marketStage({ recruitment_open: true, requests_open: false }), "recruiting");
  assert.equal(marketStage({ ...georgia, requests_open: false }), "closed");
  assert.deepEqual(operationalMarkets(all), [georgia]);
  assert.deepEqual(recruitingMarkets(all), [dallas]);
  assert.deepEqual(recruitingMarkets([]), []);
});

test("customers see a new market as operational only with requests and paid bookings", () => {
  const requests = { ...dallas, requests_open: true, paid_bookings_open: false };
  const open = { ...requests, paid_bookings_open: true };
  assert.equal(customerMarketStage(open), "operational");
  assert.equal(customerMarketStage(requests), "upcoming");
  assert.equal(customerMarketStage({ ...dallas, requests_open: true }), "upcoming");
  assert.equal(customerMarketStage({ ...austin, paid_bookings_open: true }), "upcoming");
  assert.equal(customerMarketStage(dallas), "recruiting");
  assert.equal(customerMarketStage(austin), "closed");
  assert.equal(customerMarketStage({ ...georgia, paid_bookings_open: false }), "operational");
  assert.equal(customerMarketStage({ ...georgia, requests_open: false, paid_bookings_open: true }), "closed");
  assert.deepEqual(customerMarketsIn([georgia, requests, open], "operational"), [georgia, open]);
  // The driver-side view is unchanged.
  assert.equal(marketStage(requests), "operational");
});

test("the public name wins over the internal name", () => {
  assert.equal(marketPublicName(dallas), "Dallas");
  assert.equal(marketPublicName(georgia), "Georgia");
  assert.equal(marketPublicName({ name: "Austin", public_name: "  " }), "Austin");
  assert.equal(marketPublicName({ slug: "dallas-fort-worth", name: "Dallas-Fort Worth" }), "Dallas");
  assert.equal(marketPublicName({ ...dallas, public_name: null }), "Dallas-Fort Worth");
});

test("names join in plain English", () => {
  assert.equal(joinNames([]), "");
  assert.equal(joinNames(["Georgia"]), "Georgia");
  assert.equal(joinNames(["Georgia", "Dallas"]), "Georgia and Dallas");
  assert.equal(joinNames(["Georgia", " Dallas ", "", "Austin"]), "Georgia, Dallas, and Austin");
});

test("a campaign finds only a recruiting market with the same tag", () => {
  for (const campaign of ["dfw", "dfw_123", "DFW-spring", "dfw.1", "dfw launch"]) {
    assert.equal(recruitmentMarketForCampaign(all, campaign), dallas, campaign);
  }
  for (const campaign of [null, "", "dfwx_1", "spring_dfw", "atl_1", "atx_1", "_dfw"]) {
    assert.equal(recruitmentMarketForCampaign(all, campaign), null, String(campaign));
  }
  assert.equal(recruitmentMarketForCampaign([{ ...dallas, requests_open: true }], "dfw_1"), null);
});

test("launch stages need authorization outside Georgia", () => {
  assert.equal(stageAuthorized({ legacy_operating: true }, "paid_bookings"), true);
  assert.equal(stageAuthorized({ legacy_operating: false }, "driver_approval"), false);
  const market = { legacy_operating: false, activation_locked: false, driver_approval_authorized: true };
  assert.equal(stageAuthorized(market, "driver_approval"), true);
  assert.equal(stageAuthorized(market, "customer_requests"), false);
  assert.equal(activationStageProblem(market, { requests: false, paidBookings: false }), null);
  assert.equal(activationStageProblem(market, { requests: true, paidBookings: false }), stageBlockedMessage.customer_requests);
  assert.equal(
    activationStageProblem({ ...market, requests_authorized: true }, { requests: true, paidBookings: true }),
    stageBlockedMessage.paid_bookings,
  );
  assert.equal(activationStageProblem({ ...market, activation_locked: true }, { requests: true, paidBookings: true }), null);
  assert.equal(activationStageProblem({ legacy_operating: true }, { requests: true, paidBookings: true }), null);
});
