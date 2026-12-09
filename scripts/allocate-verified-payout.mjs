// Dry-run a reviewed historical allocation against the local database only.
// It does not create a payment, transfer, refund, or bank payout.
// Pass --execute only after a separate review, and only on 127.0.0.1:54322.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const localHost = "127.0.0.1";
const localPort = "54322";

function fail(message) {
  console.error(message);
  process.exit(1);
}

function arg(name) {
  const prefix = `--${name}=`;
  const found = process.argv.find((item) => item.startsWith(prefix));
  return found ? found.slice(prefix.length) : "";
}

const payoutId = arg("payout");
const ledgerIds = arg("ledgers").split(",").filter(Boolean);
const amounts = arg("amounts").split(",").filter(Boolean);
const transfers = arg("transfers").split(",").filter(Boolean);
const accountId = arg("account");
const expectedCents = arg("cents");
const mode = arg("mode");
const execute = process.argv.includes("--execute");

if (process.argv.some((item) => /supabase\.co|pooler|amazonaws|6543/.test(item))) {
  fail("Refusing a non-local database.");
}
if (!/^po_[A-Za-z0-9]+$/.test(payoutId)) fail("Pass --payout=po_...");
if (!/^acct_[A-Za-z0-9]+$/.test(accountId)) fail("Pass --account=acct_...");
if (!/^\d+$/.test(expectedCents)) fail("Pass --cents= as an integer.");
if (mode !== "live" && mode !== "test") fail("Pass --mode=live or --mode=test.");
if (ledgerIds.length === 0 || ledgerIds.length !== amounts.length || ledgerIds.length !== transfers.length) {
  fail("Pass the same number of --ledgers, --amounts, and --transfers.");
}
if (ledgerIds.some((id) => !/^[0-9a-f-]{36}$/i.test(id))) fail("A ledger id is not valid.");
if (amounts.some((amount) => !/^\d+$/.test(amount))) fail("An amount is not an integer.");
if (transfers.some((id) => !/^tr_[A-Za-z0-9]+$/.test(id))) fail("A transfer id is not valid.");

const sql = readFileSync(path.join(process.cwd(), "scripts/sql/allocate-verified-payout.sql"), "utf8");
const ledgerSql = ledgerIds.map((id) => `'${id}'`).join(", ");
const amountSql = amounts.join(", ");
const transferSql = transfers.map((id) => `'${id}'`).join(", ");
const statement = `
begin;
${sql}
select public.allocate_verified_historical_payout(
  '${payoutId}',
  array[${ledgerSql}]::uuid[],
  array[${amountSql}],
  array[${transferSql}],
  '${accountId}',
  ${expectedCents},
  ${mode === "live"},
  ${execute ? "true" : "false"}
);
${execute ? "commit;" : "rollback;"}
`;

if (localHost !== "127.0.0.1" || localPort !== "54322") fail("Refusing a non-local database.");
const result = spawnSync(
  "docker",
  ["exec", "-i", "supabase_db_pickuply", "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"],
  { encoding: "utf8", input: statement },
);
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.status !== 0) process.exit(result.status ?? 1);
