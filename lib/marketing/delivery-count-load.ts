import "server-only";

import { unstable_cache } from "next/cache";
import { createServiceClient } from "@/lib/supabase/service";
import {
  countsAsNewDelivery,
  deliveriesCountedThrough,
  deliveryCountCacheSeconds,
  deliveryTotal,
  verifiedDeliveryBaseline,
} from "./delivery-count";

type PaymentRow = {
  captured_at: string | null;
  jobs: { status: string; is_test: boolean; payment_status: string } | { status: string; is_test: boolean; payment_status: string }[] | null;
};

function jobOf(row: PaymentRow) {
  const job = Array.isArray(row.jobs) ? row.jobs[0] : row.jobs;
  if (!job) return null;
  return {
    status: job.status,
    isTest: job.is_test,
    paymentStatus: job.payment_status,
    capturedAt: row.captured_at,
  };
}

async function newGenuineDeliveries(): Promise<number> {
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from("job_payments")
    .select("captured_at, jobs!inner(status, is_test, payment_status)")
    .gt("captured_at", deliveriesCountedThrough);
  if (error) throw new Error("delivery count could not be read");
  return ((data ?? []) as PaymentRow[]).filter((row) => {
    const job = jobOf(row);
    return job != null && countsAsNewDelivery(job);
  }).length;
}

const cachedNewDeliveries = unstable_cache(newGenuineDeliveries, ["public-delivery-count"], {
  revalidate: deliveryCountCacheSeconds,
});

/** The public deliveries total. A failed read keeps the verified starting count. */
export async function publicDeliveryCount(): Promise<number> {
  try {
    return deliveryTotal(await cachedNewDeliveries());
  } catch {
    return verifiedDeliveryBaseline;
  }
}
