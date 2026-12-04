import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateDevelopment,
  migrationCollisions,
  missingRegressionTests,
  readApprovedSha,
  readDbPort,
  readLockNext,
  readPackageNext,
} from "./dev-preflight.mjs";

const passing = {
  repository: "joshtutu777/pickuply",
  expectedRepository: "joshtutu777/pickuply",
  checkoutRoot: true,
  baselineSha: "18363c850f566b5eaed81a276b34e94e8854c860",
  headContainsBaseline: true,
  originContainsBaseline: true,
  migrationCollisions: [],
  missingTests: [],
  dbPort: 54322,
  expectedDbPort: 54322,
  packageNext: "16.4.5",
  lockNext: "16.4.5",
  installedNext: "16.4.5",
  branch: "feature/messages",
  head: "abc123",
  porcelain: " M app/admin/messages/page.tsx",
};

test("a feature branch that contains production can continue with uncommitted work", () => {
  const result = evaluateDevelopment(passing);
  assert.equal(result.ok, true);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.warnings, ["working tree has uncommitted changes"]);
});

test("an outdated checkout is refused without changing it", () => {
  const result = evaluateDevelopment({
    ...passing,
    branch: "release/mobile-ux",
    headContainsBaseline: false,
    dbPort: 55122,
    packageNext: "16.4.2",
    lockNext: "16.4.2",
    installedNext: "16.4.2",
    migrationCollisions: ["migration 0155 is used by supabase/migrations/0155_a.sql, supabase/migrations/0155_b.sql"],
  });
  assert.equal(result.ok, false);
  assert.match(result.failures.join("\n"), /does not contain the current production commit/);
  assert.match(result.failures.join("\n"), /port is 55122/);
  assert.match(result.failures.join("\n"), /migration 0155/);
});

test("a missing production baseline blocks the checkout", () => {
  const result = evaluateDevelopment({
    ...passing,
    baselineSha: "",
    baselineError: "production baseline could not be read from origin/main",
    headContainsBaseline: null,
    originContainsBaseline: null,
  });
  assert.equal(result.ok, false);
  assert.match(result.failures.join("\n"), /could not be read from origin\/main/);
});

test("migration numbers, database port, Next versions, and required tests are checked from files", () => {
  assert.deepEqual(
    migrationCollisions([
      "supabase/migrations/0162_remove_payout_wait.sql",
      "supabase/migrations/0163_admin_message_controls.sql",
      "supabase/migrations/0162_other.sql",
    ]),
    ["migration 0162 is used by supabase/migrations/0162_other.sql, supabase/migrations/0162_remove_payout_wait.sql"],
  );
  assert.equal(readDbPort("[db]\nport = 54322\n[db.pooler]\nport = 54329\n"), 54322);
  assert.equal(readDbPort("[db]\nport = 55122\n"), 55122);
  assert.equal(readPackageNext('{"dependencies":{"next":"16.4.5"}}'), "16.4.5");
  assert.equal(readLockNext('{"node_modules/next": {"version": "16.4.5",\n"resolved": "x"}}'), "16.4.5");
  assert.equal(readApprovedSha('{"sha":"18363c850f566b5eaed81a276b34e94e8854c860"}'), "18363c850f566b5eaed81a276b34e94e8854c860");
  assert.deepEqual(missingRegressionTests("node --test lib/auth/access.test.ts", ["lib/auth/access.test.ts"], []), [
    "regression test file is missing: lib/auth/access.test.ts",
  ]);
});
