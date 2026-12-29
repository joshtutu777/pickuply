import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  inspectCredentialPreflight,
  probeAppRead,
  PRODUCTION_APP_ID,
  readDeployToken,
} from "./digitalocean-credentials.mjs";
import {
  git,
  loadApprovedRelease,
  loadProductionDeployments,
  loadProductionRecord,
  loadReleasePolicy,
} from "./release-guard.mjs";
import {
  acquireReleaseLock,
  defaultReleaseLockPath,
  evaluateManualRelease,
  releaseLockMessage,
  releaseReleaseLock,
} from "./release-manual.mjs";
import {
  approvedReleaseAt,
  checkBranch,
  checkClean,
  compareMigrations,
  loadDotEnv,
  readBookingConversionApplied,
  readCheckoutClaimApplied,
  readConfirmationPayoutApplied,
  readExpiredPaymentNoticeApplied,
  readHigherPriceApplied,
  readInboundSmsApplied,
  readLandingLoadApplied,
  readListingTextApplied,
  readMessageControlsApplied,
  readMessageFilePathApplied,
  readMessageSmsApplied,
  readMultiMarketReady,
  readMaintenanceReady,
  readOfferPhotoApplied,
  readPayoutWaitRemoved,
  readPickupContinueApplied,
  readPickupReviewApplied,
  readPostDeliveryTipsApplied,
  readQuoteOfferApplied,
  readReliableTripMilesApplied,
  readReminderSchedulesApplied,
  readReplacementCaptureApplied,
  readReplacementEditsApplied,
  readRestoreDeferredApplied,
  readTransactionalSmsApplied,
  readCommit,
} from "./release-guard.mjs";

const shaPattern = /^[0-9a-f]{40}$/;
const deploymentPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
let releaseOnExit = false;

function option(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) return "";
  return value;
}

function refuse(failures, identity) {
  for (const failure of failures) console.error(`release refused: ${failure}`);
  if (identity) console.error(identity);
  console.error("This command did not deploy, roll back, or edit the approved release record.");
  process.exit(1);
}

function fetchMainTip(cwd) {
  git(cwd, ["fetch", "--no-tags", "origin", "refs/heads/main:refs/remotes/origin/main"]);
  return git(cwd, ["rev-parse", "origin/main"]).trim();
}

function deploymentSha(deployment) {
  const services = Array.isArray(deployment?.services) ? deployment.services : [];
  return services.map((service) => service?.source_commit_hash).find((value) => shaPattern.test(value ?? "")) ?? "";
}

async function digitalOceanDeploy(token, appId) {
  const response = await fetch(`https://api.digitalocean.com/v2/apps/${appId}/deployments`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ force_build: false }),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, deployment: json?.deployment ?? null };
}

async function digitalOceanDeployment(token, appId, deploymentId) {
  const response = await fetch(`https://api.digitalocean.com/v2/apps/${appId}/deployments/${deploymentId}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, deployment: json?.deployment ?? null };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForDeployment(token, appId, deploymentId) {
  const deadline = Date.now() + 20 * 60 * 1000;
  while (Date.now() < deadline) {
    const current = await digitalOceanDeployment(token, appId, deploymentId);
    const phase = current.deployment?.phase ?? "";
    console.log(`deployment ${deploymentId} ${phase || "unverified"}`);
    if (phase === "ACTIVE") return current.deployment;
    if (phase === "ERROR" || phase === "CANCELED") return current.deployment;
    await sleep(15000);
  }
  return null;
}

function holdReleaseLock(cwd, sha) {
  const held = acquireReleaseLock(defaultReleaseLockPath, {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    cwd,
    sha,
  });
  if (!held.ok) {
    const lines = releaseLockMessage(held);
    refuse([lines[0]], lines.slice(1).join("\n"));
  }
  releaseOnExit = true;
  process.once("exit", () => {
    if (releaseOnExit) releaseReleaseLock(defaultReleaseLockPath);
  });
}

async function migrationState(cwd) {
  const env = loadDotEnv(cwd);
  return {
    landingLoadApplied: await readLandingLoadApplied(env),
    transactionalSmsApplied: await readTransactionalSmsApplied(env),
    quoteOfferApplied: await readQuoteOfferApplied(env),
    offerPhotoApplied: await readOfferPhotoApplied(env),
    inboundSmsApplied: await readInboundSmsApplied(env),
    replacementEditsApplied: await readReplacementEditsApplied(env),
    higherPriceApplied: await readHigherPriceApplied(env),
    replacementCaptureApplied: await readReplacementCaptureApplied(env),
    reminderSchedulesApplied: await readReminderSchedulesApplied(env),
    pickupReviewApplied: await readPickupReviewApplied(env),
    pickupContinueApplied: await readPickupContinueApplied(env),
    confirmationPayoutApplied: await readConfirmationPayoutApplied(env),
    messageSmsApplied: await readMessageSmsApplied(env),
    checkoutClaimApplied: await readCheckoutClaimApplied(env),
    listingTextApplied: await readListingTextApplied(env),
    payoutWaitRemoved: await readPayoutWaitRemoved(env),
    messageControlsApplied: await readMessageControlsApplied(env),
    bookingConversionApplied: await readBookingConversionApplied(env),
    reliableTripMilesApplied: await readReliableTripMilesApplied(env),
    messageFilePathApplied: await readMessageFilePathApplied(env),
    postDeliveryTipsApplied: await readPostDeliveryTipsApplied(env),
    restoreDeferredApplied: await readRestoreDeferredApplied(env),
    expiredPaymentNoticeApplied: await readExpiredPaymentNoticeApplied(env),
    multiMarketReady: await readMultiMarketReady(env),
    maintenanceReady: await readMaintenanceReady(env),
  };
}

function migrationFailures(cwd, approved, applied) {
  if (!approved?.sha) return ["production migration history could not be read"];
  const baseline = readCommit(cwd, approved.sha);
  const head = readCommit(cwd, "HEAD");
  if (!baseline || !head) return ["production migration history could not be read"];
  return compareMigrations(baseline.migrations, head.migrations, applied);
}

async function main() {
  const unknown = process.argv.slice(2).filter((arg, index, args) => {
    if (!arg.startsWith("--")) return false;
    if (arg !== "--confirm-sha" && arg !== "--confirm-deployment") return true;
    return args.indexOf(arg) !== index;
  });
  if (unknown.length > 0) refuse(["unknown release option"]);

  const cwd = process.cwd();
  const policy = loadReleasePolicy();
  const credentials = await inspectCredentialPreflight(cwd, policy.digitaloceanAppId);
  if (!credentials.ok) refuse(credentials.failures);

  const checkout = {
    status: git(cwd, ["status", "--porcelain"]),
    branch: git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).trim(),
    head: git(cwd, ["rev-parse", "HEAD"]).trim(),
  };
  const checkoutFailures = [
    ...checkClean(checkout.status),
    ...checkBranch(checkout.branch, policy),
    ...(shaPattern.test(checkout.head) ? [] : ["release commit is not a full commit id"]),
  ];
  if (checkoutFailures.length > 0) refuse(checkoutFailures);

  holdReleaseLock(cwd, checkout.head);
  const mainTip = fetchMainTip(cwd);
  const applied = await migrationState(cwd);
  const approved = approvedReleaseAt(cwd, "HEAD") ?? loadApprovedRelease();
  const live = loadProductionRecord(policy);
  const deployments = loadProductionDeployments(policy);
  const input = {
    policy,
    status: checkout.status,
    branch: checkout.branch,
    head: checkout.head,
    mainTip,
    mainTipBeforeDeploy: mainTip,
    live,
    approved,
    deployments,
    migrationFailures: migrationFailures(cwd, approved, applied),
    migrationsApproved: process.env.RELEASE_MIGRATIONS === "approved",
    checksPassed: true,
    confirmSha: option("--confirm-sha"),
    confirmDeployment: option("--confirm-deployment"),
  };
  const identity = `Commit ${input.head}\nProduction deployment ${input.live?.deploymentId ?? "unverified"} (${input.live?.sha ?? "unverified"})`;
  const early = evaluateManualRelease(input);
  if (!early.ok && early.failures.some((failure) => !failure.startsWith("owner confirmation"))) {
    refuse(early.failures, identity);
  }

  const guard = spawnSync(process.execPath, [fileURLToPath(new URL("./release-guard.mjs", import.meta.url)), "--full"], {
    cwd,
    stdio: "inherit",
    windowsHide: true,
    env: process.env,
  });
  if (guard.status !== 0) refuse(["tests, typecheck, or production build failed"], identity);

  const tipBeforeDeploy = fetchMainTip(cwd);
  input.mainTipBeforeDeploy = tipBeforeDeploy;
  input.live = loadProductionRecord(policy);
  input.deployments = loadProductionDeployments(policy);
  const decision = evaluateManualRelease(input);
  if (!decision.ok) refuse(decision.failures, identity);

  const token = readDeployToken(cwd);
  const created = await digitalOceanDeploy(token, policy.digitaloceanAppId || PRODUCTION_APP_ID);
  if (created.status !== 200 || !deploymentPattern.test(created.deployment?.id ?? "")) {
    console.error(`release failed: DigitalOcean deployment request returned ${created.status || "no status"}`);
    console.error("The deployment was not retried. Investigate the live app before another release.");
    process.exit(1);
  }
  console.log(`created deployment ${created.deployment.id}`);
  const finished = await waitForDeployment(token, policy.digitaloceanAppId, created.deployment.id);
  if (!finished || finished.phase !== "ACTIVE") {
    console.error("release failed: deployment did not become ACTIVE");
    console.error("The deployment was not retried. Investigate the live app before another release.");
    process.exit(1);
  }
  const sha = deploymentSha(finished);
  if (sha !== checkout.head) {
    console.error("release failed: deployment source commit does not match the reviewed commit");
    process.exit(1);
  }
  const liveAfter = await probeAppRead(readDeployToken(cwd), policy.digitaloceanAppId);
  const activeId = liveAfter.json?.app?.active_deployment?.id ?? "";
  if (activeId !== created.deployment.id) {
    console.error("release failed: production is not serving the new deployment");
    process.exit(1);
  }
  console.log(`verified deployment ${created.deployment.id} ${sha}`);
  console.log("Update only scripts/approved-release.json after monitoring, then run node scripts/release-guard.mjs --record.");
}

const entry = process.argv[1]?.replaceAll("\\", "/");
if (entry?.endsWith("/scripts/release-deploy.mjs")) {
  main().catch(() => {
    console.error("release refused: release preparation failed");
    process.exit(1);
  });
}
