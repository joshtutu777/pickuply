import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const shaPattern = /^[0-9a-f]{40}$/;

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function samePath(left, right) {
  return resolve(left).toLowerCase() === resolve(right).toLowerCase();
}

export function readApprovedSha(text) {
  try {
    const value = JSON.parse(text);
    return shaPattern.test(value.sha ?? "") ? value.sha : null;
  } catch {
    return null;
  }
}

export function commitContains(cwd, ancestor, descendant) {
  if (!shaPattern.test(ancestor ?? "") || !descendant) return null;
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], { cwd, stdio: "ignore" });
    return true;
  } catch (error) {
    if (error && error.status === 1) return false;
    return null;
  }
}

export function readDbPort(toml) {
  let section = "";
  for (const line of String(toml ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    const header = trimmed.match(/^\[([^\]]+)\]$/);
    if (header) {
      section = header[1];
      continue;
    }
    if (section !== "db") continue;
    const port = trimmed.match(/^port\s*=\s*(\d+)\s*(?:#.*)?$/);
    if (port) return Number(port[1]);
  }
  return null;
}

export function migrationCollisions(paths) {
  const groups = new Map();
  for (const path of paths) {
    const normalized = String(path).replaceAll("\\", "/");
    const match = normalized.match(/(?:^|\/)supabase\/migrations\/(\d{4})_[^/]+\.sql$/);
    if (!match) continue;
    const list = groups.get(match[1]) ?? [];
    list.push(normalized);
    groups.set(match[1], list);
  }
  return [...groups.entries()]
    .filter(([, files]) => files.length > 1)
    .map(([number, files]) => `migration ${number} is used by ${files.sort().join(", ")}`);
}

export function readPackageNext(packageJson) {
  try {
    const value = JSON.parse(packageJson);
    return typeof value.dependencies?.next === "string" ? value.dependencies.next : null;
  } catch {
    return null;
  }
}

export function readInstalledNext(packageJson) {
  try {
    const value = JSON.parse(packageJson);
    return typeof value.version === "string" ? value.version : null;
  } catch {
    return null;
  }
}

export function readLockNext(lockText) {
  const match = String(lockText ?? "").match(/"node_modules\/next":\s*\{\s*"version":\s*"([^"]+)"/);
  return match?.[1] ?? null;
}

export function missingRegressionTests(unitScript, requiredTests, existingFiles) {
  const failures = [];
  const present = new Set(existingFiles);
  for (const file of requiredTests ?? []) {
    if (!String(unitScript ?? "").includes(file)) failures.push(`unit suite does not run ${file}`);
    else if (!present.has(file)) failures.push(`regression test file is missing: ${file}`);
  }
  return failures;
}

export function evaluateDevelopment(input) {
  const failures = [];
  const warnings = [];
  if (!input.repository || input.repository !== input.expectedRepository) {
    failures.push(`repository is ${input.repository ?? "unknown"}, expected ${input.expectedRepository}`);
  }
  if (input.checkoutRoot !== true) failures.push("working directory is not the checkout root");
  if (input.baselineError) failures.push(input.baselineError);
  else if (input.headContainsBaseline !== true) {
    failures.push("working checkout does not contain the current production commit");
  }
  if (input.originContainsBaseline === false) {
    failures.push("origin/main does not contain the recorded production commit");
  }
  if (input.originContainsBaseline == null && !input.baselineError) {
    failures.push("production baseline could not be verified");
  }
  failures.push(...(input.migrationCollisions ?? []));
  failures.push(...(input.missingTests ?? []));
  if (input.dbPort == null) failures.push("local database port could not be read");
  else if (input.dbPort !== input.expectedDbPort) {
    failures.push(`local database port is ${input.dbPort}, expected ${input.expectedDbPort}`);
  }
  if (!input.packageNext || !input.lockNext || input.packageNext !== input.lockNext) {
    failures.push("package.json Next.js version does not match the lockfile");
  }
  if (!input.installedNext) failures.push("installed Next.js version could not be verified");
  else if (input.installedNext !== input.lockNext) {
    failures.push(`installed Next.js ${input.installedNext} does not match lockfile ${input.lockNext}`);
  }
  const changes = String(input.porcelain ?? "").trim();
  if (changes) warnings.push("working tree has uncommitted changes");
  return {
    ok: failures.length === 0,
    failures,
    warnings,
    branch: input.branch ?? "",
    head: input.head ?? "",
    baselineSha: input.baselineSha ?? "",
  };
}

function repositoryName(remoteUrl) {
  const match = String(remoteUrl ?? "").match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/);
  return match ? `${match[1]}/${match[2]}` : null;
}

function migrationPaths(cwd) {
  let tracked = "";
  try {
    tracked = git(cwd, ["ls-files", "supabase/migrations"]);
  } catch {
    tracked = "";
  }
  let status = "";
  try {
    status = git(cwd, ["status", "--porcelain", "--", "supabase/migrations"]);
  } catch {
    status = "";
  }
  const paths = tracked.split(/\r?\n/).filter(Boolean);
  for (const line of status.split(/\r?\n/)) {
    const path = line.slice(3).trim().replaceAll("\\", "/");
    if (path.startsWith("supabase/migrations/") && path.endsWith(".sql") && !paths.includes(path)) paths.push(path);
  }
  return paths;
}

export function inspectCheckout(cwd, policy) {
  const root = resolve(cwd);
  let toplevel = "";
  let remoteUrl = "";
  let branch = "";
  let head = "";
  let porcelain = "";
  try {
    toplevel = git(root, ["rev-parse", "--show-toplevel"]).trim();
    remoteUrl = git(root, ["remote", "get-url", "origin"]).trim();
    branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
    head = git(root, ["rev-parse", "HEAD"]).trim();
    porcelain = git(root, ["status", "--porcelain"]);
  } catch {
    return evaluateDevelopment({
      expectedRepository: policy.repository,
      baselineError: "checkout git metadata could not be read",
      checkoutRoot: false,
      expectedDbPort: policy.localDbPort,
    });
  }

  let baselineSha = null;
  let baselineError = null;
  try {
    const recorded = git(root, ["show", "origin/main:scripts/approved-release.json"]);
    baselineSha = readApprovedSha(recorded);
    if (!baselineSha) baselineError = "production baseline record on origin/main is missing";
  } catch {
    baselineError = "production baseline could not be read from origin/main";
  }

  let packageNext = null;
  let lockNext = null;
  let installedNext = null;
  let unitScript = "";
  let dbPort = null;
  try {
    const packageJson = readFileSync(resolve(root, "package.json"), "utf8");
    packageNext = readPackageNext(packageJson);
    unitScript = JSON.parse(packageJson).scripts?.["test:unit"] ?? "";
    lockNext = readLockNext(readFileSync(resolve(root, "package-lock.json"), "utf8"));
    dbPort = readDbPort(readFileSync(resolve(root, "supabase/config.toml"), "utf8"));
  } catch {
    baselineError = baselineError ?? "checkout dependency or database configuration could not be read";
  }
  const installedPath = resolve(root, "node_modules/next/package.json");
  if (existsSync(installedPath)) installedNext = readInstalledNext(readFileSync(installedPath, "utf8"));

  const required = policy.regressionTests ?? [];
  const existingFiles = required.filter((file) => existsSync(resolve(root, file)));
  return evaluateDevelopment({
    repository: repositoryName(remoteUrl),
    expectedRepository: policy.repository,
    checkoutRoot: samePath(toplevel, root),
    branch,
    head,
    porcelain,
    baselineSha,
    baselineError,
    headContainsBaseline: baselineSha ? commitContains(root, baselineSha, "HEAD") : null,
    originContainsBaseline: baselineSha ? commitContains(root, baselineSha, "origin/main") : null,
    migrationCollisions: migrationCollisions(migrationPaths(root)),
    missingTests: missingRegressionTests(unitScript, required, existingFiles),
    dbPort,
    expectedDbPort: policy.localDbPort,
    packageNext,
    lockNext,
    installedNext,
  });
}

function printResult(result) {
  if (result.baselineSha) console.log(`production baseline ${result.baselineSha}`);
  if (result.branch || result.head) console.log(`checkout ${result.branch} ${result.head}`);
  for (const warning of result.warnings ?? []) console.log(`warning: ${warning}`);
  for (const failure of result.failures) console.error(`preflight refused: ${failure}`);
  if (result.ok) console.log("preflight ok");
}

async function main() {
  const cwdFlag = process.argv.indexOf("--cwd");
  const cwd = cwdFlag > 0 ? resolve(process.argv[cwdFlag + 1] ?? "") : process.cwd();
  const { loadReleasePolicy } = await import("./release-guard.mjs");
  const result = inspectCheckout(cwd, loadReleasePolicy());
  printResult(result);
  if (!result.ok) process.exit(1);
}

const entry = process.argv[1]?.replaceAll("\\", "/");
if (entry?.endsWith("/scripts/dev-preflight.mjs")) {
  main().catch((error) => {
    console.error(`preflight refused: ${error instanceof Error ? error.message : "development check failed"}`);
    process.exit(1);
  });
}

export const preflightDir = dirname(fileURLToPath(import.meta.url));
