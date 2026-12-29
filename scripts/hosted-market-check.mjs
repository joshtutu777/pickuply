// Runs one of the read-only market checks against the hosted database.
//   node scripts/hosted-market-check.mjs reconciliation|verify|monitor|maintenance|quiet
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDotEnv } from "./digitalocean-credentials.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const files = { reconciliation: "market-reconciliation.sql", verify: "market-verify.sql", monitor: "market-monitor.sql", maintenance: "maintenance-verify.sql", quiet: "release-quiet-check.sql" };
const file = Object.hasOwn(files, process.argv[2] ?? "") ? files[process.argv[2]] : null;
if (!file) {
  console.error("Use: node scripts/hosted-market-check.mjs reconciliation|verify|monitor|maintenance|quiet");
  process.exit(1);
}
const password = loadDotEnv(process.cwd()).SUPABASE_DB_PASSWORD ?? "";
if (!password) {
  console.error("SUPABASE_DB_PASSWORD is not available.");
  process.exit(1);
}
const result = spawnSync(
  "docker",
  [
    "exec", "-i", "-e", "PGPASSWORD", "-e", "PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=60000",
    "supabase_db_pickuply", "psql",
    "host=aws-1-us-west-2.pooler.supabase.com port=5432 user=postgres.uyhithfdmphilleusiom dbname=postgres sslmode=require",
    "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
  ],
  {
    input: `set default_transaction_read_only = on;\nselect 'read_only=' || current_setting('transaction_read_only');\n${readFileSync(join(here, "sql", file), "utf8")}`,
    encoding: "utf8",
    env: { ...process.env, PGPASSWORD: password },
  },
);
process.stdout.write(result.stdout ?? "");
if (result.status !== 0) {
  process.stderr.write((result.stderr ?? "hosted check failed").replaceAll(password, "[hidden]"));
  process.exit(1);
}
