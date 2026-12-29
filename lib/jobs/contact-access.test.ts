import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { jobRecordAccess, loadDriverJobDetails, loadDriverTimeline, withUnit } from "./contact-access";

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
