import assert from "node:assert/strict";
import test from "node:test";
import { isJobAvailabilityAlert, needsPrelaunchCheck, prelaunchAlert, prelaunchLookup } from "../notifications/prelaunch";
import { applicationStatusCopy } from "./application-status";
import {
  areasAnswer,
  commercialInsuranceLine,
  driveCopy,
  generalRecruitmentLine,
  marketAwaitingLaunch,
  noGuaranteeLine,
  prelaunchChecklistLine,
  prelaunchFaqs,
  prelaunchMarketFor,
  prelaunchMembershipNote,
  prelaunchMessage,
  prelaunchPayoutLine,
  prelaunchSteps,
} from "./prelaunch";

const georgia = { id: "ga", slug: "georgia", name: "Georgia", public_name: null, legacy_operating: true, recruitment_open: true, requests_open: true, driver_approval_authorized: true, campaign_tag: null };
const dallas = { id: "tx", slug: "dallas-fort-worth", name: "Dallas-Fort Worth", public_name: "Dallas", legacy_operating: false, recruitment_open: true, requests_open: false, driver_approval_authorized: false, campaign_tag: "dfw" };
const launched = { ...dallas, requests_open: true, driver_approval_authorized: true };
const home = (market_id: string, status = "pending") => ({ market_id, status, is_home: true });
const other = (market_id: string, status: string) => ({ market_id, status, is_home: false });

test("recruitment wording matches the agreed lines", () => {
  assert.equal(prelaunchMessage("Dallas"), "Pickuply is coming to Dallas. Apply to join our driver network ahead of our launch.");
  assert.equal(generalRecruitmentLine, "Drive with Pickuply. Join our growing driver network.");
});

test("only drivers without a launched market are waiting", () => {
  assert.equal(marketAwaitingLaunch({ ...georgia, requests_open: false }), false);
  assert.equal(marketAwaitingLaunch({ ...launched, driver_approval_authorized: false }), true);
  assert.equal(prelaunchMarketFor([georgia, dallas], [home("ga", "follows_account"), other("tx", "pending")]), null);
  assert.equal(prelaunchMarketFor([georgia, dallas], [home("tx")]), "Dallas");
  assert.equal(prelaunchMarketFor([georgia, { ...dallas, recruitment_open: false }], [home("tx")]), "Dallas");
  assert.equal(prelaunchMarketFor([georgia, dallas], [home("tx", "approved"), other("ga", "pending")]), "Dallas");
  assert.equal(prelaunchMarketFor([georgia, dallas], [home("tx", "approved"), other("ga", "approved")]), null);
  assert.equal(prelaunchMarketFor([georgia, launched], [home("tx")]), null);
  assert.equal(prelaunchMarketFor([], [home("tx")]), null);
  assert.equal(prelaunchMarketFor([georgia], []), null);
});

test("the Drive page uses a campaign for wording only", () => {
  assert.deepEqual(driveCopy([georgia, dallas], "dfw_123"), { prelaunch: "Dallas", recruiting: ["Dallas"] });
  for (const campaign of [undefined, "atl_1", ["dfw_1", "dfw_2"]]) {
    assert.deepEqual(driveCopy([georgia, dallas], campaign), { prelaunch: null, recruiting: ["Dallas"] });
  }
  assert.deepEqual(driveCopy([georgia, { ...dallas, recruitment_open: false }], "dfw_123"), { prelaunch: null, recruiting: [] });
  assert.deepEqual(driveCopy(null, "dfw_123"), { prelaunch: null, recruiting: [] });
  assert.equal(areasAnswer("Atlanta.", []), "Atlanta.");
  assert.match(areasAnswer("Atlanta.", ["Dallas"]), /^Atlanta\. .*Dallas.*not guaranteed/);
  assert.ok(prelaunchFaqs("Dallas").some((item) => item.question === "Which areas?"));
});

test("pre-launch wording never asks a driver to go Online", () => {
  const lines = [
    applicationStatusCopy("pending_review", "Dallas")?.body,
    applicationStatusCopy("active", "Dallas")?.body,
    applicationStatusCopy("approved_new", "Dallas")?.body,
    prelaunchMembershipNote("Dallas", "pending"),
    prelaunchMembershipNote("Dallas", "approved"),
    prelaunchChecklistLine("Dallas"),
    prelaunchPayoutLine("Dallas"),
    ...prelaunchSteps("Dallas").map((step) => step.detail),
  ];
  for (const line of lines) {
    assert.ok(line);
    assert.doesNotMatch(line, /online|ready to drive/i);
  }
  assert.ok(applicationStatusCopy("applied", "Dallas")?.body.includes(noGuaranteeLine));
  assert.equal(applicationStatusCopy("active", "Dallas")?.title, "Approved for Dallas");
  assert.deepEqual(applicationStatusCopy("paused", "Dallas"), applicationStatusCopy("paused"));
  assert.equal(prelaunchMembershipNote("Dallas", "paused"), null);
});

test("commercial insurance is explained only where required", () => {
  assert.equal(commercialInsuranceLine([]), null);
  assert.match(commercialInsuranceLine(["Dallas"]) ?? "", /Dallas.*commercial delivery/);
});

test("alerts for pre-launch drivers are held or reworded", () => {
  const approved = { kind: "driver_approved", title: "You're ready to drive", body: "Switch Online." };
  const job = { kind: "new_job", title: "New job nearby", body: "A job is open." };
  assert.deepEqual(prelaunchAlert(approved, null), { title: approved.title, body: approved.body });
  assert.deepEqual(prelaunchAlert(job, null), { title: job.title, body: job.body });
  assert.equal(prelaunchAlert(job, "Dallas"), null);
  assert.equal(prelaunchAlert(approved, "Dallas")?.title, "You're approved for Dallas");
  assert.equal(prelaunchAlert({ ...job, kind: "payout_setup" }, "Dallas")?.body, prelaunchPayoutLine("Dallas"));
  assert.equal(isJobAvailabilityAlert("admin_followup"), true);
  assert.equal(isJobAvailabilityAlert("cleared_to_start"), false);
  assert.equal(needsPrelaunchCheck("assigned"), false);
  assert.equal(needsPrelaunchCheck(null), false);
  assert.equal(prelaunchLookup({ data: "Dallas", error: null }), "Dallas");
  assert.equal(prelaunchLookup({ data: null, error: null }), null);
  assert.equal(prelaunchLookup({ data: null, error: { code: "PGRST202" } }), null);
  assert.throws(() => prelaunchLookup({ data: null, error: { code: "57014" } }));
});
