import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { leaseFailureClaim } from "./lease-error";
import { executionBehind, schedulerStatusText } from "./health";
import { containerJobs, createScheduler, databaseSchedules, jobIsDue, leaseSecondsFor, schedulerEnabled } from "./supervisor.mjs";
import { quietWindow } from "../communications/sms";

test("the container scheduler stays off unless the flag is exactly true", () => {
  assert.equal(schedulerEnabled({} as unknown as NodeJS.ProcessEnv), false);
  assert.equal(schedulerEnabled({ SCHEDULER_ENABLED: "false" } as unknown as NodeJS.ProcessEnv), false);
  assert.equal(schedulerEnabled({ SCHEDULER_ENABLED: "1" } as unknown as NodeJS.ProcessEnv), false);
  assert.equal(schedulerEnabled({ SCHEDULER_ENABLED: "true" } as unknown as NodeJS.ProcessEnv), true);
});

test("lease times match on the route and in the container supervisor", () => {
  for (const job of containerJobs) {
    assert.equal(leaseSecondsFor(job.name), job.leaseSeconds);
  }
  assert.equal(leaseSecondsFor("payment-deadlines"), 240);
  assert.equal(leaseSecondsFor("auto-complete"), 600);
  assert.equal(leaseSecondsFor("transfers"), 600);
  assert.equal(leaseSecondsFor("payouts"), 600);
  assert.equal(leaseSecondsFor("payout-recovery"), 600);
});

test("the container does not start jobs that already have a database timer", () => {
  assert.deepEqual(containerJobs.map((job) => job.name), ["sms", "replacement-authorization"]);
  assert.equal(databaseSchedules[0]?.name, "funnel-retention");
  assert.equal(leaseSecondsFor("funnel-retention"), databaseSchedules[0]?.leaseSeconds);
  assert.equal(leaseSecondsFor("notifications"), 240);
});

test("the daily cleanup stays at 04:00 UTC through both daylight-saving changes", () => {
  const funnel = databaseSchedules[0];
  assert.ok(funnel);
  const spring = new Date("2026-03-08T04:02:00.000Z");
  const fall = new Date("2026-11-01T04:02:00.000Z");
  assert.equal(jobIsDue(funnel, spring, null), true);
  assert.equal(jobIsDue(funnel, fall, null), true);
  assert.equal(jobIsDue(funnel, spring, spring), false);
  assert.equal(jobIsDue(funnel, new Date("2026-03-08T04:11:00.000Z"), null), false);
  assert.equal(quietWindow(spring).allowed, false);
  assert.equal(quietWindow(fall).allowed, false);
  assert.equal(quietWindow(new Date("2026-07-15T16:00:00.000Z")).allowed, true);
});

test("a second owner waits, and an expired lease can be recovered", () => {
  const leases = new Map<string, { owner: string; expiresAt: number }>();
  const claim = (owner: string, now: number) => {
    const row = leases.get("sms");
    if (!row || row.expiresAt <= now || row.owner === owner) {
      leases.set("sms", { owner, expiresAt: now + 70_000 });
      return true;
    }
    return false;
  };
  assert.equal(claim("owner-a", 0), true);
  assert.equal(claim("owner-b", 1_000), false);
  assert.equal(claim("owner-a", 2_000), true);
  assert.equal(claim("owner-b", 80_000), true);
});

test("a missing lease function does not block the job, and another database error does", () => {
  assert.equal(leaseFailureClaim({ code: "PGRST202", message: "Could not find the function" }), "unavailable");
  assert.equal(leaseFailureClaim({ message: "schema cache" }), "unavailable");
  assert.equal(leaseFailureClaim({ code: "42501", message: "permission denied" }), "held");
});

test("the database lease is atomic and expires", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0173_scheduler_lease.sql", import.meta.url), "utf8");
  assert.match(sql, /on conflict \(job_name\) do update/);
  assert.match(sql, /lease\.expires_at <= now\(\)/);
  assert.match(sql, /lease\.owner_id = excluded\.owner_id/);
  assert.match(sql, /coalesce\(claimed = target_owner, false\)/);
  assert.match(sql, /target_ttl_seconds < 15 or target_ttl_seconds > 3600/);
});

test("job idempotency stays in each payment path, separate from the lease", () => {
  const root = new URL("../", import.meta.url);
  const capture = readFileSync(new URL("payments/capture.ts", root), "utf8");
  const transfer = readFileSync(new URL("payments/transfer-stripe.ts", root), "utf8");
  const payouts = readFileSync(new URL("payments/payouts.ts", root), "utf8");
  const replacement = readFileSync(new URL("payments/replacement-runner.ts", root), "utf8");
  const deadlines = readFileSync(new URL("../../app/api/cron/payment-deadlines/route.ts", import.meta.url), "utf8");
  assert.match(capture, /idempotencyKey: `capture:\$\{row\.payment_intent_id\}:full`/);
  assert.match(transfer, /idempotencyKey !== input\.entryId/);
  assert.match(payouts, /idempotencyKey: input\.idempotencyKey/);
  assert.match(replacement, /idempotencyKey: `replacement-auth:\$\{input\.requestId\}:\$\{input\.amountCents\}`/);
  assert.match(deadlines, /idempotencyKey: `cancel-deadline:\$\{row\.payment_intent_id\}`/);
});

test("a locked temporary site still accepts the scheduler's own call", async () => {
  let header = "";
  const scheduler = createScheduler({
    jobs: [containerJobs[0]],
    enabled: true,
    secret: "test-secret",
    lock: "temporary-lock",
    origin: "http://127.0.0.1:3000",
    fetchImpl: async (_url: string, init: { headers: Record<string, string> }) => {
      header = init.headers["x-pickuply-lock"];
      return new Response("ok");
    },
  });
  await scheduler.tick(containerJobs[0], new Date());
  assert.equal(header, "temporary-lock");
});

test("a dispatch is not treated as a finished application run", () => {
  const dispatchAt = "2026-12-17T12:00:00.000Z";
  const older = "2026-12-17T11:00:00.000Z";
  assert.equal(executionBehind(dispatchAt, older), true);
  assert.equal(executionBehind(dispatchAt, "2026-12-17T12:00:02.000Z"), false);
  assert.equal(
    schedulerStatusText({
      dispatchAt,
      dispatchSucceeded: true,
      executionAt: older,
      executionSucceeded: true,
    }),
    "The timer fired, and the application did not finish.",
  );
  assert.equal(
    schedulerStatusText({
      dispatchAt,
      dispatchSucceeded: true,
      executionAt: "2026-12-17T12:00:02.000Z",
      executionSucceeded: true,
    }),
    "The application finished.",
  );
});

test("a disabled scheduler does not call a job", async () => {
  let calls = 0;
  const scheduler = createScheduler({
    jobs: containerJobs,
    enabled: false,
    secret: "test-secret",
    origin: "http://127.0.0.1:3000",
    fetchImpl: async () => {
      calls += 1;
      return new Response("ok");
    },
  });
  const result = await scheduler.tick(containerJobs[0], new Date());
  assert.equal("skipped" in result && result.skipped, "disabled");
  assert.equal(calls, 0);
  assert.equal(scheduler.status().enabled, false);
});

test("one local run blocks a second until the first finishes", async () => {
  const scheduler = createScheduler({
    jobs: [containerJobs[0]],
    enabled: true,
    secret: "test-secret",
    origin: "http://127.0.0.1:3000",
    fetchImpl: (_url: string, init: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  });
  const job = { ...containerJobs[0], timeoutMs: 30_000 };
  const first = scheduler.tick(job, new Date(0));
  const second = await scheduler.tick(job, new Date(60_000));
  assert.equal("skipped" in second && second.skipped, "local");
  scheduler.stop();
  const finished = await first;
  assert.equal("ok" in finished && finished.ok, false);
  assert.equal(scheduler.status().jobs[0]?.running, false);
});

test("shutdown aborts an in-flight job", async () => {
  const scheduler = createScheduler({
    jobs: [containerJobs[0]],
    enabled: true,
    secret: "test-secret",
    origin: "http://127.0.0.1:3000",
    fetchImpl: (_url: string, init: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  });
  const pending = scheduler.tick({ ...containerJobs[0], timeoutMs: 30_000 }, new Date());
  scheduler.stop();
  const finished = await pending;
  assert.equal("ok" in finished && finished.ok, false);
  assert.equal(scheduler.status().stopped, true);
});
