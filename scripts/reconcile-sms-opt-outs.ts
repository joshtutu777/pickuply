// Finds opt-outs in Twilio's message history and in stored inbound texts that
// Pickuply has not recorded. Run after migration 0199. It only reads from Twilio,
// sends nothing, never restores anyone, and prints counts only.
//   node --import tsx scripts/reconcile-sms-opt-outs.ts           (dry run)
//   node --import tsx scripts/reconcile-sms-opt-outs.ts --apply   (after owner approval)
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openOptOuts, readTwilioHistory, storedEvents, twilioEvents, type StoredInbound } from "../lib/sms/reconcile";
import { loadDotEnv } from "./digitalocean-credentials.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const env: Record<string, string | undefined> = { ...loadDotEnv(root), ...process.env };

function stop(message: string): never {
  console.error(`reconciliation stopped: ${message}`);
  process.exit(1);
}

const password = env.SUPABASE_DB_PASSWORD ?? "";
const keys = { sid: env.TWILIO_ACCOUNT_SID ?? "", token: env.TWILIO_AUTH_TOKEN ?? "", from: env.TWILIO_FROM_NUMBER ?? "" };

function sql(input: string, readOnly: boolean): string {
  const result = spawnSync(
    "docker",
    [
      "exec", "-i", "-e", "PGPASSWORD", "-e", `PGOPTIONS=-c statement_timeout=60000${readOnly ? " -c default_transaction_read_only=on" : ""}`,
      "supabase_db_pickuply", "psql",
      "host=aws-1-us-west-2.pooler.supabase.com port=5432 user=postgres.uyhithfdmphilleusiom dbname=postgres sslmode=require",
      "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
    ],
    // The connection pooler can ignore PGOPTIONS, so the limits are also set here.
    { input: `set statement_timeout = '60s';\n${readOnly ? "set default_transaction_read_only = on;\n" : ""}${input}`, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, PGPASSWORD: password } },
  );
  // Database errors can quote a phone number, so only the first line's kind is shown.
  if (result.status !== 0) stop(`the database refused the request (${(result.stderr ?? "").split("\n")[0].replace(/\+?\d{7,}/g, "[number]").replaceAll(password, "[hidden]")})`);
  return result.stdout.trim();
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--apply")) stop("use no arguments for a dry run, or --apply");
  const apply = args[0] === "--apply";
  if (!password || !keys.sid || !keys.token || !keys.from) {
    stop("SUPABASE_DB_PASSWORD, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER are required");
  }
  if (sql("select to_regprocedure('public.reconcile_sms_opt_outs(jsonb,boolean)') is not null;", true) !== "t") stop("migration 0199 is not applied");

  const history = await readTwilioHistory(keys);
  const stored = JSON.parse(sql(`select coalesce(jsonb_agg(jsonb_build_object('phone', t.phone, 'at', m.created_at, 'sid', m.provider_sid, 'body', m.body)), '[]')
    from public.sms_messages m join public.sms_threads t on t.id = m.thread_id where m.direction = 'in';`, true)) as StoredInbound[];
  const evidence = openOptOuts([...twilioEvents(history.messages, history.senders), ...storedEvents(stored)]);
  const encoded = Buffer.from(JSON.stringify(evidence)).toString("base64");
  const counts = sql(`select public.reconcile_sms_opt_outs(convert_from(decode('${encoded}', 'base64'), 'UTF8')::jsonb, ${apply});`, !apply);
  console.log(`Twilio messages read: ${history.messages.length}. Senders: ${history.senders.size}. Stored inbound texts read: ${stored.length}.`);
  console.log(counts);
}

main().catch((error: unknown) => stop(error instanceof Error ? error.message : "unknown error"));
