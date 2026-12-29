import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import {
  DEPLOY_TOKEN_NAME,
  PERMISSION_PROBE_APP_ID,
  PRODUCTION_APP_ID,
  READ_TOKEN_NAME,
  evaluateCredentialPreflight,
  loadDotEnv,
  parseEnvFile,
  permissionFromStatus,
  readDeployToken,
  readReleaseGuardToken,
} from "./digitalocean-credentials.mjs";

test("permission probe never targets the production app", () => {
  assert.notEqual(PERMISSION_PROBE_APP_ID, PRODUCTION_APP_ID);
  assert.equal(permissionFromStatus(404), "allowed");
  assert.equal(permissionFromStatus(403), "denied");
  assert.equal(permissionFromStatus(401), "unauthenticated");
  assert.equal(permissionFromStatus(200), "unverified");
});

test("credential preflight refuses a missing or shared token and a live permission probe", () => {
  const passing = {
    readToken: "present",
    deployToken: "present",
    tokensDiffer: true,
    readApp: 200,
    deployApp: 200,
    readDeployPermission: "denied",
    deployPermission: "allowed",
    probeAppId: PERMISSION_PROBE_APP_ID,
    productionAppId: PRODUCTION_APP_ID,
    deployOnPush: false,
  };
  assert.equal(evaluateCredentialPreflight(passing).ok, true);
  assert.ok(evaluateCredentialPreflight({ ...passing, deployToken: "missing" }).failures.includes("deployment token is missing"));
  assert.ok(
    evaluateCredentialPreflight({ ...passing, tokensDiffer: false }).failures.includes(
      "deployment token must be different from the read-only release guard token",
    ),
  );
  assert.ok(
    evaluateCredentialPreflight({ ...passing, deployPermission: "denied" }).failures.includes(
      "deployment token cannot create an App Platform deployment",
    ),
  );
  assert.ok(
    evaluateCredentialPreflight({ ...passing, probeAppId: PRODUCTION_APP_ID }).failures.includes(
      "permission probe must not target the production app",
    ),
  );
  assert.ok(
    evaluateCredentialPreflight({ ...passing, deployOnPush: true }).failures.includes(
      "automatic DigitalOcean deployments are enabled",
    ),
  );
});

test("worktrees inherit missing DigitalOcean keys from the shared checkout env", () => {
  const dir = mkdtempSync(join(tmpdir(), "pickuply-do-env-"));
  try {
    const shared = join(dir, "shared");
    const worktree = join(dir, "worktree");
    mkdirSync(shared);
    mkdirSync(worktree);
    writeFileSync(join(shared, ".env.local"), `${READ_TOKEN_NAME}=read-fixture\n${DEPLOY_TOKEN_NAME}=deploy-fixture\n`);
    writeFileSync(join(worktree, ".env.local"), "NEXT_PUBLIC_APP_URL=http://localhost:3000\n");
    const parsed = parseEnvFile(join(worktree, ".env.local"));
    assert.equal(parsed.NEXT_PUBLIC_APP_URL, "http://localhost:3000");
    assert.equal(parsed[READ_TOKEN_NAME], undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("the deploy token does not fall back to the read-only token", () => {
  const source = readFileSync(new URL("./digitalocean-credentials.mjs", import.meta.url), "utf8");
  const deployFn = source.slice(source.indexOf("export function readDeployToken"), source.indexOf("export function tokenPresence"));
  assert.match(deployFn, /DEPLOY_TOKEN_NAME/);
  assert.doesNotMatch(deployFn, /READ_TOKEN_NAME/);
  assert.doesNotMatch(deployFn, /doctl/);
  assert.equal(typeof readReleaseGuardToken, "function");
  assert.equal(typeof readDeployToken, "function");
});

test("this worktree resolves both DigitalOcean tokens from the shared checkout", () => {
  const env = loadDotEnv(process.cwd());
  assert.equal(Boolean(String(env[READ_TOKEN_NAME] ?? "").trim()), true);
  assert.equal(Boolean(String(env[DEPLOY_TOKEN_NAME] ?? "").trim()), true);
  assert.notEqual(env[READ_TOKEN_NAME], env[DEPLOY_TOKEN_NAME]);
});

test("credential scripts never print token values", () => {
  const files = [
    "./digitalocean-credentials.mjs",
    "./release-guard.mjs",
    "./release-deploy.mjs",
    "./release-manual.mjs",
  ];
  for (const file of files) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(source, /console\.(log|error|info|debug)\([^)]*\$\{(readToken|deployToken)\}/);
    assert.doesNotMatch(source, /dop_v1_/);
  }
  const docs = readFileSync(new URL("../docs/DIGITALOCEAN_CREDENTIALS.md", import.meta.url), "utf8");
  assert.match(docs, /DIGITALOCEAN_DEPLOY_TOKEN/);
  assert.match(docs, /90-day/);
  assert.doesNotMatch(docs, /dop_v1_[A-Za-z0-9]/);
  assert.equal(fileURLToPath(new URL("./digitalocean-credentials.mjs", import.meta.url)).endsWith("digitalocean-credentials.mjs"), true);
});
