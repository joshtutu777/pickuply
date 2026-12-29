import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  jobRecordAccess,
  loadDriverEvidence,
  loadDriverJobDetails,
  loadDriverJobs,
  loadDriverTimeline,
  loadDriverTip,
  mergeSupportJobs,
  withUnit,
} from "./contact-access";

const job = { customer_id: "customer", assigned_driver_id: "driver" };
const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");

function client(data: unknown, error: unknown = null) {
  const calls: unknown[] = [];
  return {
    calls,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push([fn, args]);
      return { data, error };
    },
  };
}

test("only the owner and an admin get the full job record", () => {
  assert.equal(jobRecordAccess({ userId: "customer", isAdmin: false }, job), "full");
  assert.equal(jobRecordAccess({ userId: "admin", isAdmin: true }, job), "full");
  assert.equal(jobRecordAccess({ userId: "driver", isAdmin: false }, job), "driver");
  assert.equal(jobRecordAccess({ userId: "other-driver", isAdmin: false }, job), "none");
  assert.equal(jobRecordAccess({ userId: "other-customer", isAdmin: false }, job), "none");
  assert.equal(jobRecordAccess(null, job), "none");
  assert.equal(jobRecordAccess({ userId: "", isAdmin: false }, { customer_id: "", assigned_driver_id: "" }), "none");
  assert.equal(jobRecordAccess({ userId: "x", isAdmin: false }, { customer_id: null, assigned_driver_id: null }), "none");
});

test("driver details drop any contact field", async () => {
  const db = client([{ pickup_address: "1 Main St", access_notes: "Side door", customer_phone: "+14045551212", customer_email: "a@example.com" }]);
  const { details, failed } = await loadDriverJobDetails(db, "job-1");
  assert.deepEqual(db.calls, [["driver_job_details", { target_job: "job-1" }]]);
  assert.equal(failed, false);
  assert.equal(details?.pickup_address, "1 Main St");
  assert.equal(details?.access_notes, "Side door");
  assert.doesNotMatch(JSON.stringify(details), /phone|email|5551212|example\.com/);
});

test("expired, denied, and failed lookups return no details", async () => {
  assert.deepEqual(await loadDriverJobDetails(client([]), "job-1"), { details: null, failed: false });
  assert.deepEqual(await loadDriverJobDetails(client(null, { message: "denied" }), "job-1"), { details: null, failed: true });
});

test("the driver timeline carries no event payload", async () => {
  const events = await loadDriverTimeline(client([{ type: "status", created_at: "t", to_status: "assigned", data: { x: 1 } }]), "job-1");
  assert.deepEqual(events, [{ type: "status", createdAt: "t", toStatus: "assigned" }]);
  assert.equal(withUnit("1 Main St", "4B"), "1 Main St (Unit 4B)");
  assert.equal(withUnit("1 Main St", null), "1 Main St");
});

const privateFields = {
  customer_id: "secret-customer",
  description: "secret",
  notes: "secret",
  admin_note: "secret",
  store_order_number: "secret",
  stripe_payment_intent_id: "secret",
  stripe_charge_id: "secret",
  storage_path: "secret",
  note: "secret",
};

test("driver job, tip, and evidence records drop private fields", async () => {
  const db = client([{ id: "job-1", service: "delivery", status: "completed", driver_pay_cents: 4250, access_open: false, ...privateFields }]);
  const { jobs } = await loadDriverJobs(db, "job-1");
  assert.deepEqual(db.calls, [["driver_jobs", { target_job: "job-1" }]]);
  assert.equal(jobs[0].driver_pay_cents, 4250);
  assert.equal(jobs[0].access_open, false);
  const tip = await loadDriverTip(client([{ amount_cents: 500, status: "succeeded", paid_at: "t", refunded_cents: 0, ...privateFields }]), "job-1");
  assert.equal(tip?.amount_cents, 500);
  const evidence = await loadDriverEvidence(client([{ id: "p", stage: "pickup", recorded_at: "t", ...privateFields }]), "job-1");
  assert.deepEqual(evidence, [{ id: "p", stage: "pickup", recordedAt: "t" }]);
  assert.doesNotMatch(JSON.stringify({ jobs, tip, evidence }), /secret/);
  assert.equal(await loadDriverTip(client([]), "job-1"), null);
  assert.deepEqual(await loadDriverJobs(client(null, { message: "down" })), { jobs: [], failed: true });
  assert.equal((await loadDriverJobs(client([{ id: "x" }]))).jobs[0].access_open, false);
});

test("support lists combine customer and driver jobs, newest first", async () => {
  const own = { id: "a", service: "delivery", status: "open", pickup_area: "Duluth", updated_at: "2026-12-01T00:00:00Z" };
  const { jobs } = await loadDriverJobs(client([{ ...own, id: "b", updated_at: "2026-12-02T00:00:00Z" }]));
  assert.deepEqual(mergeSupportJobs([own], jobs).map((item) => item.id), ["b", "a"]);
  assert.deepEqual(mergeSupportJobs(null, jobs, 1).map((item) => item.id), ["b"]);
});

test("driver screens do not read the jobs or tips tables", () => {
  for (const file of ["app/driver/page.tsx", "app/driver/jobs/page.tsx", "app/driver/jobs/[id]/page.tsx", "app/driver/jobs/actions.ts"]) {
    assert.doesNotMatch(read(file), /from\(["'](jobs|job_tips)["']\)/, file);
  }
  for (const file of ["app/help/page.tsx", "app/contact/page.tsx"]) {
    assert.match(read(file), /loadDriverJobs\(supabase\)/, file);
    assert.doesNotMatch(read(file), /assigned_driver_id\.eq/, file);
  }
});

test("access is decided before private fields are read", () => {
  const source = read("lib/data/job-queries.ts");
  const check = source.indexOf("jobRecordAccess({");
  assert.ok(check > 0 && check < source.indexOf('.from("job_private")'));
  assert.match(read("app/jobs/[id]/page.tsx"), /loaded\.assignedDriver/);
});

test("only the guarded loader and the receipt sender read job_private", () => {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(path.join(process.cwd(), dir))) {
      const file = `${dir}/${name}`;
      if (statSync(path.join(process.cwd(), file)).isDirectory()) walk(file);
      else if (/\.tsx?$/.test(name) && !name.includes(".test.") && /from\(["']job_private["']\)|job_private\s*\(/.test(read(file))) found.push(file);
    }
  };
  for (const dir of ["app", "components", "lib"]) walk(dir);
  assert.deepEqual(found.sort(), ["lib/data/job-queries.ts", "lib/payments/capture.ts"]);
});
