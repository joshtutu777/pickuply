import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { liftHoldSql, liftRefusals, maintenanceMigrationSql } from "./apply-maintenance-migrations.mjs";
import { applyRefusals, marketMigrationSql } from "./apply-market-migrations.mjs";
import { container, isolatedConfig, migrationFiles } from "./isolated-db.mjs";
import { applyRecoveryEdits, editedPaths, previousApp, privacyPaths, restoredPaths } from "./prepare-maintenance-recovery.mjs";
import { maintenanceProbeSql, multiMarketProbeSql, reviewedMaintenanceMigrations, reviewedMultiMarketMigrations } from "./release-guard.mjs";

test("the isolated database uses its own project and ports", () => {
  const config = isolatedConfig(readFileSync(new URL("../supabase/config.toml", import.meta.url), "utf8"));
  assert.notEqual(container, "supabase_db_pickuply");
  assert.match(config, /^project_id = "pickuply-markets"$/m);
  assert.equal(/^\w*port = 543\d\d/m.test(config), false);
  assert.deepEqual(migrationFiles(["0189_b.sql", "0184_a.sql", "0185_c.sql", "notes.txt"]), ["0185_c.sql", "0189_b.sql"]);
  assert.deepEqual(migrationFiles(["0185_c.sql", "0189_b.sql"], "0186"), ["0185_c.sql"]);
});

test("the hosted migration runs all five files, their history, and the checks in one transaction", () => {
  const sql = marketMigrationSql();
  assert.ok(sql.startsWith("begin;"));
  assert.equal(sql.match(/^commit;$/gm).length, 1);
  const order = [...reviewedMultiMarketMigrations.map((path) => `-- ${path}`), "a Dallas activation flag is on", "\ncommit;"]
    .map((text) => sql.indexOf(text));
  assert.ok(order.every((at, index) => at > 0 && (index === 0 || at > order[index - 1])));
  assert.equal(sql.match(/insert into supabase_migrations\.schema_migrations/g).length, 5);
  assert.doesNotMatch(sql, /^rollback;/m);
});

test("the hosted migration needs the confirmed tip of a clean main", () => {
  const sha = "a".repeat(40);
  const good = { confirmSha: sha, head: sha, mainTip: sha, status: "", branch: "main", policy: { productionBranch: "main" } };
  assert.deepEqual(applyRefusals(good), []);
  for (const patch of [{ confirmSha: "" }, { confirmSha: "aaaaaaa" }, { mainTip: "b".repeat(40) }, { status: " M x" }, { branch: "feat/multi-market" }]) {
    assert.equal(applyRefusals({ ...good, ...patch }).length, 1);
  }
});

test("the release guard probe is read-only and requires Dallas to be locked", () => {
  const sql = multiMarketProbeSql();
  assert.ok(sql.startsWith("set default_transaction_read_only = on;"));
  assert.match(sql, /begin transaction read only;/);
  assert.match(sql, /a new market is unlocked or open/);
  assert.match(sql, /Georgia activation flags are not all on/);
});

test("the maintenance release runs all ten files and their checks in one transaction", () => {
  const sql = maintenanceMigrationSql();
  assert.ok(sql.startsWith("begin;"));
  assert.equal(sql.match(/^commit;$/gm).length, 1);
  const order = ["a real booking is active", ...reviewedMaintenanceMigrations.map((path) => `-- ${path}`), "drivers can still read job_private",
    "existing records changed during the migration", "create trigger jobs_release_assignment_hold", "\ncommit;"].map((text) => sql.indexOf(text));
  assert.ok(order.every((at, index) => at > 0 && (index === 0 || at > order[index - 1])));
  assert.equal(sql.match(/insert into supabase_migrations\.schema_migrations/g).length, 10);
  assert.doesNotMatch(sql, /^rollback;/m);
  const probe = maintenanceProbeSql();
  assert.ok(probe.startsWith("set default_transaction_read_only = on;"));
  assert.match(probe, /a new market is unlocked, open, or authorized/);
});

test("the assignment hold ends only when this compatible commit is live", () => {
  const sha = "a".repeat(40);
  const ready = { confirmSha: sha, head: sha, liveSha: sha, status: "", appIsCompatible: true };
  assert.deepEqual(liftRefusals(ready), []);
  assert.equal(liftRefusals({ ...ready, confirmSha: "a".repeat(7) }).length, 1);
  assert.equal(liftRefusals({ ...ready, liveSha: "b".repeat(40) }).length, 1);
  assert.equal(liftRefusals({ ...ready, liveSha: undefined }).length, 1);
  assert.equal(liftRefusals({ ...ready, status: " M app/page.tsx" }).length, 1);
  assert.equal(liftRefusals({ ...ready, appIsCompatible: false }).length, 1);
  const page = readFileSync(new URL("../app/driver/jobs/[id]/page.tsx", import.meta.url), "utf8");
  assert.ok(page.includes("loadDriverJobs(") && page.includes("loadDriverJobDetails("));
  assert.doesNotMatch(liftHoldSql(), /policy|schema_migrations/);
});

test("the recovery app keeps the privacy changes and leaves the schema alone", () => {
  assert.deepEqual(restoredPaths, ["app", "components", "lib", "package.json"]);
  for (const path of privacyPaths) readFileSync(new URL(`../${path}`, import.meta.url));
  // The reconciliation command survives recovery, so its import must survive too.
  assert.match(readFileSync(new URL("./reconcile-sms-opt-outs.ts", import.meta.url), "utf8"), /"\.\.\/lib\/sms\/reconcile"/);
  assert.ok(privacyPaths.includes("lib/sms/reconcile.ts"));
  const show = (path) => execFileSync("git", ["show", `${previousApp}:${path}`], { encoding: "utf8" });
  for (const path of editedPaths) applyRecoveryEdits(path, show(path));
  assert.doesNotMatch(applyRecoveryEdits("app/driver/page.tsx", show("app/driver/page.tsx")), /from\("jobs"\)/);
});
