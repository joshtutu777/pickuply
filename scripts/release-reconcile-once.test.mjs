import assert from "node:assert/strict";
import test from "node:test";
import {
  accountedProductionTsconfig,
  approvedSourceSha,
  auditApplicationSource,
  evaluateReconcileOnce,
  historicalDeploymentId,
  historicalMetadataSha,
  rollbackDeploymentId,
} from "./release-reconcile-once.mjs";

const policy = {
  repository: "joshtutu777/pickuply",
  productionBranch: "main",
  productionHost: "pickuplyapp.com",
};
const head = "a".repeat(40);

function ready(patch = {}) {
  return {
    policy,
    status: "",
    branch: "main",
    head,
    mainTip: head,
    mainTipBeforeDeploy: head,
    approved: {
      repository: policy.repository,
      branch: "main",
      sha: approvedSourceSha,
      deploymentId: historicalDeploymentId,
    },
    live: {
      deploymentId: historicalDeploymentId,
      sha: historicalMetadataSha,
      readyState: "READY",
      target: "production",
      aliases: [policy.productionHost],
    },
    aliasDeploymentId: historicalDeploymentId,
    rollback: { deploymentId: rollbackDeploymentId, readyState: "READY" },
    sourceAudit: { ok: true, failures: [] },
    deployments: [{ deploymentId: historicalDeploymentId, sha: historicalMetadataSha, readyState: "READY" }],
    migrationFailures: [],
    migrationsApproved: false,
    checksPassed: true,
    confirmSha: head,
    confirmDeployment: historicalDeploymentId,
    containsMetadata: true,
    containsApproved: true,
    ...patch,
  };
}

test("the one-time reconciliation accepts only the historical production mismatch", () => {
  assert.equal(evaluateReconcileOnce(ready()).ok, true);
  const reused = evaluateReconcileOnce(
    ready({
      live: {
        deploymentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        sha: head,
        readyState: "READY",
        aliases: [policy.productionHost],
      },
    }),
  );
  assert.equal(reused.ok, false);
  assert.ok(reused.failures.some((failure) => failure.includes("one-time reconciliation is closed")));
});

test("the one-time reconciliation refuses a dirty tree, missing rollback, or unexplained application file", () => {
  const dirty = evaluateReconcileOnce(ready({ status: " M app/page.tsx" }));
  assert.ok(dirty.failures.includes("working tree has uncommitted changes"));
  const rollback = evaluateReconcileOnce(ready({ rollback: { deploymentId: rollbackDeploymentId, readyState: "ERROR" } }));
  assert.ok(rollback.failures.includes("rollback deployment is not READY"));
  const source = auditApplicationSource(
    [{ path: "app/page.tsx", sha: "nope", normalizedSha: "nope" }],
    [{ path: "app/page.tsx", sha: "expected" }],
  );
  assert.equal(source.ok, false);
  assert.ok(source.failures.some((failure) => failure.includes("app/page.tsx")));
  const extra = auditApplicationSource(
    [
      { path: "app/page.tsx", sha: "expected", normalizedSha: "expected" },
      { path: "lib/secret.ts", sha: "x", normalizedSha: "x" },
    ],
    [{ path: "app/page.tsx", sha: "expected" }],
  );
  assert.equal(extra.ok, false);
  const approvedTsconfig = '{\n  "exclude": ["node_modules"]\n}\n';
  const uploadedTsconfig = '{\n  "exclude": ["node_modules", "supabase/deferred"]\n}\n';
  assert.equal(accountedProductionTsconfig(uploadedTsconfig, approvedTsconfig), true);
  assert.equal(accountedProductionTsconfig('{\n  "exclude": ["node_modules", "app"]\n}\n', approvedTsconfig), false);
  const tsconfig = auditApplicationSource(
    [{ path: "tsconfig.json", sha: "uploaded", normalizedSha: "uploaded", text: uploadedTsconfig }],
    [{ path: "tsconfig.json", sha: "approved", text: approvedTsconfig }],
  );
  assert.equal(tsconfig.ok, true);
});
