import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { LegalSection } from "@/components/legal-document";
import {
  customerJurisdictionSupplements,
  customerTermsDraftEffective,
  customerTermsDraftSections,
  customerTermsDraftVersion,
} from "./customer-terms-draft";
import { driverTermsEffective, driverTermsSections, driverTermsTitle, driverTermsVersion } from "./driver-terms";

const mailingAddress = "1985 Chattahoochee Dr, Duluth, GA 30097";

const drafts = [
  { name: "customer", sections: customerTermsDraftSections, file: "docs/legal/CUSTOMER_TERMS_DRAFT.md" },
  { name: "driver", sections: driverTermsSections, file: "docs/legal/DRIVER_TERMS_DRAFT.md" },
];

const customerRequired = [
  "agreement",
  "marketplace",
  "availability",
  "booking",
  "delivery-charges",
  "service-fee",
  "taxes",
  "authorization",
  "capture",
  "changes",
  "cancellations",
  "refunds",
  "problems",
  "tips",
  "prohibited",
  "disputes",
  "local-law",
  "contact",
];

const driverRequired = [
  "independent-contractor",
  "eligibility",
  "application-review",
  "responsibilities",
  "market-authorization",
  "vehicle",
  "insurance",
  "permits",
  "screening",
  "job-selection",
  "earnings",
  "tips",
  "cancellations",
  "verification",
  "customer-property",
  "prohibited",
  "safety",
  "privacy",
  "communications",
  "fraud",
  "suspension",
  "disputes",
  "termination",
  "applicable-law",
  "no-guarantee",
  "market-annex",
];

const places = [
  "Alabama", "Alaska", "Arizona", "Arkansas", "California", "Colorado", "Connecticut", "Delaware",
  "Florida", "Georgia", "Hawaii", "Idaho", "Illinois", "Indiana", "Iowa", "Kansas", "Kentucky",
  "Louisiana", "Maine", "Maryland", "Massachusetts", "Michigan", "Minnesota", "Mississippi",
  "Missouri", "Montana", "Nebraska", "Nevada", "New Hampshire", "New Jersey", "New Mexico",
  "New York", "North Carolina", "North Dakota", "Ohio", "Oklahoma", "Oregon", "Pennsylvania",
  "Rhode Island", "South Carolina", "South Dakota", "Tennessee", "Texas", "Utah", "Vermont",
  "Virginia", "Washington", "West Virginia", "Wisconsin", "Wyoming",
  "Atlanta", "Dallas", "Fort Worth", "DFW", "Duluth", "Gwinnett", "Austell", "Houston", "Austin",
];

function text(sections: LegalSection[]): string {
  return sections.map((section) => [section.heading, ...section.paragraphs].join("\n")).join("\n");
}

function section(sections: LegalSection[], id: string): string {
  const found = sections.find((item) => item.id === id);
  assert.ok(found, `missing section ${id}`);
  return found.paragraphs.join("\n");
}

test("draft metadata is present", () => {
  assert.equal(driverTermsVersion, "driver-terms-v3");
  assert.ok(driverTermsTitle.length > 0);
  assert.equal(driverTermsEffective, "[Effective date to be set on publication]");
  assert.ok(customerTermsDraftVersion.length > 0);
  assert.ok(customerTermsDraftEffective.length > 0);
  assert.ok(Array.isArray(customerJurisdictionSupplements));
});

test("required sections are present, unique, and filled in", () => {
  for (const id of customerRequired) section(customerTermsDraftSections, id);
  for (const id of driverRequired) section(driverTermsSections, id);
  for (const draft of drafts) {
    const ids = draft.sections.map((item) => item.id);
    assert.equal(new Set(ids).size, ids.length, `${draft.name} has duplicate ids`);
    for (const item of draft.sections) {
      assert.ok(item.heading.trim() && item.paragraphs.length > 0, `${draft.name}/${item.id} is empty`);
      assert.ok(item.paragraphs.every((paragraph) => paragraph.trim()), `${draft.name}/${item.id} has a blank paragraph`);
    }
  }
});

test("the service fee is never described as a card processing fee", () => {
  for (const draft of drafts) {
    assert.doesNotMatch(text(draft.sections), /(card|payment|credit)[\s-]*processing|processing (fee|charge|cost)|surcharge/i);
  }
  const fee = section(customerTermsDraftSections, "service-fee");
  assert.match(fee, /Service fee/);
  assert.match(fee, /5%/);
  assert.match(fee, /amount shown at checkout governs/);
});

test("the general body names no state or city", () => {
  for (const draft of drafts) {
    const general = draft.sections.filter((item) => item.id !== "market-annex");
    const body = text(general).replaceAll(mailingAddress, "");
    for (const place of places) {
      assert.doesNotMatch(body, new RegExp(`\\b${place}\\b`), `${draft.name} mentions ${place}`);
    }
    assert.doesNotMatch(body, /\b(GA|TX)\b/, `${draft.name} uses a state code`);
    for (const item of draft.sections) {
      if (item.id !== "contact") assert.ok(!text([item]).includes(mailingAddress), `${item.id} repeats the address`);
    }
  }
});

test("contested legal terms stay as bracketed options", () => {
  for (const draft of drafts) {
    const unbracketed = text(draft.sections).replace(/\[[^\]]*\]/g, "");
    assert.doesNotMatch(unbracketed, /arbitrat|class action|class, collective|governing law|governed by the laws/i);
    assert.match(section(draft.sections, "disputes"), /\[Counsel option, forum:/);
  }
});

test("the Markdown copies match the source", () => {
  for (const draft of drafts) {
    const markdown = readFileSync(draft.file, "utf8").replace(/\r\n/g, "\n");
    draft.sections.forEach((item, index) => {
      const expected = `### ${index + 1}. ${item.heading}\n\n${item.paragraphs.join("\n\n")}\n`;
      assert.ok(markdown.includes(expected), `${draft.file} is out of date at ${item.id}`);
    });
  }
});
