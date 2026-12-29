import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the deploy command uses the deploy token and keeps owner confirmation", () => {
  const source = readFileSync(new URL("./release-deploy.mjs", import.meta.url), "utf8");
  assert.match(source, /readDeployToken/);
  assert.match(source, /inspectCredentialPreflight/);
  assert.match(source, /--confirm-sha/);
  assert.match(source, /--confirm-deployment/);
  assert.match(source, /force_build: false/);
  assert.doesNotMatch(source, /DIGITALOCEAN_ACCESS_TOKEN/);
  assert.doesNotMatch(source, /readReleaseGuardToken/);
  assert.doesNotMatch(source, /vercel deploy/);
  const credentials = source.indexOf("inspectCredentialPreflight");
  const deploy = source.indexOf("digitalOceanDeploy(token");
  assert.ok(credentials > 0 && deploy > credentials);
});

test("permission preflight probes a nonexistent app and cannot deploy production", () => {
  const source = readFileSync(new URL("./digitalocean-credentials.mjs", import.meta.url), "utf8");
  assert.match(source, /PERMISSION_PROBE_APP_ID = "00000000-0000-4000-8000-000000000000"/);
  assert.match(source, /\/v2\/apps\/\$\{PERMISSION_PROBE_APP_ID\}\/deployments/);
  assert.doesNotMatch(source, /POST", `\/v2\/apps\/\$\{PRODUCTION_APP_ID\}\/deployments`/);
});
