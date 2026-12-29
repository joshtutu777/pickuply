import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as revised from "./driver-terms";
import {
  acceptableDriverTermsVersion,
  checkShownDriverTerms,
  driverTermsChanged,
  driverTermsContentHash,
  driverTermsErrorCode,
  driverTermsErrorMessage,
  driverTermsSatisfied,
  driverTermsUnavailable,
  hasUnresolvedPlaceholders,
  matchDriverTerms,
  parseCurrentDriverTerms,
  placeholderDescription,
  placeholderDriverTerms,
  type CurrentDriverTerms,
  type DriverTermsDocument,
} from "./driver-terms-version";

const revisedDocument: DriverTermsDocument = {
  kind: "full",
  version: "driver-terms-v3",
  title: "Driver Agreement",
  effective: "January 1, 2027",
  sections: [{ id: "one", heading: "One", paragraphs: ["First paragraph."] }],
};
const documents = [placeholderDriverTerms, revisedDocument];

function currentFor(document: DriverTermsDocument, earlier: string[] = []): CurrentDriverTerms {
  return {
    version: document.version,
    contentHash: driverTermsContentHash(document),
    sufficientVersions: [document.version, ...earlier],
  };
}

const v2 = currentFor(placeholderDriverTerms);
const v3 = currentFor(revisedDocument);
const row = { version: v2.version, content_hash: v2.contentHash, effective_at: null, sufficient_versions: [v2.version] };

test("the placeholder hash matches the one seeded in migration 0192", () => {
  const sql = readFileSync("supabase/migrations/0192_driver_terms_versions.sql", "utf8");
  assert.ok(sql.includes(`('driver-terms-v2', 'published', true, '${v2.contentHash}', 2)`));
  assert.ok(sql.includes("('driver-terms-v3', 'draft', true, null, null)"));
});

test("the placeholder is labeled with the current version", () => {
  assert.equal(placeholderDriverTerms.kind, "placeholder");
  if (placeholderDriverTerms.kind !== "placeholder") return;
  assert.match(placeholderDescription("driver-terms-v2", placeholderDriverTerms.body), /^Version driver-terms-v2\. These terms/);
});

test("the current version is read from one database row", () => {
  assert.deepEqual(parseCurrentDriverTerms([row]), v2);
  assert.equal(parseCurrentDriverTerms(null), null);
  assert.equal(parseCurrentDriverTerms([]), null);
  assert.equal(parseCurrentDriverTerms([row, row]), null);
  assert.equal(parseCurrentDriverTerms([{ ...row, version: "" }]), null);
  assert.equal(parseCurrentDriverTerms([{ ...row, content_hash: null }]), null);
  assert.equal(parseCurrentDriverTerms([{ ...row, sufficient_versions: ["driver-terms-v1"] }]), null);
});

test("only the document for the current version is chosen", () => {
  assert.equal(matchDriverTerms(v2, documents), placeholderDriverTerms);
  assert.equal(matchDriverTerms(v3, documents), revisedDocument);
});

test("a missing, changed, or empty document does not match", () => {
  assert.equal(matchDriverTerms({ ...v3, version: "driver-terms-v4" }, documents), null);
  const edited = { ...revisedDocument, effective: "February 1, 2027" };
  assert.equal(matchDriverTerms(v3, [edited]), null);
  const empty: DriverTermsDocument = { ...revisedDocument, sections: [] };
  assert.equal(matchDriverTerms(currentFor(empty), [empty]), null);
});

test("a document with unresolved [bracketed] items cannot be published or accepted", () => {
  const unfinished: DriverTermsDocument[] = [
    { ...revisedDocument, title: "[Title]" },
    { ...revisedDocument, effective: "[Effective date]" },
    { ...revisedDocument, sections: [{ id: "one", heading: "[Heading]", paragraphs: ["Text."] }] },
    { ...revisedDocument, sections: [{ id: "one", heading: "One", paragraphs: ["Text. [Counsel to confirm.]"] }] },
    {
      kind: "full",
      version: revised.driverTermsVersion,
      title: revised.driverTermsTitle,
      effective: revised.driverTermsEffective,
      sections: revised.driverTermsSections,
    },
  ];
  for (const document of unfinished) {
    assert.equal(hasUnresolvedPlaceholders(document), true);
    assert.throws(() => driverTermsContentHash(document), /Resolve every \[bracketed\] item/);
    const matched = matchDriverTerms(v3, [placeholderDriverTerms, document]);
    assert.equal(matched, null);
    assert.equal(acceptableDriverTermsVersion({ current: v3, document: matched }), null);
  }
  assert.equal(hasUnresolvedPlaceholders(revisedDocument), false);
  assert.equal(hasUnresolvedPlaceholders(placeholderDriverTerms), false);
  assert.equal(matchDriverTerms(v2, [placeholderDriverTerms, ...unfinished]), placeholderDriverTerms);
});

test("acceptance counts only for versions the database allows", () => {
  assert.equal(driverTermsSatisfied("driver-terms-v2", v2.sufficientVersions), true);
  assert.equal(driverTermsSatisfied("driver-terms-v1", v2.sufficientVersions), false);
  assert.equal(driverTermsSatisfied("driver-terms-v2", v3.sufficientVersions), false);
  assert.equal(driverTermsSatisfied("driver-terms-v2", currentFor(revisedDocument, ["driver-terms-v2"]).sufficientVersions), true);
  assert.equal(driverTermsSatisfied(null, v2.sufficientVersions), false);
  assert.equal(driverTermsSatisfied("driver-terms-v2", []), false);
});

test("acceptance needs a matching document and the version that was shown", () => {
  const loaded = { current: v3, document: revisedDocument };
  assert.equal(acceptableDriverTermsVersion(loaded), "driver-terms-v3");
  assert.deepEqual(checkShownDriverTerms("driver-terms-v3", loaded), { version: "driver-terms-v3" });
  assert.deepEqual(checkShownDriverTerms("driver-terms-v2", loaded), { error: "terms-changed" });
  assert.deepEqual(checkShownDriverTerms(null, loaded), { error: "terms-changed" });
  assert.equal(acceptableDriverTermsVersion({ current: v3, document: null }), null);
  assert.equal(acceptableDriverTermsVersion(null), null);
  assert.deepEqual(checkShownDriverTerms("driver-terms-v3", { current: v3, document: null }), { error: "terms-unavailable" });
  assert.deepEqual(checkShownDriverTerms("driver-terms-v3", null), { error: "terms-unavailable" });
});

test("database errors map to fixed messages", () => {
  const sql = readFileSync("supabase/migrations/0192_driver_terms_versions.sql", "utf8");
  assert.ok(sql.includes("The Driver Terms have changed."));
  assert.ok(sql.includes("The Driver Terms are unavailable"));
  assert.equal(driverTermsErrorMessage(driverTermsErrorCode("The Driver Terms have changed. Reload the page")), driverTermsChanged);
  assert.equal(driverTermsErrorMessage(driverTermsErrorCode("The Driver Terms are unavailable right now.")), driverTermsUnavailable);
  assert.equal(driverTermsErrorCode("driver profile not found"), "terms-failed");
  assert.equal(driverTermsErrorMessage("something else"), null);
});

test("the revised document is a separate version from the placeholder", () => {
  assert.match(revised.driverTermsVersion, /^driver-terms-[a-z0-9][a-z0-9.-]{0,39}$/);
  assert.notEqual(revised.driverTermsVersion, placeholderDriverTerms.version);
  assert.ok(revised.driverTermsSections.length > 0);
});
