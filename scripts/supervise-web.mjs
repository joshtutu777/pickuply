import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createScheduler, schedulerEnabled, containerJobs } from "../lib/cron/supervisor.mjs";

const require = createRequire(import.meta.url);
const nextBin = require.resolve("next/dist/bin/next");
const child = spawn(process.execPath, [nextBin, "start"], {
  stdio: "inherit",
  env: process.env,
});

const port = process.env.PORT || "3000";
const scheduler = createScheduler({
  jobs: containerJobs,
  enabled: schedulerEnabled(),
  secret: process.env.CRON_SECRET ?? "",
  lock: process.env.SITE_LOCK ?? "",
  origin: `http://127.0.0.1:${port}`,
  fetchImpl: globalThis.fetch,
  log: (line) => console.log(line),
});
scheduler.start();

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  scheduler.stop();
  child.kill(signal);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

child.on("exit", (code) => {
  scheduler.stop();
  process.exit(code ?? 0);
});
