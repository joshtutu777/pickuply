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

export type DriverJob = {
  id: string;
  service: string;
  status: string;
  pricing_method: string;
  pickup_area: string;
  dropoff_area: string | null;
  driver_pay_cents: number | null;
  platform_fee_cents: number | null;
  dump_fee_cents: number | null;
  payment_status: string | null;
  payment_due_at: string | null;
  require_disposal_receipt: boolean;
  has_dump_receipt: boolean;
  no_show_pending: boolean;
  created_at: string;
  updated_at: string;
  dropoff_arrived_at: string | null;
  test_retired_at: string | null;
  timezone: string | null;
  /** False once the 24-hour period for addresses, photos, and messages has ended. */
  access_open: boolean;
};

const rowsOf = (data: unknown) => (Array.isArray(data) ? (data as Record<string, unknown>[]) : []);

/** The signed-in driver's jobs, newest first. Drivers cannot read the jobs table. */
export async function loadDriverJobs(client: RpcClient, jobId?: string): Promise<{ jobs: DriverJob[]; failed: boolean }> {
  const { data, error } = await client.rpc("driver_jobs", { target_job: jobId ?? null });
  if (error) return { jobs: [], failed: true };
  return {
    failed: false,
    jobs: rowsOf(data).map((row) => ({
      id: String(row.id),
      service: String(row.service),
      status: String(row.status),
      pricing_method: String(row.pricing_method),
      pickup_area: text(row.pickup_area) ?? "",
      dropoff_area: text(row.dropoff_area),
      driver_pay_cents: num(row.driver_pay_cents),
      platform_fee_cents: num(row.platform_fee_cents),
      dump_fee_cents: num(row.dump_fee_cents),
      payment_status: text(row.payment_status),
      payment_due_at: text(row.payment_due_at),
      require_disposal_receipt: row.require_disposal_receipt === true,
      has_dump_receipt: row.has_dump_receipt === true,
      no_show_pending: row.no_show_pending === true,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
      dropoff_arrived_at: text(row.dropoff_arrived_at),
      test_retired_at: text(row.test_retired_at),
      timezone: text(row.timezone),
      access_open: row.access_open === true,
    })),
  };
}

export async function loadDriverTip(client: RpcClient, jobId: string) {
  const { data } = await client.rpc("driver_job_tips", { target_job: jobId });
  const row = rowsOf(data)[0];
  if (!row) return null;
  return {
    amount_cents: num(row.amount_cents) ?? 0,
    status: String(row.status),
    paid_at: text(row.paid_at),
    refunded_cents: num(row.refunded_cents) ?? 0,
  };
}

/** What evidence was submitted and when, without the images. */
export async function loadDriverEvidence(client: RpcClient, jobId: string) {
  const { data } = await client.rpc("driver_job_evidence", { target_job: jobId });
  return rowsOf(data).map((row) => ({
    id: String(row.id),
    stage: String(row.stage),
    recordedAt: String(row.recorded_at),
  }));
}

type SupportJob = { id: string; service: string; status: string; pickup_area: string; updated_at: string };

/** Jobs a person may mention to support, as a customer or as the assigned driver. */
export function mergeSupportJobs(own: SupportJob[] | null, driven: DriverJob[], limit = 20): SupportJob[] {
  const jobs = new Map<string, SupportJob>();
  for (const { id, service, status, pickup_area, updated_at } of [...(own ?? []), ...driven]) {
    jobs.set(id, { id, service, status, pickup_area, updated_at });
  }
  return [...jobs.values()].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)).slice(0, limit);
}

export function withUnit(address: string, unit: string | null): string {
  return unit ? `${address} (Unit ${unit})` : address;
}
