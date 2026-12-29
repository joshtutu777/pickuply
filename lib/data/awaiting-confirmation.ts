import "server-only";

import { services } from "@/lib/constants";
import { getAssignedDriverCard } from "@/lib/data/driver-card";
import { createClient } from "@/lib/supabase/server";
import { embeddedTimeZone } from "@/lib/time/zone";

export type AwaitingDelivery = {
  jobId: string;
  serviceName: string;
  detail: string;
  deliveredAt: string;
  timeZone?: string;
  driverFirstName: string | null;
  driverPhotoUrl: string | null;
  dropoffPhotoUrl: string | null;
};

export async function listAwaitingDeliveries(): Promise<AwaitingDelivery[]> {
  try {
    const supabase = await createClient();
    const { data: auth } = await supabase.auth.getUser();
    if (!auth.user) return [];
    const { data, error } = await supabase
      .from("jobs")
      .select("id, service, description, pickup_area, dropoff_area, delivered_at, payment_status, markets(timezone)")
      .eq("customer_id", auth.user.id)
      .eq("status", "delivered")
      .is("customer_confirmed_at", null)
      .order("delivered_at", { ascending: true });
    if (error || !data) return [];
    const waiting = data.filter(
      (job) => job.delivered_at && job.payment_status !== "captured" && job.payment_status !== "paid" && job.payment_status !== "refunded",
    );
    return Promise.all(waiting.map((job) => cardFor(job.id, job)));
  } catch {
    return [];
  }
}

export async function awaitingDeliveryFor(jobId: string): Promise<AwaitingDelivery | null> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("jobs")
      .select("id, service, description, pickup_area, dropoff_area, delivered_at, payment_status, markets(timezone), status, customer_confirmed_at")
      .eq("id", jobId)
      .maybeSingle();
    if (error || !data || data.status !== "delivered" || data.customer_confirmed_at || !data.delivered_at) return null;
    if (data.payment_status === "captured" || data.payment_status === "paid" || data.payment_status === "refunded") return null;
    return cardFor(jobId, data);
  } catch {
    return null;
  }
}

async function cardFor(
  jobId: string,
  job: { service: string; description: string | null; pickup_area: string | null; dropoff_area: string | null; delivered_at: string; markets?: unknown },
): Promise<AwaitingDelivery> {
  const supabase = await createClient();
  const [driver, photo] = await Promise.all([getAssignedDriverCard(jobId), dropoffUrl(supabase, jobId)]);
  const route = [job.pickup_area, job.dropoff_area].filter(Boolean).join(" to ");
  return {
    jobId,
    serviceName: services.find((item) => item.id === job.service)?.name ?? "Delivery",
    detail: [route, job.description].filter(Boolean).join(". "),
    deliveredAt: job.delivered_at,
    timeZone: embeddedTimeZone(job.markets),
    driverFirstName: driver?.firstName ?? null,
    driverPhotoUrl: driver?.photoUrl ?? null,
    dropoffPhotoUrl: photo,
  };
}

async function dropoffUrl(
  supabase: Awaited<ReturnType<typeof createClient>>,
  jobId: string,
): Promise<string | null> {
  const { data } = await supabase
    .from("job_photos")
    .select("storage_path")
    .eq("job_id", jobId)
    .eq("stage", "dropoff")
    .order("created_at", { ascending: false })
    .limit(1);
  const path = data?.[0]?.storage_path;
  if (!path) return null;
  const signed = await supabase.storage.from("job-photos").createSignedUrl(path, 300);
  return signed.data?.signedUrl ?? null;
}
