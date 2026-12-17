/** Jobs with no database timer. Notifications and funnel cleanup stay on the database timer. */
export const containerJobs = [
  {
    name: "sms",
    route: "/api/cron/sms",
    everyMs: 60_000,
    timeoutMs: 55_000,
    leaseSeconds: 70,
  },
  {
    name: "replacement-authorization",
    route: "/api/cron/replacement-authorization",
    everyMs: 5 * 60_000,
    timeoutMs: 50_000,
    leaseSeconds: 240,
  },
];

/** Kept for the existing 04:00 UTC cleanup. The container does not start this while the database timer exists. */
export const databaseSchedules = [
  {
    name: "funnel-retention",
    route: "/api/cron/funnel-retention",
    everyMs: null,
    utcHour: 4,
    utcWindowMinutes: 10,
    timeoutMs: 50_000,
    leaseSeconds: 900,
  },
];

export function schedulerEnabled(env = process.env) {
  return env.SCHEDULER_ENABLED === "true";
}

const routeLeaseSeconds = {
  sms: 70,
  notifications: 240,
  "replacement-authorization": 240,
  "funnel-retention": 900,
  "payment-deadlines": 240,
  "auto-complete": 600,
  transfers: 600,
  payouts: 600,
  "payout-recovery": 600,
};

export function leaseSecondsFor(jobName) {
  return routeLeaseSeconds[jobName] ?? null;
}

/** Daily funnel stays at 04:00 UTC, the same clock vercel.json uses. Quiet hours stay in the text sender. */
export function jobIsDue(job, now, lastStartedAt) {
  if (job.everyMs) {
    if (!lastStartedAt) return true;
    return now.getTime() - lastStartedAt.getTime() >= job.everyMs;
  }
  if (now.getUTCHours() !== job.utcHour || now.getUTCMinutes() >= job.utcWindowMinutes) return false;
  if (!lastStartedAt) return true;
  return lastStartedAt.toISOString().slice(0, 10) !== now.toISOString().slice(0, 10);
}

export function createScheduler(deps) {
  const running = new Set();
  const controllers = new Set();
  const lastStarted = new Map();
  const lastResult = new Map();
  const timers = [];
  let stopped = false;

  async function tick(job, now = new Date()) {
    if (stopped || !deps.enabled || !deps.secret) return { skipped: "disabled" };
    if (!jobIsDue(job, now, lastStarted.get(job.name) ?? null)) return { skipped: "wait" };
    if (running.has(job.name)) return { skipped: "local" };
    running.add(job.name);
    lastStarted.set(job.name, now);
    const controller = new AbortController();
    controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), job.timeoutMs);
    try {
      const headers = { authorization: `Bearer ${deps.secret}` };
      if (deps.lock) headers["x-pickuply-lock"] = deps.lock;
      const response = await deps.fetchImpl(`${deps.origin}${job.route}`, {
        headers,
        signal: controller.signal,
        cache: "no-store",
      });
      const result = { ok: response.ok, status: response.status, at: now.toISOString() };
      lastResult.set(job.name, result);
      deps.log?.(`scheduler ${job.name} ${result.ok ? "ok" : "failed"}`);
      return result;
    } catch {
      const result = { ok: false, status: 0, at: now.toISOString(), error: "timeout" };
      lastResult.set(job.name, result);
      deps.log?.(`scheduler ${job.name} timed out`);
      return result;
    } finally {
      clearTimeout(timer);
      running.delete(job.name);
      controllers.delete(controller);
    }
  }

  return {
    tick,
    start() {
      if (!deps.enabled) {
        deps.log?.("scheduler disabled");
        return;
      }
      if (!deps.secret) {
        deps.log?.("scheduler not started");
        return;
      }
      for (const job of deps.jobs) {
        const every = job.everyMs ?? 60_000;
        const timer = setInterval(() => {
          void tick(job);
        }, every);
        timer.unref?.();
        timers.push(timer);
        void tick(job);
      }
      deps.log?.("scheduler started");
    },
    stop() {
      stopped = true;
      for (const timer of timers) clearInterval(timer);
      for (const controller of controllers) controller.abort();
    },
    status() {
      return {
        enabled: deps.enabled === true,
        stopped,
        jobs: deps.jobs.map((job) => ({
          name: job.name,
          running: running.has(job.name),
          last: lastResult.get(job.name) ?? null,
        })),
      };
    },
  };
}
