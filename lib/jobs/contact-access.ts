/**
 * Server-side rules for private job details. The database enforces the same
 * rules; these checks keep the app from asking for data it should not show.
 */

export type JobViewer = { userId: string; isAdmin: boolean };
export type JobParties = { customer_id: string | null; assigned_driver_id: string | null };

/** Only the customer who owns the job and an admin may open the full record. */
export function jobRecordAccess(viewer: JobViewer | null, job: JobParties): "full" | "driver" | "none" {
  if (!viewer?.userId) return "none";
  if (viewer.isAdmin || job.customer_id === viewer.userId) return "full";
  if (job.assigned_driver_id === viewer.userId) return "driver";
  return "none";
}

export type DriverJobDetails = {
  customer_name: string | null;
  pickup_address: string;
  pickup_unit: string | null;
  dropoff_address: string | null;
  dropoff_unit: string | null;
  access_notes: string | null;
  delivery_notes: string | null;
  pickup_lat: number | null;
  pickup_lng: number | null;
  dropoff_lat: number | null;
  dropoff_lng: number | null;
  visible_until: string | null;
};

type RpcClient = {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
};

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);
const num = (value: unknown) => (typeof value === "number" ? value : null);

/** Copies only the fields a driver may see, so an unexpected column never reaches the page. */
export async function loadDriverJobDetails(
  client: RpcClient,
  jobId: string,
): Promise<{ details: DriverJobDetails | null; failed: boolean }> {
  const { data, error } = await client.rpc("driver_job_details", { target_job: jobId });
  if (error) return { details: null, failed: true };
  const row = (Array.isArray(data) ? data[0] : null) as Record<string, unknown> | null | undefined;
  if (!row) return { details: null, failed: false };
  return {
    failed: false,
    details: {
      customer_name: text(row.customer_name),
      pickup_address: text(row.pickup_address) ?? "",
      pickup_unit: text(row.pickup_unit),
      dropoff_address: text(row.dropoff_address),
      dropoff_unit: text(row.dropoff_unit),
      access_notes: text(row.access_notes),
      delivery_notes: text(row.delivery_notes),
      pickup_lat: num(row.pickup_lat),
      pickup_lng: num(row.pickup_lng),
      dropoff_lat: num(row.dropoff_lat),
      dropoff_lng: num(row.dropoff_lng),
      visible_until: text(row.visible_until),
    },
  };
}

export async function loadDriverTimeline(client: RpcClient, jobId: string) {
  const { data } = await client.rpc("driver_job_timeline", { target_job: jobId });
  const rows = (Array.isArray(data) ? data : []) as { type: string; created_at: string; to_status: string | null }[];
  return rows.map((row) => ({ type: row.type, createdAt: row.created_at, toStatus: row.to_status }));
}

export function withUnit(address: string, unit: string | null): string {
  return unit ? `${address} (Unit ${unit})` : address;
}
