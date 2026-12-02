import Link from "next/link";
import { Suspense } from "react";
import { LoadingMain } from "@/components/loading-main";
import { ConfirmationQueue } from "@/components/admin/confirmation-queue";
import { DriverActionPanel } from "@/components/admin/reminder-panels";
import { requireAdmin } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";

export default function AttentionPage() {
  return (
    <Suspense fallback={<LoadingMain />}>
      <Attention />
    </Suspense>
  );
}

async function Attention() {
  await requireAdmin("/admin/attention");
  const supabase = await createClient();
  const queue = await supabase.rpc("admin_attention_queue");
  const rows = (queue.data ?? []) as { job_id: string; reason: string; pickup_area: string | null; dropoff_area: string | null }[];
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8">
      <p className="text-sm font-semibold tracking-wide text-brand uppercase">Admin</p>
      <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-ink">Late pickups</h1>
      <p className="mt-3 text-base text-ink">Assigned bookings that still need a driver, are past the pickup date, or have not started.</p>
      {queue.error ? <p role="alert" className="mt-4 text-base text-danger">The queue is not available yet.</p> : null}
      {!queue.error && rows.length === 0 ? <p className="mt-6 text-base text-muted">Nothing needs attention.</p> : null}
      <ul className="mt-4 grid gap-3">
        {rows.map((row) => (
          <li key={row.job_id}>
            <Link href={`/admin/requests/${row.job_id}`} className="block rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
              <p className="font-semibold text-ink">{row.reason}</p>
              <p className="mt-1 text-sm text-muted">{row.pickup_area ?? "Pickup"} to {row.dropoff_area ?? "drop-off"}</p>
            </Link>
          </li>
        ))}
      </ul>
      <h2 className="mt-8 text-2xl font-semibold text-ink">Awaiting confirmation</h2>
      <p className="mt-2 text-base text-ink">Deliveries the driver finished that the customer has not confirmed.</p>
      <ConfirmationQueue />
      <DriverActionPanel />
    </main>
  );
}
