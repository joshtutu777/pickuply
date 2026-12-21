import Link from "next/link";
import { PersonLink } from "@/components/admin/person-link";
import { nextConfirmationReminder } from "@/lib/jobs/delivery-confirmation";
import { formatEastern } from "@/lib/payments/payout-hold";
import { createClient } from "@/lib/supabase/server";

type WaitingRow = {
  id: string;
  customer_id: string;
  assigned_driver_id: string | null;
  delivered_at: string | null;
  payment_status: string | null;
  pickup_area: string | null;
  dropoff_area: string | null;
};

export async function ConfirmationQueue() {
  const supabase = await createClient();
  const jobs = await supabase
    .from("jobs")
    .select("id, customer_id, assigned_driver_id, delivered_at, payment_status, pickup_area, dropoff_area")
    .eq("status", "delivered")
    .is("customer_confirmed_at", null)
    .eq("is_test", false)
    .order("delivered_at", { ascending: true })
    .limit(30);
  if (jobs.error) return <p className="mt-4 text-danger">Deliveries awaiting confirmation are not available yet.</p>;
  const rows = (jobs.data ?? []) as WaitingRow[];
  if (rows.length === 0) return <p className="mt-4 text-base text-muted">No delivery is waiting for the customer to confirm.</p>;
  const ids = rows.map((row) => row.id);
  const peopleIds = [...new Set(rows.flatMap((row) => [row.customer_id, row.assigned_driver_id].filter(Boolean)))] as string[];
  const [people, disputes, reminders, settings, notices] = await Promise.all([
    supabase.from("profiles").select("id, full_name").in("id", peopleIds),
    supabase.from("job_disputes").select("job_id, resolved_at").in("job_id", ids),
    supabase.from("transactional_sms").select("job_id, kind, status, created_at, dedupe_key").in("job_id", ids).eq("kind", "delivery_confirm_reminder"),
    supabase.from("platform_settings").select("auto_complete_hours").eq("id", 1).maybeSingle(),
    supabase.from("notifications").select("job_id, sms_sent_at").in("job_id", ids).eq("kind", "delivered"),
  ]);
  const names = new Map((people.data ?? []).map((row) => [row.id as string, String(row.full_name ?? "")]));
  const hours = Number(settings.data?.auto_complete_hours ?? 24);
  const now = new Date().toISOString();
  return (
    <ul className="mt-4 grid gap-3">
      {rows.map((row) => {
        const openDispute = (disputes.data ?? []).some((item) => item.job_id === row.id && !item.resolved_at);
        const sent = (reminders.data ?? [])
          .filter((item) => item.job_id === row.id)
          .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
        const last = sent[sent.length - 1];
        const next = nextConfirmationReminder({
          deliveredAt: row.delivered_at,
          sentStages: sent.map((item) => String(item.dedupe_key).split(":").pop() ?? ""),
          now,
          stillWaiting: !openDispute && row.payment_status !== "captured",
          hours,
        });
        const notice = (notices.data ?? []).find((item) => item.job_id === row.id);
        const deadline = row.delivered_at ? new Date(new Date(row.delivered_at).getTime() + hours * 60 * 60_000).toISOString() : null;
        const waitingMs = row.delivered_at ? Date.now() - new Date(row.delivered_at).getTime() : 0;
        const waiting = row.delivered_at ? `${Math.max(0, Math.floor(waitingMs / 60000))} minutes` : "Unknown";
        const intervene = openDispute || (deadline != null && deadline <= now && row.payment_status !== "captured");
        return (
          <li key={row.id} className="rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
            <p className="font-semibold text-ink">
              <PersonLink id={row.customer_id} role="customer" name={names.get(row.customer_id)} fallback="Customer" />
              {" · "}
              {row.assigned_driver_id ? (
                <PersonLink id={row.assigned_driver_id} role="driver" name={names.get(row.assigned_driver_id)} fallback="Driver" />
              ) : (
                "No driver"
              )}
            </p>
            <p className="text-sm text-muted">{row.pickup_area ?? "Pickup"} to {row.dropoff_area ?? "drop-off"}</p>
            <p>Delivered {row.delivered_at ? formatEastern(row.delivered_at) : "time unavailable"}</p>
            <p>Waiting {waiting}</p>
            <p>Payment {row.payment_status ?? "unknown"}</p>
            <p>Automatic capture {deadline ? formatEastern(deadline) : "unavailable"}</p>
            <p>Last reminder {last ? `${last.status} ${formatEastern(String(last.created_at))}` : "none"}</p>
            <p>Next reminder {next ? `${next.id} ${formatEastern(next.at)}` : "none"}</p>
            <p>First text {notice?.sms_sent_at ? `accepted ${formatEastern(String(notice.sms_sent_at))}` : "not sent"}</p>
            <p>{openDispute ? "A delivery issue is open." : "No open delivery issue."}</p>
            <p>{intervene ? "An admin should review this booking." : "No admin action is required yet."}</p>
            <Link href={`/admin/requests/${row.id}`} className="mt-2 inline-flex min-h-12 items-center font-semibold text-brand">
              Open booking
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
