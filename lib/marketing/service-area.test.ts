import assert from "node:assert/strict";
import test from "node:test";
import { driveHref, recruitingCampaignMarkets, serviceAreaCopy, type ServiceAreaMarket } from "./service-area";

const georgia: ServiceAreaMarket = {
  slug: "georgia",
  name: "Georgia",
  public_name: null,
  legacy_operating: true,
  recruitment_open: true,
  requests_open: true,
  campaign_tag: "ga",
};
const dallasClosed: ServiceAreaMarket = {
  slug: "dallas-fort-worth",
  name: "Dallas-Fort Worth",
  public_name: "Dallas",
  legacy_operating: false,
  recruitment_open: false,
  requests_open: false,
  campaign_tag: "dfw",
};
const dallasSoon: ServiceAreaMarket = { ...dallasClosed, recruitment_open: true };
const dallasRequestsOnly: ServiceAreaMarket = { ...dallasSoon, requests_open: true, paid_bookings_open: false };
const dallasOpen: ServiceAreaMarket = { ...dallasSoon, requests_open: true, paid_bookings_open: true };
const austinOpen: ServiceAreaMarket = { ...dallasOpen, slug: "austin", name: "Austin", public_name: null, campaign_tag: "atx" };
const description = "Arrange local pickups, deliveries, free-item pickups and junk hauling with Pickuply";

const todaysCopy = {
  badge: "Early access · Serving Georgia",
  footer: "Serving Georgia · Early access",
  title: "Serving Georgia",
  detail: "Pickup and delivery across Georgia.",
  comingSoon: null,
  heading: "Local Pickup & Delivery in Metro Atlanta",
  description: `${description} in Georgia.`,
  showGeorgiaMap: true,
  examplePickup: "Smyrna, GA",
  exampleDropoff: "Austell, GA",
};

test("with only Georgia open, the homepage reads as before", () => {
  assert.deepEqual(serviceAreaCopy([georgia, dallasClosed]), todaysCopy);
  assert.deepEqual(serviceAreaCopy([{ ...georgia, paid_bookings_open: true }, dallasClosed]), todaysCopy);
  assert.deepEqual(serviceAreaCopy([{ ...georgia, paid_bookings_open: false }, dallasClosed]), todaysCopy);
});

test("a new market is advertised only when requests and paid bookings are both open", () => {
  const upcoming = "Coming soon to Dallas. Delivery service isn't available there yet.";
  for (const market of [
    dallasRequestsOnly,
    { ...dallasRequestsOnly, recruitment_open: false },
    { ...dallasSoon, requests_open: true },
    { ...dallasClosed, paid_bookings_open: true },
  ]) {
    assert.deepEqual(serviceAreaCopy([georgia, market]), {
      ...todaysCopy,
      comingSoon: upcoming,
      examplePickup: "Seller's location",
      exampleDropoff: "Your home",
    });
  }
  const austinSoon = { ...austinOpen, requests_open: false, paid_bookings_open: false };
  assert.equal(
    serviceAreaCopy([georgia, dallasRequestsOnly, austinSoon]).comingSoon,
    `${upcoming} Coming soon to Austin. We're recruiting drivers there now.`,
  );
});

test("markets that fail to load fall back to the earlier wording", () => {
  assert.deepEqual(serviceAreaCopy(null), todaysCopy);
  assert.deepEqual(serviceAreaCopy([]), todaysCopy);
});

test("a recruiting market is only mentioned as coming soon", () => {
  const copy = serviceAreaCopy([georgia, dallasSoon]);
  assert.equal(copy.comingSoon, "Coming soon to Dallas. We're recruiting drivers there now.");
  for (const text of [copy.badge, copy.footer, copy.title, copy.detail, copy.heading, copy.description]) {
    assert.doesNotMatch(text, /Dallas/);
  }
  assert.equal(copy.title, "Serving Georgia");
  assert.equal(copy.showGeorgiaMap, true);
  assert.equal(copy.examplePickup, "Seller's location");
  assert.equal(copy.exampleDropoff, "Your home");
});

test("every operational market is named", () => {
  const copy = serviceAreaCopy([georgia, dallasOpen]);
  assert.equal(copy.badge, "Early access · Serving Georgia and Dallas");
  assert.equal(copy.footer, "Serving Georgia and Dallas · Early access");
  assert.equal(copy.title, "Serving Georgia and Dallas");
  assert.equal(copy.detail, "Pickup and delivery in Georgia and Dallas.");
  assert.equal(copy.heading, "Local Pickup & Delivery in Metro Atlanta and Dallas");
  assert.equal(copy.description, `${description} in Georgia and Dallas.`);
  assert.equal(copy.comingSoon, null);
  assert.equal(copy.showGeorgiaMap, false);
  assert.equal(serviceAreaCopy([georgia, dallasOpen, austinOpen]).title, "Serving Georgia, Dallas, and Austin");
});

test("a closed Georgia is not advertised", () => {
  const paused = { ...georgia, requests_open: false };
  const dallasOnly = serviceAreaCopy([paused, dallasOpen]);
  assert.equal(dallasOnly.title, "Serving Dallas");
  assert.equal(dallasOnly.heading, "Local Pickup & Delivery in Dallas");
  assert.doesNotMatch(Object.values(dallasOnly).join(" "), /Georgia|Atlanta|Smyrna|Austell/);

  const none = serviceAreaCopy([paused, dallasSoon]);
  assert.equal(none.badge, "Early access");
  assert.equal(none.footer, "Early access");
  assert.equal(none.title, "Where we serve");
  assert.equal(none.detail, "New requests are paused right now.");
  assert.equal(none.heading, "Local Pickup & Delivery Near You");
  assert.equal(none.description, `${description}.`);
  assert.match(none.comingSoon ?? "", /^Coming soon to Dallas\./);
});

test("a campaign for a recruiting market is carried to /drive", () => {
  const markets = recruitingCampaignMarkets([georgia, dallasSoon]);
  assert.equal(markets.length, 1);
  assert.equal(driveHref(markets, "dfw_1202"), "/drive?utm_campaign=dfw_1202");
  assert.equal(driveHref(markets, "DFW-spring"), "/drive?utm_campaign=DFW-spring");
});

test("other campaigns and unusable values keep the plain /drive link", () => {
  const markets = recruitingCampaignMarkets([georgia, dallasSoon]);
  for (const value of [null, "", "ga_1202", "1202", "dfw_ada@example.com", `dfw_${"a".repeat(130)}`]) {
    assert.equal(driveHref(markets, value), "/drive");
  }
  for (const list of [null, [georgia, dallasClosed], [georgia, dallasOpen]]) {
    assert.deepEqual(recruitingCampaignMarkets(list), []);
    assert.equal(driveHref(recruitingCampaignMarkets(list), "dfw_1202"), "/drive");
  }
});
