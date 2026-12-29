// A separate local Supabase stack for branch work. It never touches the shared
// `pickuply` stack. Migrations run through the Supabase CLI, which applies each
// file in one transaction and records it in supabase_migrations.schema_migrations.
//
//   node scripts/isolated-db.mjs start [--through 0184]
//   node scripts/isolated-db.mjs migrate [--through 0186]
//   node scripts/isolated-db.mjs status
//   node scripts/isolated-db.mjs sql <file.sql>
//   node scripts/isolated-db.mjs test [name-filter]
//   node scripts/isolated-db.mjs reset [--through 0184]
//   node scripts/isolated-db.mjs rehearse
//   node scripts/isolated-db.mjs rehearse-maintenance
//   node scripts/isolated-db.mjs seed
//   node scripts/isolated-db.mjs dev
//   node scripts/isolated-db.mjs e2e [spec-filter] [--only <test name> | --app <other checkout> [--as before-privacy|recovery]]
//   node scripts/isolated-db.mjs stop
//   node scripts/isolated-db.mjs destroy

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { accessFingerprint, liftHoldSql, maintenanceMigrationSql, maintenanceVersions, tableFingerprint } from "./apply-maintenance-migrations.mjs";
import { marketMigrationSql } from "./apply-market-migrations.mjs";
import { maintenanceProbeSql, multiMarketProbeSql } from "./release-guard.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const projectId = "pickuply-markets";
export const container = `supabase_db_${projectId}`;
export const apiUrl = "http://127.0.0.1:55321";
// main lacks many migrations applied to production, so the stack starts from a snapshot.
export const baselineVersion = "0184";
const appPort = "3011";
const workdir = join(tmpdir(), projectId);
const migrationDir = join(workdir, "supabase", "migrations");
const sourceDir = join(root, "supabase", "migrations");
const testDir = join(root, "supabase", "tests");

export function isolatedConfig(text) {
  if (!/^project_id = "pickuply"$/m.test(text)) throw new Error("unexpected supabase/config.toml");
  return text
    .replace(/^project_id = "pickuply"/m, `project_id = "${projectId}"`)
    .replace(/^((?:shadow_)?port = )543(\d\d)/gm, "$1553$2")
    .replace(/^inspector_port = 8083/m, "inspector_port = 8093")
    .replace(/127\.0\.0\.1:3000/g, `127.0.0.1:${appPort}`)
    .replace(/^.*env\(PICKUPLY_TEST_OTP_\d+\).*$/gm, "");
}

export function migrationFiles(names, through = "9999") {
  if (!/^\d{4}$/.test(through)) throw new Error("--through needs a four-digit version");
  return names.filter((name) => /^\d{4}_.+\.sql$/.test(name) && name.slice(0, 4) > baselineVersion && name.slice(0, 4) <= through).sort();
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function cli(args, options = {}) {
  const result = spawnSync("supabase", [...args, "--workdir", workdir], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error) fail("The Supabase CLI is not installed.");
  return result;
}

function psql(input, user = "postgres") {
  return spawnSync("docker", ["exec", "-i", container, "psql", "-U", user, "-d", "postgres", "-qAt", "-v", "ON_ERROR_STOP=1"], {
    input,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function query(input) {
  const result = psql(input);
  if (result.status !== 0) fail(result.stderr || "The isolated database is not running.");
  return result.stdout.trim();
}

function stage(through) {
  mkdirSync(migrationDir, { recursive: true });
  writeFileSync(join(workdir, "supabase", "config.toml"), isolatedConfig(readFileSync(join(root, "supabase", "config.toml"), "utf8")));
  writeFileSync(join(migrationDir, `${baselineVersion}_baseline.sql`), "-- Stands for supabase/baseline/0184_schema.sql.\nselect 1;\n");
  for (const name of migrationFiles(readdirSync(sourceDir), through)) copyFileSync(join(sourceDir, name), join(migrationDir, name));
}

function loadBaseline() {
  if (query("select to_regclass('public.jobs') is not null") === "t") return;
  const result = spawnSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-q", "-1", "-v", "ON_ERROR_STOP=1"], {
    input: readFileSync(join(root, "supabase", "baseline", `${baselineVersion}_schema.sql`)),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) fail(result.stderr);
  execFileSync("docker", ["exec", container, "psql", "-U", "postgres", "-c", "notify pgrst, 'reload schema'"]);
  console.log(`Loaded the ${baselineVersion} baseline.`);
}

// Rebuilds the isolated database from the baseline. Only this stack is touched.
function reset(through) {
  const result = psql(`begin;
    drop schema if exists rehearsal cascade;
    do $$ declare r record; begin
      for r in select tablename, policyname from pg_policies where schemaname = 'storage' loop
        execute format('drop policy %I on storage.%I', r.policyname, r.tablename);
      end loop;
    end $$;
    drop schema public cascade;
    create schema public authorization pg_database_owner;
    grant usage on schema public to public, postgres, anon, authenticated, service_role;
    delete from auth.users;
    delete from vault.secrets where name like 'phone_hmac_secret%';
    set local storage.allow_delete_query = 'true';
    delete from storage.objects;
    delete from storage.buckets;
    delete from supabase_migrations.schema_migrations where version > '${baselineVersion}';
    commit;`, "supabase_admin");
  if (result.status !== 0) fail(result.stderr);
  rmSync(migrationDir, { recursive: true, force: true });
  loadBaseline();
  migrate(through);
}

function report() {
  console.log(`${container}: ${query("select count(*) || ' migrations recorded, latest ' || max(version) from supabase_migrations.schema_migrations")}`);
}

function migrate(through) {
  stage(through);
  const result = cli(["migration", "up", "--local"]);
  const output = `${result.stdout}${result.stderr}`;
  for (const line of output.split(/\r?\n/)) if (/Applying migration|up to date/i.test(line)) console.log(line);
  if (result.status !== 0) fail(output);
  report();
}

function localEnv() {
  const status = cli(["status", "-o", "env"]).stdout ?? "";
  const read = (name) => status.match(new RegExp(`^${name}="(.*)"$`, "m"))?.[1] ?? "";
  if (read("API_URL") !== apiUrl || !read("ANON_KEY") || !read("SERVICE_ROLE_KEY")) fail("The isolated stack is not running.");
  // Drop anything that could reach a hosted or paid service.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/SUPABASE|STRIPE|TWILIO|GOOGLE|VAPID|SENTRY|DIGITALOCEAN|PAID_BOOKINGS|RESEND|META|SMS|GTM|PUSH|CRON|EMAIL|API_KEY|SECRET|TOKEN/i.test(name)),
  );
  return {
    ...env,
    NEXT_PUBLIC_SUPABASE_URL: apiUrl,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: read("ANON_KEY"),
    SUPABASE_SERVICE_ROLE_KEY: read("SERVICE_ROLE_KEY"),
    PAYMENTS_MODE: "test",
    PICKUPLY_DB_CONTAINER: container,
  };
}

// Setup these tests expect from outside the schema. It rolls back with the test.
const testSetup = {
  "0166_payout_returns.test.sql": "payout-return-fixtures.sql",
  "0167_confirm_returned_funds.test.sql": "payout-return-fixtures.sql",
  "historical_allocation.test.sql": "allocate-verified-payout.sql",
};

function runTests(filter = "") {
  const files = readdirSync(testDir).filter((name) => name.endsWith(".test.sql") && name.includes(filter)).sort();
  const out = join(workdir, "test-results");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  let passed = 0;
  let failing = 0;
  for (const name of files) {
    let body = readFileSync(join(testDir, name), "utf8");
    if (testSetup[name]) {
      const setup = readFileSync(join(root, "scripts", "sql", testSetup[name]), "utf8");
      body = body.replace(/^begin;/m, () => `begin;\n${setup}\n`);
    }
    const result = psql(`create extension if not exists pgtap with schema extensions;\n${body}`);
    const text = `${result.stdout}${result.stderr}`;
    writeFileSync(join(out, name.replace(".sql", ".out")), text);
    const ok = (text.match(/^ok /gm) ?? []).length;
    const bad = (text.match(/^not ok /gm) ?? []).length;
    const planned = Number(text.match(/^1\.\.(\d+)/m)?.[1] ?? -1);
    passed += ok;
    if (result.status !== 0 || bad > 0 || planned !== ok) {
      failing += 1;
      const first = text.match(/^(not ok .*|.*ERROR:.*)$/m)?.[1] ?? `planned ${planned}`;
      console.log(`FAIL ${name} ok=${ok} bad=${bad} ${first}`);
    }
  }
  console.log(`${files.length} files, ${failing} failing, ${passed} assertions passed. Output: ${out}`);
  if (failing > 0) process.exitCode = 1;
}

function expect(label, condition) {
  if (!condition) fail(`FAILED: ${label}`);
  console.log(`ok: ${label}`);
}

function inTransaction(input) {
  return psql(`begin;\n${input}\ncommit;`);
}

// Migrates a populated 0184 database, including a failed step and repeated runs.
function rehearse() {
  if (query("select max(version) from supabase_migrations.schema_migrations") !== baselineVersion
    || query("select count(*) from public.drivers") !== "0") {
    fail("Start a fresh stack with: start --through 0184");
  }
  const file = (version) => readFileSync(join(sourceDir, migrationFiles(readdirSync(sourceDir)).find((n) => n.startsWith(version))), "utf8");
  const same = () => query("select rehearsal.fingerprint() = f from rehearsal.before_state") === "t";
  const schema = () => query(`select md5(string_agg(x, '|' order by x)) from (
    select replace(pg_get_functiondef(oid), chr(13), '') || coalesce(proacl::text, '') x from pg_proc where pronamespace = 'public'::regnamespace
    union all select pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
    union all select table_name || column_name || udt_name from information_schema.columns where table_schema = 'public'
    union all select conname from pg_constraint where connamespace = 'public'::regnamespace) s`);
  const original = schema();
  query(readFileSync(join(root, "scripts", "sql", "market-rehearsal.sql"), "utf8"));
  migrate("0186");
  expect("existing records are unchanged after the backfill", same());
  const afterBackfill = query("select rehearsal.market_state()");
  query("select public.backfill_legacy_market()");
  expect("running the backfill again changes nothing", query("select rehearsal.market_state()") === afterBackfill);

  // A failure at the end of 0187 must leave nothing behind.
  const broken = join(migrationDir, "0187_job_market_and_isolation.sql");
  writeFileSync(broken, `${file("0187")}\nselect 1/0;\n`);
  expect("a failing migration is reported", cli(["migration", "up", "--local"]).status !== 0);
  expect("a failing migration leaves no objects or history", query(`select max(version) = '0186'
    and to_regprocedure('public.guard_job_market()') is null
    and exists (select 1 from pg_trigger where tgname = 'jobs_georgia_zip')
    from supabase_migrations.schema_migrations`) === "t");
  const abort = inTransaction(`update public.driver_markets set status = 'paused' where driver_id = rehearsal.u(11);\n${file("0187")}`);
  expect("isolation stops if a driver would lose access", /would lose Georgia access/.test(abort.stderr));

  query(`select rehearsal.make_driver(20, '30132'); select rehearsal.make_job(105, 2, 'Dallas, 30132');
    update rehearsal.before_state set f = rehearsal.fingerprint();`);
  migrate("0189");
  expect("recovery applies the remaining migrations", query("select max(version) from supabase_migrations.schema_migrations") === "0189");
  expect("existing records are unchanged after all migrations", same());
  expect("no driver's access changed", query(`select count(*) from rehearsal.access_before b
    where b.sees is distinct from rehearsal.sees(b.n, 100) or b.eligible is distinct from rehearsal.eligible(b.n, 100)`) === "0");
  expect("records added between migrations were caught", query("select rehearsal.sees(20, 105) and rehearsal.eligible(20, 105)") === "t");
  expect("each driver has exactly one membership", query(`select (select count(*) from public.driver_markets) = (select count(*) from public.drivers)
    and (select count(*) from public.markets) = 2 and (select count(*) from public.market_zips) = 1042`) === "t");
  console.log(query(readFileSync(join(root, "scripts", "sql", "market-verify.sql"), "utf8")));

  const done = query("select rehearsal.market_state()");
  migrate("0189");
  expect("running the migrations again changes nothing", query("select rehearsal.market_state()") === done);
  for (const version of ["0185", "0186", "0187", "0188", "0189"]) {
    expect(`applying ${version} a second time by hand is refused`, inTransaction(file(version)).status !== 0);
  }
  query("select public.backfill_legacy_market()");
  expect("market records are intact after repeated runs", query("select rehearsal.market_state()") === done && same());

  const undo = readFileSync(join(root, "supabase", "rollbacks", "0185_remove_multi_market.sql"), "utf8");
  const refused = inTransaction(`select rehearsal.make_driver(21, '75201');\n${undo}`);
  expect("the schema rollback refuses once Dallas records exist", /keep the schema/.test(refused.stderr));
  const undone = inTransaction(undo);
  if (undone.status !== 0) fail(undone.stderr);
  expect("the schema rollback keeps existing records", same());
  expect("the schema rollback restores the 0184 schema", schema() === original);
  // The hosted release applies all five in one transaction.
  const release = marketMigrationSql();
  const brokenRelease = psql(release.replace("notify pgrst", "select 1/0;\nnotify pgrst"));
  expect("a failed release transaction leaves the 0184 schema", brokenRelease.status !== 0 && schema() === original
    && query("select max(version) from supabase_migrations.schema_migrations") === baselineVersion);
  const released = psql(release);
  if (released.status !== 0) fail(released.stderr);
  expect("the release transaction applies all five and keeps existing records", same()
    && query(`select (select count(*) from public.driver_markets) = (select count(*) from public.drivers)
      and (select count(*) from public.market_zips) = 1042`) === "t");
  expect("a second release transaction is refused", /not at migration 0184/.test(psql(release).stderr));
  expect("the release guard accepts the result", query(multiMarketProbeSql()).endsWith("multi-market-ready"));
}

// Rehearses the maintenance release, the assignment hold, rollback, and the Dallas and Vault procedures.
function rehearseMaintenance() {
  if (query("select max(version) from supabase_migrations.schema_migrations") !== baselineVersion
    || query("select count(*) from public.drivers") !== "0") {
    fail("Start a fresh stack with: reset --through 0184");
  }
  const script = (name) => readFileSync(join(root, "scripts", "sql", name), "utf8");
  const run = (input) => {
    const result = psql(input);
    if (result.status !== 0) fail(result.stderr);
    return result.stdout.trim();
  };
  const latest = () => query("select max(version) from supabase_migrations.schema_migrations");
  const schema = () => query(`select md5(string_agg(x, '|' order by x)) from (
    select replace(pg_get_functiondef(oid), chr(13), '') || coalesce((select string_agg(a::text, ',' order by a::text) from unnest(proacl) a), '') x
    from pg_proc where pronamespace = 'public'::regnamespace
    union all select pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
    union all select table_name || column_name || udt_name from information_schema.columns where table_schema = 'public'
    union all select tablename || policyname || coalesce(qual, '') || coalesce(with_check, '') from pg_policies where schemaname in ('public', 'storage')
    union all select conname from pg_constraint where connamespace = 'public'::regnamespace) s`);
  const records = () => query(`select md5(string_agg(name || ${tableFingerprint}, ',' order by name) || ${accessFingerprint}) from rehearsal.maintenance_tables`);

  run(script("market-rehearsal.sql"));
  run(marketMigrationSql());
  const release = maintenanceMigrationSql();
  const last = maintenanceVersions.at(-1);
  const quiet = () => run(script("release-quiet-check.sql")).replaceAll("\r", "");
  expect("an active real booking stops the release", quiet().startsWith("active_real_bookings|1\n")
    && /a real booking is active/.test(psql(release).stderr) && latest() === "0189");
  run(`update public.jobs set status = 'cancelled', payment_status = 'none', payment_due_at = null where id = rehearsal.u(103);
    update public.drivers set terms_version = 'driver-terms-v2', terms_accepted_at = now() - interval '20 days' where profile_id = rehearsal.u(10);
    update public.drivers set terms_version = 'driver-terms-v1', terms_accepted_at = now() - interval '60 days' where profile_id = rehearsal.u(11);
    insert into public.sms_consents (profile_id, disclosure_version, source, opted_out_at) values (rehearsal.u(11), '2026-11-26', 'login', now() - interval '3 days');
    insert into public.sms_threads (phone, profile_id) values ('+15551850011', rehearsal.u(11));
    create table rehearsal.maintenance_tables as select tablename::text as name from pg_tables where schemaname = 'public';`);
  const original = schema();
  const before = records();
  expect("the quiet check reports no active booking", quiet() === "active_real_bookings|0\nassignment_hold|off\nschema|0189");

  expect("the release guard refuses the database before the migrations", psql(maintenanceProbeSql()).status !== 0);
  const tampered = psql(release.replace("set constraints all immediate;", "update public.drivers set license_expires = current_date where profile_id = rehearsal.u(10);\nset constraints all immediate;"));
  expect("a change to an existing record stops the release", /existing records changed.*drivers/.test(tampered.stderr));
  const broken = psql(release.replace("notify pgrst", "select 1/0;\nnotify pgrst"));
  expect("a failed release leaves the 0189 schema and records", broken.status !== 0 && latest() === "0189" && schema() === original && records() === before);

  const started = Date.now();
  expect(`the release transaction applies 0190-${last}`, run(release).endsWith("maintenance migrations applied") && latest() === last);
  console.log(`  took ${((Date.now() - started) / 1000).toFixed(1)}s`);
  expect("the assignment hold is on", quiet() === `active_real_bookings|0\nassignment_hold|on\nschema|${last}`);
  const assign = `begin; select rehearsal.as_user(10); select public.submit_offer(rehearsal.u(100), 'accept', null, ''); select rehearsal.clear_auth();
    select rehearsal.as_user(2); select public.choose_offer((select id from public.job_offers where job_id = rehearsal.u(100)));
    select 'booked=' || status from public.jobs where id = rehearsal.u(100); rollback;`;
  const held = psql(assign);
  expect("a new booking is refused during the hold", /paused for a short maintenance update/.test(held.stderr) || fail(held.stderr || held.stdout));
  const other = psql(`begin; select rehearsal.make_job(150, 2, 'Dallas, 30132');
    update public.jobs set updated_at = now() where id = rehearsal.u(102); rollback;`);
  expect("new requests and history updates still work during the hold", other.status === 0 || fail(other.stderr));
  expect("the release guard accepts the result during the hold", run(maintenanceProbeSql()).endsWith("maintenance-ready"));
  expect("the hold can be lifted", run(liftHoldSql()).endsWith("assignment hold lifted") && quiet().includes("assignment_hold|off"));
  expect("lifting the hold twice is refused", /hold is not on/.test(psql(liftHoldSql()).stderr));
  const booked = psql(assign);
  expect("bookings work again after the hold", booked.stdout.includes("booked=assigned") || fail(booked.stderr || booked.stdout));
  expect("both hold changes are audited", query("select count(*) from public.audit_log where action like 'release_assignment_hold_%'") === "2");
  run("delete from public.audit_log where action like 'release_assignment_hold_%'");
  expect("existing records, driver access, coverage, and pricing are unchanged", records() === before);
  expect("no driver's browsing or eligibility changed", query(`select count(*) from rehearsal.access_before b
    where b.sees is distinct from rehearsal.sees(b.n, 100) or b.eligible is distinct from rehearsal.eligible(b.n, 100)`) === "0");
  expect("terms history keeps each version and time", query(`select count(*) from public.driver_terms_acceptances a join public.drivers d on d.profile_id = a.driver_id
    where a.version = d.terms_version and a.accepted_at = d.terms_accepted_at`) === "2");
  expect("an existing SMS opt-out is carried over and enforced", query(`select public.sms_opt_out_since(null, '+15551850011') is not null
    and (select count(*) from public.sms_opt_outs where profile_id = rehearsal.u(11) and restored_at is null) = 1`) === "t");
  expect("a second release transaction is refused", /not at migration 0189/.test(psql(release).stderr));
  expect("the release guard accepts the result", run(maintenanceProbeSql()).endsWith("maintenance-ready"));
  expect("the earlier market check still passes", psql(script("market-verify.sql")).status === 0);

  const privacy = `select rehearsal.as_user(10); set local role authenticated;
    select 'privacy=' || (select count(*) from public.jobs) || (select count(*) from public.job_private) || (select count(*) from public.driver_jobs());
    reset role; select rehearsal.clear_auth();`;
  expect("the driver reads history only through the approved function", run(`begin; ${privacy} rollback;`).includes("privacy=001"));

  const undo = (versions) => [...versions].reverse()
    .map((v) => `${readFileSync(join(root, "supabase", "rollbacks", `${v}_rollback.sql`), "utf8")}\n;\n`).join("");
  const partial = psql(`begin;\n${undo(maintenanceVersions.filter((v) => v !== "0190" && v !== "0196"))}\n${privacy}\nrollback;`);
  expect("the other migrations can be undone with privacy protections kept", partial.stdout.includes("privacy=001") || fail(partial.stderr || partial.stdout));
  const undone = inTransaction(`${undo(maintenanceVersions)}\ndelete from supabase_migrations.schema_migrations where version > '0189';`);
  if (undone.status !== 0) fail(undone.stderr);
  expect("the local full rollback restores the 0189 schema and records", schema() === original && records() === before);
  run(release);
  run(liftHoldSql());
  run("delete from public.audit_log where action like 'release_assignment_hold_%'");
  expect("the release applies again after a rollback", latest() === last && records() === before);

  const open = script("dallas-recruitment-open.sql");
  const placeholder = "<REPLACE WITH WHO APPROVED AND WHY>";
  expect("opening Dallas without an approval reason is refused", /replace the placeholder/.test(psql(open).stderr));
  expect("opening Dallas without the legal review confirmation is refused",
    /start the approval with this confirmation/.test(psql(open.replace(placeholder, "Local rehearsal approval only")).stderr));
  run(open.replace(placeholder, "I confirm the revised terms and recruitment-stage legal requirements were reviewed. Local rehearsal approval only"));
  run(script("dallas-recruitment-verify.sql"));
  expect("Dallas opens for recruitment only", true);
  expect("Dallas requests cannot be opened during recruitment",
    psql("update public.markets set requests_open = true where slug = 'dallas-fort-worth'").status !== 0);
  run(script("dallas-recruitment-rollback.sql"));
  run(script("dallas-recruitment-rollback.sql"));
  expect("the Dallas rollback relocks the market and can be repeated", query("select activation_locked and not recruitment_open from public.markets where slug = 'dallas-fort-worth'") === "t");

  const vault = script("configure-phone-hmac.sql");
  expect("configuring the phone secret without a reason is refused", psql(vault).status !== 0);
  const configured = run(`begin;\ndelete from vault.secrets where name = 'phone_hmac_secret';\n${vault.replace("REPLACE_THIS_WITH_YOUR_REASON", "Local rehearsal approval only")}\nselect public.phone_protection_state();\nrollback;`);
  expect("the phone secret procedure reports only status", /^t\|t\|0\r?\nready$/.test(configured));
}

function seed() {
  execFileSync(process.execPath, [join(root, "scripts", "seed-local.mjs")], { cwd: root, env: localEnv(), stdio: "inherit" });
}

function serve(env, cwd = root) {
  // Next.js would fill any unset value from these files.
  if ([".env", ".env.local", ".env.development", ".env.development.local"].some((name) => existsSync(join(cwd, name)))) {
    fail("This checkout has a .env file that Next.js would load. Use a checkout without one.");
  }
  return spawn(process.execPath, [join(cwd, "node_modules/next/dist/bin/next"), "dev", "--hostname", "127.0.0.1", "--port", appPort], {
    cwd,
    env,
    stdio: "inherit",
  });
}

async function e2e(filter, previousApp, variant = "1", only) {
  // Older specs write straight to the shared database.
  if (!/^(market(-compat|s\.spec)?|maintenance\.spec)$/.test(filter)) fail("Use markets.spec, market-compat, market, or maintenance.spec.");
  const env = localEnv();
  // Repeated runs would otherwise hit the sign-in limit.
  query("delete from public.rate_limit_events");
  if (previousApp) env.PICKUPLY_PREVIOUS_APP = variant;
  const server = serve(env, previousApp ? resolve(previousApp) : root);
  try {
    for (let attempt = 0; ; attempt += 1) {
      if (server.exitCode !== null || attempt > 120) throw new Error("The app did not start.");
      if (await fetch(`http://127.0.0.1:${appPort}/login`).then((r) => r.ok, () => false)) break;
      await new Promise((done) => setTimeout(done, 1000));
    }
    const config = join(workdir, "playwright.config.cjs");
    writeFileSync(config, `module.exports = ${JSON.stringify({
      testDir: join(root, "e2e-local"),
      workers: 1,
      reporter: "list",
      timeout: 240000,
      expect: { timeout: 45000 },
      outputDir: join(workdir, "e2e-results"),
      use: { baseURL: `http://127.0.0.1:${appPort}`, viewport: { width: 1280, height: 900 } },
    })};`);
    const code = await new Promise((done) => {
      spawn(process.execPath, [join(root, "node_modules/@playwright/test/cli.js"), "test", "-c", config, `e2e-local[\\\\/][^\\\\/]*(${filter})`, ...(only ? ["-g", only] : [])], { cwd: root, env, stdio: "inherit" })
        .on("exit", done);
    });
    process.exitCode = code ?? 1;
  } finally {
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(server.pid), "/T", "/F"]);
    else server.kill();
  }
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const at = rest.indexOf("--through");
  const through = at >= 0 ? rest[at + 1] : "9999";
  if (command === "start") {
    stage(baselineVersion);
    const result = cli(["start", "-x", "studio,postgres-meta,imgproxy,edge-runtime,logflare,vector,supavisor,mailpit"]);
    if (result.status !== 0) fail(`${result.stdout}${result.stderr}`);
    loadBaseline();
    migrate(through);
  } else if (command === "migrate") migrate(through);
  else if (command === "status") report();
  else if (command === "sql") console.log(query(readFileSync(rest[0], "utf8")));
  else if (command === "test") runTests(rest[0]);
  else if (command === "reset") reset(through);
  else if (command === "rehearse") rehearse();
  else if (command === "rehearse-maintenance") rehearseMaintenance();
  else if (command === "seed") seed();
  else if (command === "dev") serve(localEnv());
  else if (command === "e2e") await e2e(rest[0] ?? "markets.spec", rest[1] === "--app" ? rest[2] : undefined, rest[3] === "--as" ? rest[4] : undefined, rest[1] === "--only" ? rest[2] : undefined);
  else if (command === "stop" || command === "destroy") {
    if (!existsSync(workdir)) fail("There is no isolated stack.");
    execFileSync("supabase", ["stop", "--project-id", projectId, "--workdir", workdir, ...(command === "destroy" ? ["--no-backup"] : [])], { stdio: "inherit" });
    if (command === "destroy") rmSync(workdir, { recursive: true, force: true });
  } else fail("Commands: start, migrate, reset, status, sql, test, rehearse, rehearse-maintenance, seed, dev, e2e, stop, destroy");
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/scripts/isolated-db.mjs")) await main();
