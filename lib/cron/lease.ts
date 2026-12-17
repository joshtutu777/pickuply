import "server-only";

import { leaseFailureClaim } from "@/lib/cron/lease-error";
import { leaseSecondsFor } from "@/lib/cron/supervisor.mjs";
import { createServiceClient } from "@/lib/supabase/service";

export { leaseSecondsFor };

export type LeaseClaim = "claimed" | "held" | "unavailable";

/** The lease is an overlap lock. Each job still has its own idempotency key or claim. */
export async function claimSchedulerLease(job: string, owner: string, ttlSeconds: number): Promise<LeaseClaim> {
  try {
    const supabase = createServiceClient();
    const { data, error } = await supabase.rpc("claim_scheduler_lease", {
      target_job: job,
      target_owner: owner,
      target_ttl_seconds: ttlSeconds,
    });
    if (error) return leaseFailureClaim(error);
    return data === true ? "claimed" : "held";
  } catch {
    return "unavailable";
  }
}

export async function releaseSchedulerLease(job: string, owner: string): Promise<void> {
  try {
    const supabase = createServiceClient();
    await supabase.rpc("release_scheduler_lease", {
      target_job: job,
      target_owner: owner,
    });
  } catch {
    // An expired lease can be taken by the next run.
  }
}
