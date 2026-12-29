import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const READ_TOKEN_NAME = "DIGITALOCEAN_ACCESS_TOKEN";
export const DEPLOY_TOKEN_NAME = "DIGITALOCEAN_DEPLOY_TOKEN";
export const PRODUCTION_APP_ID = "89598ad1-65d8-47cf-8ace-3950e4ba3434";
export const PERMISSION_PROBE_APP_ID = "00000000-0000-4000-8000-000000000000";

const appPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function parseEnvFile(path) {
  const values = {};
  if (!path || !existsSync(path)) return values;
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const split = line.indexOf("=");
    if (split < 1) continue;
    values[line.slice(0, split).trim()] = line.slice(split + 1).trim().replace(/^["']|["']$/g, "");
  }
  return values;
}

export function sharedCheckoutRoot(cwd) {
  try {
    const common = git(cwd, ["rev-parse", "--git-common-dir"]).trim();
    return dirname(resolve(cwd, common));
  } catch {
    return null;
  }
}

export function credentialStorePath() {
  return join(homedir(), ".pickuply", "digitalocean.env");
}

export function envFileCandidates(cwd) {
  const paths = [];
  const shared = sharedCheckoutRoot(cwd);
  if (shared) paths.push(join(shared, ".env.local"));
  paths.push(join(cwd, ".env.local"));
  paths.push(credentialStorePath());
  const seen = new Set();
  return paths.filter((path) => {
    const key = resolve(path).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function loadDotEnv(cwd) {
  const merged = {};
  const shared = sharedCheckoutRoot(cwd);
  if (shared) Object.assign(merged, parseEnvFile(join(shared, ".env.local")));
  Object.assign(merged, parseEnvFile(join(cwd, ".env.local")));
  const store = parseEnvFile(credentialStorePath());
  for (const name of [READ_TOKEN_NAME, DEPLOY_TOKEN_NAME]) {
    if (!String(merged[name] ?? "").trim() && String(store[name] ?? "").trim()) {
      merged[name] = store[name];
    }
  }
  return merged;
}

function firstToken(values) {
  for (const value of values) {
    const token = String(value ?? "").trim();
    if (token) return token;
  }
  return "";
}

function doctlReadToken() {
  const paths = [
    join(process.env.APPDATA || "", "doctl", "config.yaml"),
    join(process.env.USERPROFILE || process.env.HOME || "", ".config", "doctl", "config.yaml"),
  ];
  for (const path of paths) {
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    const current = (text.match(/^context:\s*(\S+)/m) || [])[1] || "default";
    const tokens = {};
    const top = (text.match(/^access-token:\s*(\S+)\s*$/m) || [])[1];
    if (top) tokens.default = top;
    const authBlock = text.split(/^auth-contexts:\s*$/m)[1] || "";
    for (const line of authBlock.split(/\r?\n/)) {
      if (/^[A-Za-z0-9_-]+:/.test(line) && !/^\s/.test(line)) break;
      const match = line.match(/^\s+([A-Za-z0-9_-]+):\s*(\S+)\s*$/);
      if (match) tokens[match[1]] = match[2];
    }
    const token = tokens[current] || tokens.default || "";
    if (token) return token;
  }
  return "";
}

export function readReleaseGuardToken(cwd = process.cwd(), env = process.env) {
  const files = loadDotEnv(cwd);
  return firstToken([env[READ_TOKEN_NAME], files[READ_TOKEN_NAME], doctlReadToken()]);
}

export function readDeployToken(cwd = process.cwd(), env = process.env) {
  const files = loadDotEnv(cwd);
  return firstToken([env[DEPLOY_TOKEN_NAME], files[DEPLOY_TOKEN_NAME]]);
}

export function tokenPresence(token) {
  return String(token ?? "").trim() ? "present" : "missing";
}

export function permissionFromStatus(status) {
  if (status === 404) return "allowed";
  if (status === 403) return "denied";
  if (status === 401) return "unauthenticated";
  return "unverified";
}

export function evaluateCredentialPreflight(input) {
  const failures = [];
  if (input.readToken !== "present") failures.push("read-only release guard token is missing");
  if (input.deployToken !== "present") failures.push("deployment token is missing");
  if (input.tokensDiffer !== true) failures.push("deployment token must be different from the read-only release guard token");
  if (input.readApp !== 200) failures.push("read-only release guard token cannot read the production app");
  if (input.readDeployPermission !== "denied") {
    failures.push("read-only release guard token must not be able to create a deployment");
  }
  if (input.deployApp !== 200) failures.push("deployment token cannot read the production app");
  if (input.deployPermission !== "allowed") {
    failures.push("deployment token cannot create an App Platform deployment");
  }
  if (input.probeAppId !== PERMISSION_PROBE_APP_ID) {
    failures.push("permission probe used an unsafe app id");
  }
  if (input.probeAppId === PRODUCTION_APP_ID || input.probeAppId === input.productionAppId) {
    failures.push("permission probe must not target the production app");
  }
  if (input.deployOnPush === true) failures.push("automatic DigitalOcean deployments are enabled");
  if (input.deployOnPush !== false && input.deployOnPush !== true) {
    failures.push("automatic DigitalOcean deployment setting could not be verified");
  }
  return { ok: failures.length === 0, failures };
}

async function digitalOceanRequest(token, method, path, body) {
  if (!token) return { status: 0, json: null };
  const response = await fetch(`https://api.digitalocean.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, json };
}

export async function probeAppRead(token, appId = PRODUCTION_APP_ID) {
  if (!appPattern.test(appId ?? "")) throw new Error("unsafe app");
  return digitalOceanRequest(token, "GET", `/v2/apps/${appId}`);
}

export async function probeDeployPermission(token) {
  if (PERMISSION_PROBE_APP_ID === PRODUCTION_APP_ID) {
    throw new Error("permission probe app id matches production");
  }
  return digitalOceanRequest(token, "POST", `/v2/apps/${PERMISSION_PROBE_APP_ID}/deployments`, {
    force_build: false,
  });
}

export function deployOnPushFromApp(app) {
  const services = Array.isArray(app?.spec?.services) ? app.spec.services : [];
  if (services.length === 0) return null;
  return services.some((service) => service?.github?.deploy_on_push === true);
}

export async function inspectCredentialPreflight(cwd = process.cwd(), productionAppId = PRODUCTION_APP_ID) {
  const readToken = readReleaseGuardToken(cwd);
  const deployToken = readDeployToken(cwd);
  const readApp = readToken ? await probeAppRead(readToken, productionAppId) : { status: 0, json: null };
  const deployApp = deployToken ? await probeAppRead(deployToken, productionAppId) : { status: 0, json: null };
  const readDeploy = readToken ? await probeDeployPermission(readToken) : { status: 0 };
  const deployDeploy = deployToken ? await probeDeployPermission(deployToken) : { status: 0 };
  const deployOnPush = deployOnPushFromApp(deployApp.json?.app ?? readApp.json?.app ?? null);
  const result = evaluateCredentialPreflight({
    readToken: tokenPresence(readToken),
    deployToken: tokenPresence(deployToken),
    tokensDiffer: Boolean(readToken && deployToken && readToken !== deployToken),
    readApp: readApp.status,
    deployApp: deployApp.status,
    readDeployPermission: permissionFromStatus(readDeploy.status),
    deployPermission: permissionFromStatus(deployDeploy.status),
    probeAppId: PERMISSION_PROBE_APP_ID,
    productionAppId,
    deployOnPush,
  });
  return {
    ...result,
    readToken: tokenPresence(readToken),
    deployToken: tokenPresence(deployToken),
    deployOnPush,
  };
}

function printPreflight(result) {
  console.log(`read token: ${result.readToken}`);
  console.log(`deploy token: ${result.deployToken}`);
  console.log(`automatic deploys: ${result.deployOnPush === false ? "disabled" : result.deployOnPush === true ? "enabled" : "unverified"}`);
  for (const failure of result.failures) console.error(`credential preflight refused: ${failure}`);
  if (result.ok) console.log("credential preflight ok");
}

async function main() {
  const result = await inspectCredentialPreflight(process.cwd());
  printPreflight(result);
  if (!result.ok) process.exit(1);
}

const entry = process.argv[1]?.replaceAll("\\", "/");
if (entry?.endsWith("/scripts/digitalocean-credentials.mjs")) {
  main().catch(() => {
    console.error("credential preflight refused: credential check failed");
    process.exit(1);
  });
}

export const credentialsDir = dirname(fileURLToPath(import.meta.url));
