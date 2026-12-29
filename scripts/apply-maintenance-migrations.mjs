// Applies migrations 0190-0195 to the hosted database in one transaction.
// Without --confirm-sha it only prints the plan. Use --confirm-sha only after the owner approves.
//   node scripts/apply-maintenance-migrations.mjs
//   node scripts/apply-maintenance-migrations.mjs --confirm-sha <40-character commit on main>
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applyRefusals } from "./apply-market-migrations.mjs";
import { inspectCredentialPreflight, loadDotEnv } from "./digitalocean-credentials.mjs";
import {
  approvedReleaseAt,
  git,
  loadProductionRecord,
  loadReleasePolicy,
  reviewedMaintenanceMigrations,
  verifyGithubBranch,
} from "./release-guard.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

// Columns these migrations add to existing tables. markets.updated_at moves when
// the new launch-stage columns are filled in.
export const addedColumns = {
  phone_restrictions: ["category", "key_check"],
  markets: ["public_name", "driver_approval_authorized", "requests_authorized", "paid_bookings_authorized", "updated_at"],
  driver_feed_filters: ["whole_market"],
};
const ignored = `case name ${Object.entries(addedColumns).map(([t, cols]) => `when '${t}' then array[${cols.map((c) => `'${c}'`).join(", ")}]`).join(" ")} else '{}'::text[] end`;

// Every pre-existing row in every pre-existing public table.
export const tableFingerprint = `(select coalesce((xpath('/row/h/text()', query_to_xml(format(
  $q$select md5(string_agg(r, ',' order by r)) h from (select (to_jsonb(t) - %L::text[])::text r from public.%I t %s) x$q$,
  ${ignored}, name,
  case when name = 'audit_log' then $w$where action <> 'disciplinary_removal' or data->>'source' is distinct from 'backfill'$w$ else '' end
), false, true, '')))[1]::text, ''))`;

// What each existing driver can reach in Georgia, and the prices the database computes.
// 0194 deliberately stops job texts to suspended accounts, so those are left out.
export const accessFingerprint = `(select md5(coalesce(string_agg(r, ',' order by r), '')) from (
  select concat_ws(':', d.profile_id,
    public.driver_can_work_market(d.profile_id, public.legacy_market_id()),
    public.driver_can_browse_market(d.profile_id, public.legacy_market_id()),
    public.coverage_summary(d.profile_id),
    (select string_agg(public.coverage_matches(d.profile_id, z.city || ', ' || z.zip)::int::text, '' order by z.zip)
       from public.ga_zip_centroids z where z.zip = d.home_zip or right(z.zip, 1) = '5')) r
  from public.drivers d
  union all select concat_ws(':', j.id, (select string_agg(t.profile_id::text, ',' order by t.profile_id) from public.transactional_job_drivers(j.id) t where not public.account_is_suspended(t.profile_id)))
  from public.jobs j where j.status = 'open'
  union all select public.price_breakdown(s, c)::text
  from unnest(array['forward', 'accept']) s, unnest(array[3500, 5000, 9999, 25000]) c
) rows)`;

export function maintenanceMigrationSql() {
  const checks = read("scripts/sql/maintenance-verify.sql").match(/^do \$\$[\s\S]*?^\$\$;/m)?.[0];
  if (!checks) throw new Error("maintenance-verify.sql has no checks");
  const steps = reviewedMaintenanceMigrations.map((path) => {
    const [, version, name] = path.match(/(\d{4})_(.+)\.sql$/);
    return `-- ${path}\n${read(path)}\n;\ninsert into supabase_migrations.schema_migrations (version, name) values ('${version}', '${name}');\n`;
  });
  return `begin;
set local lock_timeout = '10s';
set local statement_timeout = '180s';
lock table supabase_migrations.schema_migrations in exclusive mode;
do $$ begin
  if (select max(version) from supabase_migrations.schema_migrations) is distinct from '0189' then
    raise exception 'the database is not at migration 0189';
  end if;
end $$;
-- Hold writes still so the before and after comparison is meaningful.
do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'public' order by tablename loop
    execute format('lock table public.%I in exclusive mode', t);
  end loop;
end $$;
create temp table maintenance_before on commit drop as
  select name, ${tableFingerprint} as f from (select tablename::text as name from pg_tables where schemaname = 'public') tables;
create temp table maintenance_access on commit drop as select ${accessFingerprint} as f;
${steps.join("\n")}
set constraints all immediate;
${checks}
do $$ declare changed text; begin
  select string_agg(name, ', ' order by name) into changed from maintenance_before where f is distinct from ${tableFingerprint};
  if changed is not null then
    raise exception 'existing records changed during the migration: %', changed;
  end if;
  if (select f from maintenance_access) is distinct from ${accessFingerprint} then
    raise exception 'driver access, coverage, or pricing changed during the migration';
  end if;
end $$;
notify pgrst, 'reload schema';
commit;
select 'maintenance migrations applied';
`;
}

function refuse(failures) {
  for (const failure of failures) console.error(`migration refused: ${failure}`);
  process.exit(1);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.log(`Plan only. Nothing was applied. These run in one transaction:\n${reviewedMaintenanceMigrations.join("\n")}`);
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
    { input: maintenanceMigrationSql(), encoding: "utf8", maxBuffer: 16 * 1024 * 1024, env: { ...process.env, PGPASSWORD: password } },
  );
  if (result.status !== 0 || !result.stdout.includes("maintenance migrations applied")) {
    console.error((result.stderr || "no confirmation from the database").replaceAll(password, "[hidden]"));
    refuse(["the migration was not confirmed. Check the hosted migration history before trying again"]);
  }
  console.log("Migrations 0190-0195 applied. Next: node scripts/hosted-market-check.mjs maintenance");
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/scripts/apply-maintenance-migrations.mjs")) {
  main().catch(() => refuse(["migration preparation failed"]));
}
