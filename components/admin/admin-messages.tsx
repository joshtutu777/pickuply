import Link from "next/link";
import { PersonLink } from "@/components/admin/person-link";
import { loadAdminPeople } from "@/lib/admin/account-search-load";
import { createClient } from "@/lib/supabase/server";

type ThreadSummary = {
  thread_id: string;
  kind: string;
  label: string;
  unread: number;
  last_at: string | null;
};

type HistoryRow = ThreadSummary & {
  customer_name: string | null;
  driver_name: string | null;
  earlier_drivers: string | null;
  job_id: string | null;
  job_status: string | null;
  payment_status: string | null;
  group_name: string;
  cancel_by: string | null;
  cancel_reason: string | null;
  message_count: number;
  attachment_count: number;
  total_count: number;
};

const filters = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "completed", label: "Completed" },
  { id: "cancelled", label: "Cancelled" },
  { id: "archived", label: "Archived" },
] as const;

function when(value: string | null): string {
  if (!value) return "No messages yet";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function hrefFor(filter: string, query: string, onDate: string, includeTest: boolean, page = 1): string {
  const params = new URLSearchParams();
  if (filter !== "all") params.set("filter", filter);
  if (query) params.set("q", query);
  if (onDate) params.set("date", onDate);
  if (includeTest) params.set("includeTest", "1");
  if (page > 1) params.set("page", String(page));
  const text = params.toString();
  return text ? `/admin/messages?${text}` : "/admin/messages";
}

export async function AdminMessageList({ includeTest = false }: { includeTest?: boolean }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_open_threads", { include_test: includeTest });
  if (error) return null;
  const threads = (data ?? []) as ThreadSummary[];

  return (
    <section className="order-4" aria-labelledby="messages-heading">
      <h2 id="messages-heading" className="font-display text-3xl font-semibold text-ink">
        Messages
      </h2>
      {threads.length === 0 ? (
        <p className="mt-4 text-base text-muted">No open conversations.</p>
      ) : (
        <ul className="mt-4 space-y-3">
          {threads.map((thread) => (
            <li key={thread.thread_id} className="rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
              <Link href={`/admin/messages/${thread.thread_id}`} className="flex min-h-12 items-center justify-between gap-3">
                <span>
                  <span className={`block text-lg text-ink ${thread.unread > 0 ? "font-bold" : "font-semibold"}`}>
                    {thread.label}
                  </span>
                  <span className="text-base text-muted">
                    {thread.unread > 0 ? (thread.unread === 1 ? "1 unread" : `${thread.unread} unread`) : "Read"}
                  </span>
                </span>
                {thread.unread > 0 ? <span className="size-3 shrink-0 rounded-full bg-brand" aria-hidden="true" /> : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export async function AdminConversationHistory({
  includeTest = false,
  filter = "all",
  query = "",
  onDate = "",
  page = 1,
}: {
  includeTest?: boolean;
  filter?: string;
  query?: string;
  onDate?: string;
  page?: number;
}) {
  const chosen = filters.some((item) => item.id === filter) ? filter : "all";
  const currentPage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
  const pageSize = 25;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_conversation_history", {
    include_test: includeTest,
    list_filter: chosen,
    search_text: query,
    on_date: onDate,
    page_number: currentPage,
    page_size: pageSize,
  });
  const threads = error ? [] : ((data ?? []) as HistoryRow[]);
  const threadIds = threads.map((thread) => thread.thread_id);
  const { data: threadPeople } = threadIds.length
    ? await supabase.from("message_threads").select("id, requester_id, driver_id").in("id", threadIds)
    : { data: [] as { id: string; requester_id: string | null; driver_id: string | null }[] };
  const peopleByThread = new Map((threadPeople ?? []).map((row) => [row.id, row]));
  const people = await loadAdminPeople(
    (threadPeople ?? []).flatMap((row) => [row.requester_id, row.driver_id].filter((id): id is string => Boolean(id))),
  );
  const total = threads[0]?.total_count ?? 0;
  const from = total === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const to = Math.min(currentPage * pageSize, total);
  const lastPage = Math.max(1, Math.ceil(total / pageSize));

  return (
    <section className="mt-8" aria-labelledby="all-conversations-heading">
      <h2 id="all-conversations-heading" className="font-display text-3xl font-semibold text-ink">
        All conversations
      </h2>
      <p className="mt-2 text-base text-muted">Active conversations are listed first. Test conversations stay hidden unless you include test data.</p>
      <form action="/admin/messages" method="get" className="mt-4 grid gap-3">
        {includeTest ? <input type="hidden" name="includeTest" value="1" /> : null}
        <label className="text-base font-semibold text-ink" htmlFor="conversation-search">
          Search by customer, driver, or request ID
          <input
            id="conversation-search"
            name="q"
            defaultValue={query}
            className="mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4"
          />
        </label>
        <label className="text-base font-semibold text-ink" htmlFor="conversation-date">
          Date
          <input
            id="conversation-date"
            name="date"
            type="date"
            defaultValue={onDate}
            className="mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4"
          />
        </label>
        {chosen !== "all" ? <input type="hidden" name="filter" value={chosen} /> : null}
        <button type="submit" className="inline-flex min-h-12 items-center justify-center rounded-full bg-brand px-6 font-semibold text-white">
          Search
        </button>
      </form>
      <div className="mt-4 flex flex-wrap gap-2">
        {filters.map((item) => (
          <Link
            key={item.id}
            href={hrefFor(item.id, query, onDate, includeTest)}
            className={`inline-flex min-h-12 items-center rounded-full px-4 font-semibold ${
              item.id === chosen ? "bg-ink text-white" : "bg-paper text-ink ring-1 ring-line"
            }`}
            aria-current={item.id === chosen ? "page" : undefined}
          >
            {item.label}
          </Link>
        ))}
      </div>
      {error ? (
        <p role="alert" className="mt-4 text-base text-danger">
          Conversations could not be loaded.
        </p>
      ) : threads.length === 0 ? (
        <p className="mt-4 text-base text-muted">No conversations match.</p>
      ) : (
        <ul className="mt-4 space-y-3">
          {threads.map((thread) => {
            const threadPeopleRow = peopleByThread.get(thread.thread_id);
            return (
            <li key={thread.thread_id} className="rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
              <div className="grid min-h-12 gap-1">
                <Link href={`/admin/messages/${thread.thread_id}`} className={`text-lg text-ink ${thread.unread > 0 ? "font-bold" : "font-semibold"}`}>{thread.label}</Link>
                <span className="text-base text-ink">
                  {thread.group_name}
                  {thread.job_status ? ` · booking ${thread.job_status}` : ""}
                  {thread.payment_status ? ` · payment ${thread.payment_status}` : ""}
                </span>
                <span className="text-base text-muted">
                  {threadPeopleRow?.requester_id ? <PersonLink id={threadPeopleRow.requester_id} role={people.get(threadPeopleRow.requester_id)?.role} name={thread.customer_name || people.get(threadPeopleRow.requester_id)?.name} fallback="Customer" /> : thread.customer_name}
                  {threadPeopleRow?.requester_id && (threadPeopleRow.driver_id || thread.driver_name) ? " · " : null}
                  {threadPeopleRow?.driver_id ? <PersonLink id={threadPeopleRow.driver_id} role="driver" name={thread.driver_name} fallback="Driver" /> : thread.driver_name}
                  {!threadPeopleRow?.requester_id && !threadPeopleRow?.driver_id && !thread.customer_name && !thread.driver_name ? "Support" : null}
                  {thread.earlier_drivers ? ` · earlier driver ${thread.earlier_drivers}` : ""}
                </span>
                {thread.group_name === "cancelled" ? (
                  <span className="text-base text-ink">
                    Cancelled by {thread.cancel_by ?? "Pickuply"}
                    {thread.cancel_reason ? `. Reason: ${thread.cancel_reason}` : ""}
                  </span>
                ) : null}
                <Link href={`/admin/messages/${thread.thread_id}`} className="text-base text-muted">
                  {when(thread.last_at)} · {thread.message_count} messages · {thread.attachment_count} files
                  {thread.unread > 0 ? ` · ${thread.unread} unread` : ""}
                </Link>
              </div>
            </li>
            );
          })}
        </ul>
      )}
      {error || total === 0 ? null : (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-base text-muted">
            Showing {from}–{to} of {total}
          </p>
          <div className="flex gap-2">
            {currentPage > 1 ? (
              <Link
                href={hrefFor(chosen, query, onDate, includeTest, currentPage - 1)}
                className="inline-flex min-h-12 items-center rounded-full bg-paper px-4 font-semibold text-ink ring-1 ring-line"
              >
                Previous
              </Link>
            ) : (
              <span className="inline-flex min-h-12 items-center rounded-full px-4 font-semibold text-muted">Previous</span>
            )}
            {currentPage < lastPage ? (
              <Link
                href={hrefFor(chosen, query, onDate, includeTest, currentPage + 1)}
                className="inline-flex min-h-12 items-center rounded-full bg-paper px-4 font-semibold text-ink ring-1 ring-line"
              >
                Next
              </Link>
            ) : (
              <span className="inline-flex min-h-12 items-center rounded-full px-4 font-semibold text-muted">Next</span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
