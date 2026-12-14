const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CleanupTarget = {
  host: string;
  port: number;
};

export type CleanupRun = {
  runId: string;
  jobIds: string[];
};

export function createCleanupRun(): CleanupRun {
  return { runId: crypto.randomUUID(), jobIds: [] };
}

export function trackCleanupJob(run: CleanupRun, jobId: string): void {
  if (!JOB_ID.test(jobId)) throw new Error("Payment test cleanup can only track a job id from this run.");
  if (!run.jobIds.includes(jobId)) run.jobIds.push(jobId);
}

/** Cleanup runs only against the local demo database. */
export function assertLocalCleanupTarget(target: CleanupTarget): void {
  if (target.host !== "127.0.0.1" || target.port !== 54322) {
    throw new Error("Payment test cleanup refuses a non-local database.");
  }
}

/**
 * Deletes only the jobs this run created. A job that already existed is not named,
 * so its events, payouts, and conversation stay.
 */
export function cleanupSql(run: CleanupRun, target: CleanupTarget): string {
  assertLocalCleanupTarget(target);
  const jobIds = [...new Set(run.jobIds)];
  for (const jobId of jobIds) {
    if (!JOB_ID.test(jobId)) throw new Error("Payment test cleanup can only delete a job id from this run.");
  }
  if (jobIds.length === 0) return "select 1;";
  const jobs = jobIds.map((jobId) => `'${jobId}'`).join(", ");
  return `
    begin;
    alter table public.job_photos disable trigger job_photos_lock;
    update public.jobs set accepted_offer_id = null where id in (${jobs});
    delete from public.driver_payout_allocations
    where ledger_id in (select id from public.ledger_entries where job_id in (${jobs}));
    delete from public.recovery_obligations where job_id in (${jobs});
    delete from public.stripe_refunds where job_id in (${jobs});
    delete from public.refund_requests where job_id in (${jobs});
    delete from public.payment_attempts where job_id in (${jobs});
    delete from public.payment_sms_reminders where job_id in (${jobs});
    delete from public.job_payments where job_id in (${jobs});
    delete from public.ledger_entries where job_id in (${jobs});
    delete from public.message_attachments
    where thread_id in (select id from public.message_threads where job_id in (${jobs}));
    delete from public.messages
    where thread_id in (select id from public.message_threads where job_id in (${jobs}));
    delete from public.message_threads where job_id in (${jobs});
    delete from public.notifications where job_id in (${jobs});
    delete from public.job_events where job_id in (${jobs});
    delete from public.job_photos where job_id in (${jobs});
    delete from public.job_offers where job_id in (${jobs});
    delete from public.job_private where job_id in (${jobs});
    delete from public.job_pickup_windows where job_id in (${jobs});
    delete from public.job_disputes where job_id in (${jobs});
    delete from public.job_reports where job_id in (${jobs});
    delete from public.job_reviews where job_id in (${jobs});
    delete from public.job_tips where job_id in (${jobs});
    delete from public.card_disputes where job_id in (${jobs});
    delete from public.help_requests where job_id in (${jobs});
    delete from public.payouts where job_id in (${jobs});
    delete from public.jobs where id in (${jobs});
    alter table public.job_photos enable trigger job_photos_lock;
    commit;
  `;
}
