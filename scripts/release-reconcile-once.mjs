import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkBranch,
  checkClean,
  commitContains,
  compareMigrations,
  databaseChangesAllowed,
  git,
  loadApprovedRelease,
  loadDotEnv,
  loadProductionDeployments,
  loadProductionRecord,
  loadReleasePolicy,
  readBookingConversionApplied,
  readCommit,
  readReliableTripMilesApplied,
  runFullChecks,
  vercelBin,
} from "./release-guard.mjs";
import {
  acquireReleaseLock,
  defaultReleaseLockPath,
  readReleaseLock,
  releaseLockMessage,
  releaseReleaseLock,
} from "./release-manual.mjs";
import {
  buildDeploymentReport,
  deploymentTarget,
  nextApprovedRecord,
} from "./release-deploy-report.mjs";

const shaPattern = /^[0-9a-f]{40}$/;

export const historicalDeploymentId = "dpl_AcProMutAiuUppRbyBc2iZVBs8jB";
export const historicalMetadataSha = "ba8edbd73a82be108d7814a2423ffed76a17d414";
export const approvedSourceSha = "5ef222e893efee4adfdf1f1d1c82767d9e91374e";
export const rollbackDeploymentId = "dpl_BsGCTPR3DUTKZMXss3AKrvq2WXb3";

const applicationPattern = /^(app|components|lib|public)\//;
const runtimeConfig = new Set(["package.json", "package-lock.json", "next.config.ts", "next.config.mjs", "next.config.js", "vercel.json", "tsconfig.json", "proxy.ts", "middleware.ts"]);

export function isApplicationPath(path) {
  const normalized = String(path ?? "").replaceAll("\\", "/");
  if (normalized.startsWith("lib/test/")) return false;
  return applicationPattern.test(normalized) || runtimeConfig.has(normalized);
}

export function evaluateReconcileOnce(input) {
  const failures = [
    ...checkClean(input.status),
    ...checkBranch(input.branch, input.policy),
  ];
  const head = input.head ?? "";
  if (!shaPattern.test(head)) failures.push("release commit is not a full commit id");
  if (input.mainTip !== head) failures.push("checkout is not the current main tip");
  if (input.mainTipBeforeDeploy !== head) failures.push("origin/main changed before deployment");
  if (input.approved?.sha !== approvedSourceSha || input.approved?.deploymentId !== historicalDeploymentId) {
    failures.push("approved release record is not the historical production source");
  }
  if (input.containsMetadata !== true) failures.push("approved source does not contain the upload metadata commit");
  if (input.containsApproved !== true) failures.push("release commit does not contain the approved production source");
  const live = input.live;
  if (!live) failures.push("production deployment could not be verified");
  else {
    if (live.deploymentId !== historicalDeploymentId) {
      failures.push("one-time reconciliation is closed because production is no longer the historical deployment");
    }
    if (live.sha !== historicalMetadataSha) {
      failures.push("one-time reconciliation is closed because production metadata is no longer the historical upload SHA");
    }
    if (live.readyState !== "READY") failures.push("production deployment is not READY");
    if (!(live.aliases ?? []).includes(input.policy.productionHost)) {
      failures.push(`deployment is not serving ${input.policy.productionHost}`);
    }
    if (live.sha === head) failures.push("requested commit is already serving production");
  }
  if (input.aliasDeploymentId !== historicalDeploymentId) {
    failures.push("pickuplyapp.com is not assigned to the historical production deployment");
  }
  if (input.rollback?.deploymentId !== rollbackDeploymentId || input.rollback?.readyState !== "READY") {
    failures.push("rollback deployment is not READY");
  }
  if (input.sourceAudit?.ok !== true) {
    failures.push(...(input.sourceAudit?.failures ?? ["production application source could not be verified"]));
  }
  if (!Array.isArray(input.deployments)) failures.push("production deployment list could not be verified");
  else {
    const unfinished = input.deployments.some((item) => {
      const state = item?.readyState ?? "";
      return state !== "READY" && state !== "ERROR" && state !== "CANCELED";
    });
    const sameCommit = input.deployments.some((item) => item?.sha && item.sha === head);
    if (unfinished) failures.push("a production deployment is still in progress");
    if (sameCommit) failures.push("a deployment for the requested commit already exists");
  }
  if (!Array.isArray(input.migrationFailures)) failures.push("production migration history could not be read");
  else failures.push(...input.migrationFailures);
  if (input.migrationsApproved === true || databaseChangesAllowed()) {
    failures.push("RELEASE_MIGRATIONS does not authorize production database changes");
  }
  if (input.checksPassed !== true) failures.push("tests, typecheck, or production build failed");
  if (!input.confirmSha) failures.push("owner confirmation is missing");
  else if (input.confirmSha !== head) failures.push("owner confirmation does not match the commit");
  if (!input.confirmDeployment) failures.push("owner confirmation is missing the production deployment");
  else if (input.confirmDeployment !== historicalDeploymentId) {
    failures.push("owner confirmation does not match the production deployment");
  }
  return { ok: failures.length === 0, failures };
}

const approvedTsconfigExclude = '"exclude": ["node_modules"]';
const uploadedTsconfigExclude = '"exclude": ["node_modules", "supabase/deferred"]';

export function accountedProductionTsconfig(deployedText, approvedText) {
  const approved = String(approvedText ?? "").replace(/\r\n/g, "\n");
  const deployed = String(deployedText ?? "").replace(/\r\n/g, "\n");
  if (!approved.includes(approvedTsconfigExclude) || approved.includes("supabase/deferred")) return false;
  return deployed === approved.replace(approvedTsconfigExclude, uploadedTsconfigExclude);
}

export function auditApplicationSource(deployedFiles, approvedFiles) {
  const failures = [];
  const approved = new Map((approvedFiles ?? []).map((file) => [file.path, file]));
  for (const file of deployedFiles ?? []) {
    if (!isApplicationPath(file.path)) continue;
    const expected = approved.get(file.path);
    if (!expected) {
      failures.push(`production application file is not in the approved source: ${file.path}`);
      continue;
    }
    const hashMatch = file.sha === expected.sha || file.crlfSha === expected.sha || file.normalizedSha === expected.sha;
    const tsconfigMatch =
      file.path === "tsconfig.json" && accountedProductionTsconfig(file.text, expected.text);
    if (!hashMatch && !tsconfigMatch) {
      failures.push(`production application file does not match the approved source: ${file.path}`);
    }
  }
  for (const path of approved.keys()) {
    if (!isApplicationPath(path)) continue;
    if (!(deployedFiles ?? []).some((file) => file.path === path)) {
      failures.push(`approved application file is missing from production: ${path}`);
    }
  }
  return { ok: failures.length === 0, failures };
}

function option(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) return "";
  return value;
}

function refuse(failures) {
  for (const failure of failures) console.error(`release refused: ${failure}`);
  console.error("This command did not deploy, roll back, or edit the approved release record.");
  process.exit(1);
}

function vercelApi(scope, path) {
  const buffer = spawnSync(process.execPath, [vercelBin(), "api", path, "--scope", scope], {
    encoding: "buffer",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (buffer.status !== 0) throw new Error("vercel api failed");
  const text = buffer.stdout.toString("utf8");
  const start = text.search(/[\[{]/);
  return JSON.parse(text.slice(start));
}

function hashBuffer(buffer) {
  return createHash("sha1").update(buffer).digest("hex");
}

function fileHashes(buffer) {
  const raw = hashBuffer(buffer);
  const text = buffer.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(buffer)) {
    return { sha: raw, crlfSha: raw, normalizedSha: raw };
  }
  return {
    sha: raw,
    crlfSha: hashBuffer(Buffer.from(text.replace(/\n/g, "\r\n"))),
    normalizedSha: hashBuffer(Buffer.from(text.replace(/\r\n/g, "\n"))),
  };
}

function walk(nodes, prefix, out) {
  for (const node of nodes ?? []) {
    const path = prefix ? `${prefix}/${node.name}` : node.name;
    if (node.type === "directory") walk(node.children, path, out);
    else out.push({ path, uid: node.uid ?? null });
  }
}

function loadDeployedApplicationFiles(policy, deploymentId) {
  const top = vercelApi(policy.vercelScope, `/v6/deployments/${deploymentId}/files`);
  const files = [];
  walk(top.find((item) => item.name === "src")?.children ?? [], "", files);
  return files.filter((file) => isApplicationPath(file.path)).map((file) => {
    const raw = vercelApi(policy.vercelScope, `/v7/deployments/${deploymentId}/files/${file.uid}`);
    const body = Buffer.from(raw.data, "base64");
    const hashes = fileHashes(body);
    return file.path === "tsconfig.json"
      ? { path: file.path, ...hashes, text: body.toString("utf8") }
      : { path: file.path, ...hashes };
  });
}

function approvedApplicationFiles(cwd, sha) {
  const commit = readCommit(cwd, sha);
  if (!commit) return null;
  return commit.files.filter((path) => isApplicationPath(path)).map((path) => {
    const body = execFileSync("git", ["show", `${sha}:${path}`], {
      cwd,
      encoding: "buffer",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const hashes = fileHashes(body);
    return path === "tsconfig.json"
      ? { path, sha: hashes.normalizedSha, text: body.toString("utf8") }
      : { path, sha: hashes.normalizedSha };
  });
}

function fetchMainTip(cwd) {
  git(cwd, ["fetch", "--no-tags", "origin", "refs/heads/main:refs/remotes/origin/main"]);
  return git(cwd, ["rev-parse", "origin/main"]).trim();
}

function inspectDeployment(policy, deploymentId) {
  return vercelApi(policy.vercelScope, `/v13/deployments/${deploymentId}`);
}

async function main() {
  const cwd = process.cwd();
  const policy = loadReleasePolicy();
  const status = git(cwd, ["status", "--porcelain"]);
  const branch = git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  const head = git(cwd, ["rev-parse", "HEAD"]).trim();
  const early = [...checkClean(status), ...checkBranch(branch, policy)];
  if (early.length > 0) refuse(early);

  const held = acquireReleaseLock(defaultReleaseLockPath, {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    cwd,
    sha: head,
  });
  if (!held.ok) refuse(releaseLockMessage(held));
  let releaseOnExit = true;
  const unlock = () => {
    if (releaseOnExit) releaseReleaseLock(defaultReleaseLockPath);
  };
  process.once("exit", unlock);

  let mainTip;
  try {
    mainTip = fetchMainTip(cwd);
  } catch {
    refuse(["origin/main could not be verified"]);
  }

  const approved = loadApprovedRelease();
  const live = loadProductionRecord(policy);
  const deployments = loadProductionDeployments(policy);
  let aliasDeploymentId = null;
  let rollback = null;
  try {
    const alias = vercelApi(policy.vercelScope, "/v4/aliases/pickuplyapp.com");
    aliasDeploymentId = alias.deploymentId ?? alias.deployment?.id ?? null;
    const rollbackDetail = inspectDeployment(policy, rollbackDeploymentId);
    rollback = { deploymentId: rollbackDetail.id, readyState: rollbackDetail.readyState };
  } catch {
    refuse(["production aliases or the rollback deployment could not be verified"]);
  }

  let sourceAudit = { ok: false, failures: ["production application source could not be verified"] };
  try {
    sourceAudit = auditApplicationSource(
      loadDeployedApplicationFiles(policy, historicalDeploymentId),
      approvedApplicationFiles(cwd, approvedSourceSha),
    );
  } catch {
    sourceAudit = { ok: false, failures: ["production application source could not be verified"] };
  }

  const baseline = readCommit(cwd, approvedSourceSha);
  const release = readCommit(cwd, head);
  const env = loadDotEnv(cwd);
  const bookingConversionApplied = await readBookingConversionApplied(env);
  const reliableTripMilesApplied = await readReliableTripMilesApplied(env);
  const migrationFailures =
    !baseline || !release
      ? ["production migration history could not be read"]
      : compareMigrations(baseline.migrations, release.migrations, {
          bookingConversionApplied,
          reliableTripMilesApplied,
        });

  let checksPassed = false;
  try {
    const typegen = spawnSync(process.execPath, [join(cwd, "node_modules/next/dist/bin/next"), "typegen"], {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      stdio: "inherit",
    });
    if (typegen.status !== 0) throw new Error("typegen failed");
    runFullChecks(cwd, policy);
    checksPassed = true;
  } catch {
    checksPassed = false;
  }

  let tipBeforeDeploy;
  try {
    tipBeforeDeploy = fetchMainTip(cwd);
  } catch {
    refuse(["origin/main could not be verified"]);
  }

  const decision = evaluateReconcileOnce({
    policy,
    status,
    branch,
    head,
    mainTip,
    mainTipBeforeDeploy: tipBeforeDeploy,
    approved,
    live,
    aliasDeploymentId,
    rollback,
    sourceAudit,
    deployments,
    migrationFailures,
    migrationsApproved: process.env.RELEASE_MIGRATIONS === "approved",
    checksPassed,
    confirmSha: option("--confirm-sha"),
    confirmDeployment: option("--confirm-deployment"),
    containsMetadata: commitContains(cwd, historicalMetadataSha, approvedSourceSha),
    containsApproved: commitContains(cwd, approvedSourceSha, head),
  });
  if (!decision.ok) refuse(decision.failures);

  releaseOnExit = false;
  const deploy = spawnSync(
    process.execPath,
    [
      vercelBin(),
      "deploy",
      ".",
      "--prod",
      "--yes",
      "--scope",
      policy.vercelScope,
      "--project",
      policy.vercelProjectId,
      "--meta",
      `gitCommitSha=${head}`,
      "--meta",
      "gitCommitRef=main",
    ],
    { cwd, encoding: "utf8", windowsHide: true },
  );
  const target = deploymentTarget(`${deploy.stdout ?? ""}\n${deploy.stderr ?? ""}`);
  const inspect =
    target && /^(?:https:\/\/[A-Za-z0-9.-]+\.vercel\.app|dpl_[A-Za-z0-9]+)$/.test(target)
      ? spawnSync(process.execPath, [vercelBin(), "inspect", target, "--scope", policy.vercelScope, "--json"], {
          cwd,
          encoding: "utf8",
          windowsHide: true,
        })
      : { status: 1, stdout: "", stderr: "" };
  let inspected = null;
  if (inspect.status === 0 && inspect.stdout) {
    try {
      const text = inspect.stdout.replace(/^\uFEFF/, "");
      const start = text.search(/[\[{]/);
      inspected = start < 0 ? null : JSON.parse(text.slice(start));
    } catch {
      inspected = null;
    }
  }
  const report = buildDeploymentReport({
    host: policy.productionHost,
    expectedSha: head,
    deployExitCode: deploy.status === 0 ? 0 : deploy.status ?? 1,
    inspectExitCode: inspect.status === 0 ? 0 : inspect.status ?? 1,
    deployStdout: deploy.stdout ?? "",
    deployStderr: deploy.stderr ?? "",
    inspected,
    live: loadProductionRecord(policy),
    approved: loadApprovedRelease(),
  });
  const record = report.ok ? nextApprovedRecord(policy, head, report.deploymentId) : null;
  for (const line of report.lines) console.error(line);
  if (!record) {
    console.error("An uncertain deployment must be investigated before another release.");
    console.error("The release lock was kept because deployment verification did not finish.");
    process.exit(1);
  }
  releaseOnExit = true;
  releaseReleaseLock(defaultReleaseLockPath);
  console.log(JSON.stringify(record, null, 2));
  console.log(
    "Do not deploy this follow-up. Commit only scripts/approved-release.json with the JSON above, then run node scripts/release-guard.mjs --record.",
  );
}

const entry = process.argv[1]?.replaceAll("\\", "/");
if (entry?.endsWith("/scripts/release-reconcile-once.mjs")) {
  console.error("release refused: production is DigitalOcean; this Vercel reconciliation command does not deploy");
  process.exit(1);
}
