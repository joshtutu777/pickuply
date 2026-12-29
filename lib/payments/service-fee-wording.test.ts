import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OfferCard } from "@/components/request/offer-card";
import { offerAmountCents } from "@/lib/admin/ops";
import { offerBreakdown } from "@/lib/fees";
import { customerTopics, driverTopics } from "@/lib/help/topics";
import { termsSections } from "@/lib/legal/terms";
import { knownDriverEarnings } from "@/lib/notifications/transactional";
import { checkoutLines } from "./checkout-lines";
import { buildReceiptText } from "./receipt";

// What the database function price_breakdown('forward', 5000) returns at the
// default 5% service fee and 15% commission.
const stored = { offer: 5_000, fee: 250, total: 5_250, driver: 4_250, commission: 750 };

const staleWording = [
  /(card|payment|credit|debit)[\s-]*processing/i,
  /processing[\s-]*(fee|charge|amount|cost|collected|percent)/i,
  /processing is added/i,
  /["'>]Processing["'<:]/,
  /\b2\.9 ?%/,
  /\b(card|convenience|transaction)[\s-]+(fee|surcharge)/i,
  /surcharge/i,
  /(there is no|does not add) (an |another |extra |separate )*(pickuply )?service fee/i,
];

// Stripe's real processing cost, which Pickuply absorbs. Admin accounting only.
const internalCost: Record<string, string[]> = {
  "app/admin/finance/page.tsx": [
    "Stripe&apos;s processing cost is Pickuply&apos;s expense.",
    "Stripe processing cost (paid by Pickuply)",
  ],
  "app/admin/payments/page.tsx": [
    "Stripe&apos;s processing cost is Pickuply&apos;s expense.",
    "Stripe&apos;s processing cost, paid by Pickuply,",
  ],
  "app/admin/settings/page.tsx": ["Stripe&apos;s processing cost is Pickuply&apos;s expense."],
  "lib/admin/finance.ts": ["Stripe's processing cost is Pickuply's expense."],
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name).replaceAll("\\", "/");
    if (entry.isDirectory()) return sourceFiles(path);
    if (/\.test\./.test(entry.name)) return [];
    return /\.(tsx?|jsx?|mjs|json|html|txt|md|webmanifest)$/.test(entry.name) ? [path] : [];
  });
}

test("app source no longer calls the customer's fee a processing fee", () => {
  const files = ["app", "components", "lib", "public"].flatMap(sourceFiles);
  assert.ok(files.includes("components/request/pay-panel.tsx"));
  const found: string[] = [];
  for (const file of files) {
    let text = readFileSync(file, "utf8");
    for (const allowed of internalCost[file] ?? []) {
      assert.ok(text.includes(allowed), `${file} should say: ${allowed}`);
      text = text.replaceAll(allowed, "");
    }
    for (const pattern of staleWording) {
      const match = text.match(pattern);
      if (match) found.push(`${file}: ${match[0]}`);
    }
  }
  assert.deepEqual(found, []);
});

test("every price display labels the charge as a service fee", () => {
  const labels: Record<string, RegExp> = {
    "components/request/pay-panel.tsx": /<p>Service fee \{formatCents\(serviceFeeCents\)\}/,
    "components/request/job-receipt.tsx": /<p>Service fee \{serviceFeeCents/,
    "components/request/job-status.tsx": /<p>Service fee \{formatCents\(notice\.quote\.serviceFeeCents\)\}/,
    "components/account/job-card.tsx": />Service fee \{formatCents\(job\.service_fee_cents\)\}/,
    "components/admin/review-request-form.tsx": /<p>Service fee \{formatCents\(shown\.service_fee_cents\)\}/,
    "components/admin/replace-driver-form.tsx": /<p>Service fee: /,
    "app/admin/payments/page.tsx": /Service fee \{formatCents\(job\.service_fee_cents/,
    "app/admin/finance/page.tsx": /"Offer", "Service fee",/,
    "app/admin/settings/page.tsx": /Service fee \(basis points, 500 = 5% of the offer\)/,
  };
  for (const [file, label] of Object.entries(labels)) {
    assert.match(readFileSync(file, "utf8"), label, file);
  }
  assert.match(readFileSync("components/request/job-status.tsx", "utf8"), /Includes \{formatCents\(job\.service_fee_cents\)\} service fee/);
});

test("admin settings prefill the stored service fee rate", () => {
  const page = readFileSync("app/admin/settings/page.tsx", "utf8");
  assert.match(page, /name="serviceBps" defaultValue=\{settings\.service_fee_bps\}/);
});

test("help and live terms describe the 5% service fee", () => {
  const answer = (topics: typeof customerTopics, question: string) =>
    topics.flatMap((topic) => topic.questions).find((item) => item.q === question)?.a ?? "";
  assert.match(answer(customerTopics, "What do I pay?"), /service fee is currently 5%/);
  assert.match(answer(driverTopics, "What do I earn from an offer?"), /service fee/);
  const pricing = termsSections.find((section) => section.id === "pricing")?.paragraphs.join(" ") ?? "";
  assert.match(pricing, /service fee is 5% of the offer/);
  assert.match(pricing, /labeled Service fee/);
});

test("Stripe Checkout lists a $50 offer and a $2.50 Service fee", () => {
  const lines = checkoutLines(stored.total, stored.offer, stored.fee);
  assert.deepEqual(
    lines.map((item) => [item.price_data.product_data.name, item.price_data.unit_amount]),
    [["Pickuply offer", 5_000], ["Service fee", 250]],
  );
  assert.equal(lines.reduce((sum, item) => sum + item.price_data.unit_amount, 0), 5_250);
});

test("the receipt shows a $52.50 total for a $50 offer", () => {
  const text = buildReceiptText({
    jobId: "job-1",
    service: "delivery",
    when: "2026-12-29",
    driverFirstName: "Sam",
    driverSubtotalCents: stored.offer,
    serviceFeeCents: stored.fee,
    totalCents: stored.total,
    tripFeeCents: null,
    capturedCents: stored.total,
    refundedCents: 0,
    paymentStatus: "captured",
  });
  assert.match(text, /Offer \$50\.00\nService fee \$2\.50\nTotal \$52\.50/);
});

test("the offer card shows a $52.50 total including the service fee", () => {
  const html = renderToStaticMarkup(
    createElement(OfferCard, {
      jobId: "job-1",
      action: () => undefined,
      offer: {
        offer_id: "offer-1",
        driver_first_name: "Sam",
        vehicle_label: "Pickup",
        jobs_completed: 0,
        reason: null,
        outside_range: false,
        customer_total_cents: stored.total,
        driver_earnings_cents: stored.driver,
        platform_fee_cents: stored.commission,
        service_fee_cents: stored.fee,
        expires_at: null,
      },
    }),
  );
  assert.match(html, /Total \$52\.50/);
  assert.match(html, /Includes \$2\.50 service fee/);
});

test("a $50 offer pays the driver $42.50", () => {
  const price = offerBreakdown(stored.offer);
  assert.equal(price.driverEarningsCents, stored.driver);
  assert.equal(price.platformFeeCents, stored.commission);
  assert.equal(
    knownDriverEarnings({ pricingMethod: "fixed", offerCents: stored.offer, driverPayCents: null, platformBps: 1_500 }),
    stored.driver,
  );
  assert.equal(
    offerAmountCents({ driverAmountCents: null, platformFeeCents: null, serviceFeeCents: stored.fee, customerTotalCents: stored.total }),
    stored.offer,
  );
});

test("the app does not use the retired customer total in lib/fees.ts", () => {
  const users = ["app", "components", "lib"]
    .flatMap(sourceFiles)
    .filter((file) => /\b(offerBreakdown|acceptFixedPrice|forwardFromEarnings|serviceChargeCents)\(/.test(readFileSync(file, "utf8")))
    .filter((file) => file !== "lib/fees.ts");
  for (const file of users) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /\.(customerTotalCents|serviceFeeCents)\b/, file);
  }
});
