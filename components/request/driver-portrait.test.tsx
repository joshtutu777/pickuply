import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DriverPortrait } from "./driver-portrait";
import { OfferCard, type OfferSummary } from "./offer-card";

const offer: OfferSummary = {
  offer_id: "5c80f03e-99a2-449d-ab1c-dc266a163b36",
  driver_first_name: "Alex",
  vehicle_label: "Pickup Ford",
  jobs_completed: 2,
  reason: null,
  outside_range: false,
  customer_total_cents: 10500,
  driver_earnings_cents: 8500,
  platform_fee_cents: 1500,
  service_fee_cents: 500,
  expires_at: "2026-12-01T00:00:00.000Z",
  viewed: true,
  rating_avg: null,
  review_count: 0,
  photoUrl: null,
};

test("a driver picture is round and a missing picture uses the first initial", () => {
  const photo = renderToStaticMarkup(
    <DriverPortrait name="Alex" photoUrl="https://example.com/profile.jpg" />,
  );
  assert.match(photo, /rounded-full/);
  assert.match(photo, /object-cover/);
  assert.match(photo, /h-14 w-14/);
  assert.match(photo, /src="https:\/\/example.com\/profile.jpg"/);

  const initial = renderToStaticMarkup(<DriverPortrait name="Alex" photoUrl={null} />);
  assert.match(initial, /rounded-full/);
  assert.match(initial, />A</);
  assert.equal(initial.includes("<img"), false);
});

test("an offer card shows the picture beside the driver and keeps the choice", () => {
  const html = renderToStaticMarkup(
    <OfferCard
      jobId="588c21d4-47e1-4ce9-9897-7a1ee9bf6dcf"
      action={() => undefined}
      offer={{ ...offer, photoUrl: "https://example.com/profile.jpg" }}
    />,
  );
  assert.match(html, /src="https:\/\/example.com\/profile.jpg"/);
  assert.match(html, /Alex/);
  assert.match(html, /Select &amp; continue to payment/);
  assert.match(html, /Total/);
  assert.match(html, /Includes/);
  assert.equal(html.includes("phone"), false);

  const fallback = renderToStaticMarkup(
    <OfferCard jobId="588c21d4-47e1-4ce9-9897-7a1ee9bf6dcf" action={() => undefined} offer={offer} />,
  );
  assert.match(fallback, />A</);
  assert.equal(fallback.includes("<img"), false);
  assert.match(fallback, /Select &amp; continue to payment/);
});
