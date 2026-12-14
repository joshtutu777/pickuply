import assert from "node:assert/strict";
import test from "node:test";
import { cleanupSql, createCleanupRun, trackCleanupJob } from "./local-payment-cleanup";

const local = { host: "127.0.0.1", port: 54322 };
const existingJob = "a1650000-0000-4000-8000-000000000101";
const createdJob = "c5e50000-0000-4000-8000-000000000001";

test("payment cleanup deletes only the job created by that run", () => {
  const run = createCleanupRun();
  trackCleanupJob(run, createdJob);
  const sql = cleanupSql(run, local);
  assert.match(sql, new RegExp(createdJob));
  assert.equal(sql.includes(existingJob), false);
  assert.equal(sql.includes("po_localshot"), false);
  assert.equal(sql.includes("1329f574-7068-4d02-b13b-8050505b87b1"), false);
  assert.equal(sql.includes("auth.users"), false);
  assert.ok(sql.indexOf("delete from public.job_disputes") < sql.indexOf("delete from public.job_reports"));
  assert.equal(sql.includes("driver_bank_payouts"), false);
});

test("payment cleanup with no created jobs does not delete anything", () => {
  const sql = cleanupSql(createCleanupRun(), local);
  assert.equal(sql.includes("delete from"), false);
});

test("payment cleanup refuses a database that is not the local demo", () => {
  const run = createCleanupRun();
  trackCleanupJob(run, createdJob);
  assert.throws(() => cleanupSql(run, { host: "db.example.com", port: 5432 }), /non-local database/);
  assert.throws(() => cleanupSql(run, { host: "127.0.0.1", port: 54321 }), /non-local database/);
});
