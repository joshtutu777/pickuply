import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { maintenanceMigrationSql } from "./apply-maintenance-migrations.mjs";
import { applyRefusals, marketMigrationSql } from "./apply-market-migrations.mjs";
import { container, isolatedConfig, migrationFiles } from "./isolated-db.mjs";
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

test("the maintenance release runs all six files and their checks in one transaction", () => {
  const sql = maintenanceMigrationSql();
  assert.ok(sql.startsWith("begin;"));
  assert.equal(sql.match(/^commit;$/gm).length, 1);
  const order = [...reviewedMaintenanceMigrations.map((path) => `-- ${path}`), "drivers can still read job_private",
    "existing records changed during the migration", "\ncommit;"].map((text) => sql.indexOf(text));
  assert.ok(order.every((at, index) => at > 0 && (index === 0 || at > order[index - 1])));
  assert.equal(sql.match(/insert into supabase_migrations\.schema_migrations/g).length, 6);
  assert.doesNotMatch(sql, /^rollback;/m);
  const probe = maintenanceProbeSql();
  assert.ok(probe.startsWith("set default_transaction_read_only = on;"));
  assert.match(probe, /a new market is unlocked, open, or authorized/);
});
