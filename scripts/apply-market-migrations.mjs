// Applies migrations 0185-0189 to the hosted database in one transaction.
// Without --confirm-sha it only prints the plan. Use --confirm-sha only after the owner approves.
//   node scripts/apply-market-migrations.mjs
//   node scripts/apply-market-migrations.mjs --confirm-sha <40-character commit on main>
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectCredentialPreflight, loadDotEnv } from "./digitalocean-credentials.mjs";
import {
  approvedReleaseAt,
  checkBranch,
  checkClean,
  git,
  loadProductionRecord,
  loadReleasePolicy,
  reviewedMultiMarketMigrations,
  verifyGithubBranch,
} from "./release-guard.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

// Existing values in every table these migrations alter. The new columns are left out.
const fingerprint = `(select md5(string_agg(r, ',' order by r)) from (
  select (to_jsonb(t) - array['market_id', 'market_review_needed', 'home_market_id', 'location_review_needed', 'campaign_market_id'])::text r
  from public.jobs t
  union all select (to_jsonb(t) - array['home_market_id', 'location_review_needed'])::text from public.drivers t
  union all select (to_jsonb(t) - 'campaign_market_id')::text from public.lead_visits t
  union all select (to_jsonb(t) - 'campaign_market_id')::text from public.job_attribution t
) rows)`;

export function marketMigrationSql() {
  const checks = read("scripts/sql/market-verify.sql").match(/^do \$\$[\s\S]*?^\$\$;/m)?.[0];
  if (!checks) throw new Error("market-verify.sql has no checks");
  const steps = reviewedMultiMarketMigrations.map((path) => {
    const [, version, name] = path.match(/(\d{4})_(.+)\.sql$/);
    return `-- ${path}\n${read(path)}\n;\ninsert into supabase_migrations.schema_migrations (version, name) values ('${version}', '${name}');\n`;
  });
  return `begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';
lock table supabase_migrations.schema_migrations in exclusive mode;
do $$ begin
  if (select max(version) from supabase_migrations.schema_migrations) is distinct from '0184' then
    raise exception 'the database is not at migration 0184';
  end if;
end $$;
lock table public.jobs, public.drivers, public.lead_visits, public.job_attribution in access exclusive mode;
create temp table market_release_before on commit drop as select ${fingerprint} as f;
${steps.join("\n")}
${checks}
do $$ begin
  if (select f from market_release_before) is distinct from ${fingerprint} then
    raise exception 'existing records changed during the migration';
  end if;
end $$;
notify pgrst, 'reload schema';
commit;
select 'multi-market migrations applied';
`;
}

export function applyRefusals({ confirmSha, head, mainTip, status, branch, policy }) {
  return [
    ...checkClean(status),
    ...checkBranch(branch, policy),
    ...(/^[0-9a-f]{40}$/.test(confirmSha ?? "") && confirmSha === head ? [] : ["--confirm-sha must be the full commit id of this checkout"]),
    ...(head && head === mainTip ? [] : ["this commit is not the tip of main on GitHub"]),
  ];
}

function refuse(failures) {
  for (const failure of failures) console.error(`migration refused: ${failure}`);
  process.exit(1);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.log(`Plan only. Nothing was applied. These run in one transaction:\n${reviewedMultiMarketMigrations.join("\n")}`);
    return;
  }
  if (args.length !== 2 || args[0] !== "--confirm-sha") refuse(["use --confirm-sha <commit>"]);
  const policy = loadReleasePolicy();
  const head = git(root, ["rev-parse", "HEAD"]).trim();
  git(root, ["fetch", "--no-tags", "origin", "refs/heads/main:refs/remotes/origin/main"]);
  const failures = applyRefusals({
    confirmSha: args[1],
    head,
    mainTip: git(root, ["rev-parse", "origin/main"]).trim(),
    status: git(root, ["status", "--porcelain"]),
    branch: git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).trim(),
    policy,
  });
  if (failures.length > 0) refuse(failures);
  const approved = approvedReleaseAt(root, head);
  const live = loadProductionRecord(policy);
  if (!approved || live?.sha !== approved.sha || live?.deploymentId !== approved.deploymentId) {
    refuse(["live production does not match the approved release"]);
  }
  const github = verifyGithubBranch(root, policy.productionBranch, approved.sha, head);
  if (github.length > 0) refuse(github);
  const credentials = await inspectCredentialPreflight(root, policy.digitaloceanAppId);
  if (!credentials.ok) refuse(credentials.failures);
  const password = loadDotEnv(root).SUPABASE_DB_PASSWORD ?? "";
  if (!password) refuse(["SUPABASE_DB_PASSWORD is not available"]);
  const result = spawnSync(
    "docker",
    [
      "exec", "-i", "-e", "PGPASSWORD", "supabase_db_pickuply", "psql",
      "host=aws-1-us-west-2.pooler.supabase.com port=5432 user=postgres.uyhithfdmphilleusiom dbname=postgres sslmode=require",
      "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
    ],
    { input: marketMigrationSql(), encoding: "utf8", maxBuffer: 16 * 1024 * 1024, env: { ...process.env, PGPASSWORD: password } },
  );
  if (result.status !== 0 || !result.stdout.includes("multi-market migrations applied")) {
    console.error((result.stderr || "no confirmation from the database").replaceAll(password, "[hidden]"));
    refuse(["the migration was not confirmed. Check the hosted migration history before trying again"]);
  }
  console.log("Migrations 0185-0189 applied. Next: node scripts/hosted-market-check.mjs verify");
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/scripts/apply-market-migrations.mjs")) {
  main().catch(() => refuse(["migration preparation failed"]));
}
