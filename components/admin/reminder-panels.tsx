import Link from "next/link";
import { PersonLink } from "@/components/admin/person-link";
import { setOfferReminderPause } from "@/app/admin/requests/reminder-actions";
import { nextOfferReminder, offerReminderStages } from "@/lib/notifications/reminders";
import { supportCasePath } from "@/lib/support/ticket";
import { createClient } from "@/lib/supabase/server";

type OfferRow = {
  job_id: string;
  customer_name: string | null;
  service: string;
  pickup_area: string | null;
  offer_count: number;
  first_offer_at: string;
  offers_viewed: boolean;
  paused: boolean;
  reminders_sent: number;
  stages_recorded: number;
  last_reminder_at: string | null;
  last_reminder_status: string | null;
  payment_status: string | null;
};

type SummaryRow = { stage: string; reminded: number; selected: number; paid: number };

type DriverRow = {
  job_id: string;
  customer_name: string | null;
  driver_name: string | null;
  payment_status: string | null;
  authorized_at: string | null;
  acknowledged: boolean;
  pickup_at: string | null;
  minutes_overdue: number;
  unread_messages: number;
  last_reminder_at: string | null;
  last_reminder_status: string | null;
  needs_admin: boolean;
};

type HelpRow = {
  request_id: string;
  case_number: string;
  requester_name: string | null;
  status: string;
  latest_reply_at: string | null;
  waiting_minutes: number;
  last_admin_at: string | null;
  sms_status: string | null;
  escalation: string;
  needs_admin: boolean;
};

function when(value: string | null): string {
  if (!value) return "Not yet";
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(value));
}

export async function OfferWaitPanel() {
  const supabase = await createClient();
  const [queue, summary] = await Promise.all([
    supabase.rpc("admin_offer_wait_queue"),
    supabase.rpc("admin_offer_reminder_summary"),
  ]);
  if (queue.error) return null;
  const rows = (queue.data ?? []) as OfferRow[];
  const jobIds = rows.map((row) => row.job_id);
  const { data: jobs } = jobIds.length
    ? await supabase.from("jobs").select("id, customer_id").in("id", jobIds)
    : { data: [] as { id: string; customer_id: string | null }[] };
  const customerByJob = new Map((jobs ?? []).map((job) => [job.id, job.customer_id]));
  const totals = (summary.data ?? []) as SummaryRow[];
  const now = new Date();
  return (
    <section className="mt-8">
      <h2 className="font-display text-2xl font-semibold text-ink">Waiting on the customer</h2>
      <p className="mt-2 text-base text-muted">Open requests with a driver offer. Selecting a driver is separate from a paid booking.</p>
      {totals.length > 0 ? (
        <ul className="mt-3 flex flex-wrap gap-2">
          {totals.map((row) => (
            <li key={row.stage} className="rounded-full bg-paper-raised px-3 py-2 text-sm text-ink ring-1 ring-line">
              {row.stage}: {row.reminded} reminded, {row.selected} selected, {row.paid} paid
            </li>
          ))}
        </ul>
      ) : null}
      {rows.length === 0 ? <p className="mt-4 text-base text-muted">No customers are waiting on an offer.</p> : null}
      <ul className="mt-4 grid gap-3">
        {rows.map((row) => {
          const sent = offerReminderStages.slice(0, row.stages_recorded).map((stage) => stage.id);
          const next = nextOfferReminder(row.first_offer_at, sent, now);
          return (
            <li key={row.job_id} className="rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
              <p className="font-semibold text-ink">
                <PersonLink id={customerByJob.get(row.job_id)} role="customer" name={row.customer_name} fallback="Customer" />
                {" · "}
                {row.offer_count} active {row.offer_count === 1 ? "offer" : "offers"}
              </p>
              <p className="mt-1 text-sm text-muted">{row.service} · {row.pickup_area ?? "Pickup area"} · First offer {when(row.first_offer_at)}</p>
              <p className="mt-1 text-sm text-muted">Viewed: {row.offers_viewed ? "Yes" : "No"} · Sent {row.reminders_sent} · Last {when(row.last_reminder_at)} · {row.last_reminder_status ?? "Not sent"}</p>
              <p className="mt-1 text-sm text-muted">Next {row.paused ? "paused" : next ? `${next.id} at ${when(next.at)}` : "done"} · Payment {row.payment_status ?? "none"}</p>
              <form action={setOfferReminderPause.bind(null, row.job_id, !row.paused)} className="mt-3">
                <button className="inline-flex min-h-12 items-center rounded-full bg-ink px-4 font-semibold text-white">{row.paused ? "Resume reminders" : "Pause reminders"}</button>
              </form>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function nextDriverReminder(row: DriverRow): string {
  const times: { label: string; at: number }[] = [];
  if (!row.acknowledged && row.authorized_at) {
    const authorized = new Date(row.authorized_at).getTime();
    times.push({ label: "acknowledgment reminder", at: authorized + 10 * 60_000 });
    times.push({ label: "admin acknowledgment alert", at: authorized + 20 * 60_000 });
  }
  if (row.pickup_at) {
    const pickup = new Date(row.pickup_at).getTime();
    times.push({ label: "upcoming pickup", at: pickup - 30 * 60_000 });
    times.push({ label: "missed pickup", at: pickup });
    times.push({ label: "urgent pickup", at: pickup + 15 * 60_000 });
  }
  const next = times.filter((item) => item.at > Date.now()).sort((left, right) => left.at - right.at)[0];
  if (next) return `${next.label} at ${when(new Date(next.at).toISOString())}`;
  if (times.length === 0) return "no stored pickup time";
  return "schedule complete";
}

export async function DriverActionPanel() {
  const supabase = await createClient();
  const queue = await supabase.rpc("admin_driver_action_queue");
  if (queue.error) return null;
  const rows = (queue.data ?? []) as DriverRow[];
  const jobIds = rows.map((row) => row.job_id);
  const { data: jobs } = jobIds.length
    ? await supabase.from("jobs").select("id, customer_id, assigned_driver_id").in("id", jobIds)
    : { data: [] as { id: string; customer_id: string | null; assigned_driver_id: string | null }[] };
  const peopleByJob = new Map((jobs ?? []).map((job) => [job.id, job]));
  return (
    <section className="mt-8">
      <h2 className="font-display text-2xl font-semibold text-ink">Waiting on the driver</h2>
      {rows.length === 0 ? <p className="mt-4 text-base text-muted">No confirmed booking is waiting on a driver.</p> : null}
      <ul className="mt-4 grid gap-3">
        {rows.map((row) => (
          <li key={row.job_id} className="rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
            <p className="font-semibold text-ink">
              <PersonLink id={peopleByJob.get(row.job_id)?.assigned_driver_id} role="driver" name={row.driver_name} fallback="Driver" />
              {" for "}
              <PersonLink id={peopleByJob.get(row.job_id)?.customer_id} role="customer" name={row.customer_name} fallback="customer" />
            </p>
            <p className="mt-1 text-sm text-muted">Payment {row.payment_status ?? "unknown"} · {row.acknowledged ? "Acknowledged" : "Not acknowledged"}</p>
            <p className="mt-1 text-sm text-muted">Pickup {when(row.pickup_at)} · {row.minutes_overdue > 0 ? `${row.minutes_overdue} min overdue` : "Not overdue"} · {row.unread_messages} unread</p>
            <p className="mt-1 text-sm text-muted">Last reminder {when(row.last_reminder_at)} · {row.last_reminder_status ?? "Not sent"} · Next {nextDriverReminder(row)}{row.needs_admin ? " · Needs an admin" : ""}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

export async function SupportAttentionPanel() {
  const supabase = await createClient();
  const queue = await supabase.rpc("admin_support_attention");
  if (queue.error) return null;
  const rows = ((queue.data ?? []) as Array<HelpRow & { ticket_id: string; reference: string }>).map((row) => ({
    ...row,
    request_id: row.ticket_id,
    case_number: row.reference,
  }));
  const ids = rows.map((row) => row.request_id);
  const { data: tickets } = ids.length
    ? await supabase.from("support_tickets").select("id, profile_id").in("id", ids)
    : { data: [] as { id: string; profile_id: string | null }[] };
  const people = new Map((tickets ?? []).map((ticket) => [ticket.id, ticket.profile_id]));
  return <AttentionList title="Public requests" rows={rows} href={supportCasePath} people={people} />;
}

async function AttentionList({
  title,
  rows,
  href,
  people,
}: {
  title: string;
  rows: HelpRow[];
  href: (id: string) => string;
  people: Map<string, string | null>;
}) {
  const waiting = rows.filter((row) => row.needs_admin);
  const profileIds = [...people.values()].filter((id): id is string => Boolean(id));
  const supabase = await createClient();
  const { data: profiles } = profileIds.length
    ? await supabase.from("profiles").select("id, role").in("id", profileIds)
    : { data: [] as { id: string; role: string }[] };
  const roles = new Map((profiles ?? []).map((row) => [row.id, row.role]));
  return (
    <section className="mt-6">
      <h2 className="font-display text-2xl font-semibold text-ink">{title} {waiting.length > 0 ? `(${waiting.length} need a response)` : ""}</h2>
      {rows.length === 0 ? <p className="mt-4 text-base text-muted">No support cases.</p> : null}
      <ul className="mt-4 grid gap-3">
        {rows.map((row) => {
          const profileId = people.get(row.request_id);
          return (
          <li key={row.request_id} className="rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
            <p className="font-semibold text-ink">
              <Link href={href(row.request_id)}>#{row.case_number}</Link>
              {" · "}
              {profileId ? <PersonLink id={profileId} role={roles.get(profileId)} name={row.requester_name} fallback="Customer" /> : row.requester_name ?? "Customer"}
              {" · "}
              {row.status}
            </p>
            <p className="mt-1 text-sm text-muted">Latest reply {when(row.latest_reply_at)} · Waiting {row.waiting_minutes} min · Admin replied {when(row.last_admin_at)}</p>
            <p className="mt-1 text-sm text-muted">Text {row.sms_status ?? "Not sent"}{row.escalation ? ` · Escalation ${row.escalation}` : ""}{row.needs_admin ? " · Needs an admin" : ""}</p>
            <Link href={href(row.request_id)} className="mt-2 inline-flex min-h-12 items-center text-sm font-semibold text-brand">Open case</Link>
          </li>
          );
        })}
      </ul>
    </section>
  );
}

export async function HelpAttentionPanel() {
  const supabase = await createClient();
  const queue = await supabase.rpc("admin_help_attention");
  if (queue.error) return null;
  const rows = (queue.data ?? []) as HelpRow[];
  const ids = rows.map((row) => row.request_id);
  const { data: requests } = ids.length
    ? await supabase.from("help_requests").select("id, profile_id").in("id", ids)
    : { data: [] as { id: string; profile_id: string | null }[] };
  const people = new Map((requests ?? []).map((request) => [request.id, request.profile_id]));
  return <AttentionList title="Help cases" rows={rows} href={(id) => `/admin/help/${id}`} people={people} />;
}
