// Prepares the emergency recovery app in a separate, clean checkout of the maintenance release.
// The app returns to the code that ran before the release, except for the customer privacy changes
// and the SMS opt-out check that runs before every text.
// Migrations and release scripts stay as they are, so the database is not rolled back.
// Nothing is committed or deployed.
//   git worktree add -b recovery/maintenance <folder> <release commit>
//   cd <folder>
//   node scripts/prepare-maintenance-recovery.mjs --prepare
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const previousApp = "215c847dd31d59fcb20648ae0332abebef8bd871";
export const restoredPaths = ["app", "components", "lib", "package.json"];
export const privacyPaths = [
  "app/contact/page.tsx",
  "app/driver/jobs/[id]/page.tsx",
  "app/driver/jobs/page.tsx",
  "app/help/page.tsx",
  "app/jobs/[id]/page.tsx",
  "components/request/job-status-watch.tsx",
  "lib/data/job-queries.ts",
  "lib/jobs/contact-access.ts",
  "lib/jobs/contact-access.test.ts",
  "lib/sms.ts",
  "lib/sms/gateway.ts",
  // scripts/reconcile-sms-opt-outs.ts stays in the recovery checkout and imports this.
  "lib/sms/reconcile.ts",
];

const edits = {
  "app/driver/page.tsx": [
    ['import { createClient }', 'import { loadDriverJobs } from "@/lib/jobs/contact-access";\nimport { createClient }'],
    [
      `async function AssignedLinks({ userId }: { userId: string }) {
  const supabase = await createClient();
  const { data } = await supabase
    .from("jobs")
    .select("id, service, status")
    .eq("assigned_driver_id", userId)
    .order("updated_at", { ascending: false });
  if (!data || data.length === 0) return null;`,
      `async function AssignedLinks() {
  const supabase = await createClient();
  const { jobs: data } = await loadDriverJobs(supabase);
  if (data.length === 0) return null;`,
    ],
    ["<AssignedLinks userId={session.userId} />", "<AssignedLinks />"],
  ],
  // The previous form prefilled a retired rate that would overwrite the 5% service fee on save.
  "app/admin/settings/page.tsx": [
    ["service_bps: 290,", "service_fee_bps: 500,"],
    ["Card processing percent (basis points, 290 = 2.9%)", "Service fee (basis points, 500 = 5% of the offer)"],
    ["defaultValue={settings.service_bps}", "defaultValue={settings.service_fee_bps}"],
  ],
  "package.json": [['"test:unit": "node --import tsx --test ', '"test:unit": "node --import tsx --test lib/jobs/contact-access.test.ts ']],
};

export function applyRecoveryEdits(path, source) {
  const crlf = source.includes("\r\n");
  let text = source.replaceAll("\r\n", "\n");
  for (const [find, replacement] of edits[path]) {
    if (!text.includes(find)) throw new Error(`${path} does not match the previous app`);
    text = text.replace(find, () => replacement);
  }
  return crlf ? text.replaceAll("\n", "\r\n") : text;
}

export const editedPaths = Object.keys(edits);

function main() {
  const git = (...args) => execFileSync("git", ["--literal-pathspecs", ...args], { encoding: "utf8" }).trim();
  if (process.argv[2] !== "--prepare") {
    console.log(`Plan only. --prepare restores ${restoredPaths.join(", ")} from ${previousApp} and keeps:\n${privacyPaths.join("\n")}`);
    return;
  }
  if (!git("rev-parse", "--abbrev-ref", "HEAD").startsWith("recovery/")) throw new Error("Run this on a recovery/ branch.");
  if (git("status", "--porcelain")) throw new Error("The checkout has uncommitted changes.");
  git("restore", `--source=${previousApp}`, "--staged", "--worktree", "--", ...restoredPaths);
  git("restore", "--source=HEAD", "--staged", "--worktree", "--", ...privacyPaths);
  for (const path of editedPaths) {
    const file = join(process.cwd(), path);
    writeFileSync(file, applyRecoveryEdits(path, readFileSync(file, "utf8")));
  }
  git("add", "--", ...editedPaths);
  console.log("Recovery changes are staged. Review them with git diff --cached --stat, then test before committing.");
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/scripts/prepare-maintenance-recovery.mjs")) {
  try {
    main();
  } catch (error) {
    console.error(`recovery preparation stopped: ${error.message}`);
    process.exit(1);
  }
}
