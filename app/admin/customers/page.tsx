import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccountSearch } from "@/components/admin/account-search";
import { PersonLink } from "@/components/admin/person-link";
import { LoadingMain } from "@/components/loading-main";
import { IncludeTestData } from "@/components/admin/include-test-data";
import { accountSearchPageSize, accountStatusLabel } from "@/lib/admin/account-search";
import { searchAdminAccounts } from "@/lib/admin/account-search-load";
import { includeTestParam } from "@/lib/admin/test-lane";
import { resolveTestLane } from "@/lib/admin/test-lane-server";
import { requireAdmin } from "@/lib/auth/session";
import { formatUsPhone } from "@/lib/phone";
import { displayFullName } from "@/lib/auth/name";
import { registrationFilter, registrationLabel } from "@/lib/auth/registration";
import { formatSignupDate } from "@/lib/time/when";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: { absolute: "Customers · Pickuply Admin" } };

type CustomersPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default function CustomersPage({ searchParams }: CustomersPageProps) {
  return (
    <Suspense fallback={<LoadingMain />}>
      <Customers searchParams={searchParams} />
    </Suspense>
  );
}

async function Customers({ searchParams }: CustomersPageProps) {
  await requireAdmin("/admin/customers");
  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q : "";
  const filter = typeof params.status === "string" ? params.status : "all";
  const registration = registrationFilter(typeof params.registration === "string" ? params.registration : undefined);
  const page = Math.max(1, Number(typeof params.page === "string" ? params.page : "1") || 1);
  const lane = await resolveTestLane(includeTestParam(params.includeTest));
  const supabase = await createClient();
  const counted = () => {
    let countRequest = supabase.from("profiles").select("id", { count: "exact", head: true }).eq("role", "customer").is("deleted_at", null);
    if (lane !== "all") countRequest = countRequest.eq("is_test", lane === "test");
    return countRequest;
  };
  const [{ count: registeredCount }, { count: unfinishedCount }] = await Promise.all([
    counted().not("registration_completed_at", "is", null),
    counted().is("registration_completed_at", null),
  ]);

  const searching = q.trim().length > 0;
  let rows: {
    id: string;
    full_name: string | null;
    first_name: string | null;
    last_name: string | null;
    email?: string | null;
    phone: string | null;
    deleted_at: string | null;
    reclaim_hold_at?: string | null;
    created_at?: string | null;
    registration_completed_at?: string | null;
    blocked?: boolean | null;
  }[] = [];
  let count = 0;
  let error = false;

  if (searching) {
    const found = await searchAdminAccounts({
      role: "customer",
      query: q,
      lane,
      page,
      includeDeleted: filter === "deleted",
      registration,
      customerStatus: filter,
    });
    rows = found.rows;
    count = found.count;
    error = found.error;
  } else {
    let request = supabase
      .from("profiles")
      .select("id, full_name, first_name, last_name, email, phone, role, deleted_at, reclaim_hold_at, blocked, is_test, created_at, registration_completed_at", { count: "exact" })
      .eq("role", "customer");
    if (registration === "complete") {
      request = request.not("registration_completed_at", "is", null).order("registration_completed_at", { ascending: false });
    } else if (registration === "incomplete") {
      request = request.is("registration_completed_at", null).order("created_at", { ascending: false });
    } else {
      request = request.order("created_at", { ascending: false });
    }
    if (lane !== "all") request = request.eq("is_test", lane === "test");
    if (filter === "review") request = request.not("reclaim_hold_at", "is", null);
    if (filter === "deleted") request = request.not("deleted_at", "is", null);
    else request = request.is("deleted_at", null);
    const from = (page - 1) * accountSearchPageSize;
    request = request.range(from, from + accountSearchPageSize - 1);
    const result = await request;
    rows = result.data ?? [];
    count = result.count ?? 0;
    error = Boolean(result.error);
  }

  const ids = rows.map((row) => row.id);
  const { data: suspensions } = ids.length
    ? await supabase.from("account_suspensions").select("profile_id").eq("status", "active").in("profile_id", ids)
    : { data: [] };
  const { data: deletions } = ids.length
    ? await supabase.from("account_deletion_requests").select("profile_id").in("status", ["pending", "deferred"]).in("profile_id", ids)
    : { data: [] };
  const suspended = new Set((suspensions ?? []).map((row) => row.profile_id));
  const pending = new Set((deletions ?? []).map((row) => row.profile_id));
  const shown = filter === "suspended" ? rows.filter((row) => suspended.has(row.id)) : filter === "deletion" ? rows.filter((row) => pending.has(row.id)) : rows;
  const kept = new URLSearchParams();
  if (q.trim()) kept.set("q", q.trim());
  if (filter !== "all") kept.set("status", filter);
  if (registration !== "complete") kept.set("registration", registration);
  if (lane === "all") kept.set("includeTest", "1");
  const pages = Math.max(1, Math.ceil(count / accountSearchPageSize));

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8">
      <p className="text-sm font-semibold tracking-wide text-brand uppercase">Admin</p>
      <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-ink">Customers</h1>
      <p className="mt-3 text-base text-muted">
        {registration === "incomplete"
          ? "Customers who verified a phone and have not finished their name."
          : registration === "all"
            ? "Every customer account. Phone verification alone is not a finished registration."
            : "Finished registrations. A customer is listed here after a first and last name are saved."}
      </p>
      <p className="mt-2 text-base text-ink">
        {registeredCount ?? 0} registered. {unfinishedCount ?? 0} verified a phone and have not finished their name.
      </p>
      {lane === "test" ? null : (
        <IncludeTestData include={lane === "all"} path="/admin/customers" search={kept.toString()} />
      )}
      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        <Suspense fallback={<p className="text-sm text-muted">Loading search…</p>}>
          <AccountSearch />
        </Suspense>
        <form className="grid gap-3 sm:col-span-2 sm:grid-cols-2" action="/admin/customers">
          {q.trim() ? <input type="hidden" name="q" value={q.trim()} /> : null}
          {lane === "all" ? <input type="hidden" name="includeTest" value="1" /> : null}
          <label className="font-semibold text-ink">
            Registration
            <select name="registration" defaultValue={registration} className="mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4">
              <option value="complete">Completed registrations</option>
              <option value="incomplete">Registration not finished</option>
              <option value="all">All customers</option>
            </select>
          </label>
          <label className="font-semibold text-ink">
            Status
            <select name="status" defaultValue={filter} className="mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4">
              <option value="all">All</option>
              <option value="suspended">Suspended</option>
              <option value="deletion">Deletion pending</option>
              <option value="review">Phone review</option>
              <option value="deleted">Deleted</option>
            </select>
          </label>
          <button type="submit" className="inline-flex min-h-12 items-center justify-center rounded-full bg-brand px-6 font-semibold text-white sm:col-span-2">
            Apply filters
          </button>
        </form>
      </div>
      {error ? <p role="alert" className="mt-4 text-base text-danger">The customer list could not be loaded.</p> : null}
      {shown.length === 0 && !error ? <p className="mt-6 text-base text-muted">No matching customers.</p> : null}
      {count > 0 ? (
        <p className="mt-4 text-base text-muted">
          Showing {shown.length} of {count} matching customer accounts.
        </p>
      ) : null}
      <ul className="mt-4 grid gap-2">
        {shown.map((row) => (
          <li key={row.id} className="rounded-2xl bg-paper-raised px-4 py-3 ring-1 ring-line">
            <PersonLink
              id={row.id}
              role="customer"
              name={displayFullName({ firstName: row.first_name, lastName: row.last_name, fullName: row.full_name })}
              fallback="Unnamed"
            />
            <span className="mt-1 block text-sm text-muted">{row.email || "No email"}</span>
            <span className="block text-sm text-muted">{row.phone ? formatUsPhone(row.phone) ?? row.phone : "No phone"}</span>
            {row.created_at ? <span className="block text-sm text-muted">Phone verified {formatSignupDate(row.created_at)}</span> : null}
            <span className="mt-1 block text-sm text-muted">
              {accountStatusLabel({
                deletedAt: row.deleted_at,
                blocked: row.blocked,
                suspended: suspended.has(row.id),
              })}
              {pending.has(row.id) ? " · Deletion pending" : ""}
              {row.reclaim_hold_at ? " · Phone review" : ""}
              {row.registration_completed_at === undefined
                ? ""
                : ` · ${registrationLabel({
                    completedAt: row.registration_completed_at,
                    firstName: row.first_name,
                    lastName: row.last_name,
                    fullName: row.full_name,
                  })}`}
            </span>
          </li>
        ))}
      </ul>
      {pages > 1 ? (
        <p className="mt-4 flex gap-3">
          {page > 1 ? <Link className="inline-flex min-h-12 items-center font-semibold text-brand" href={`/admin/customers?${pageHref(kept, page - 1)}`}>Previous</Link> : null}
          {page < pages ? <Link className="inline-flex min-h-12 items-center font-semibold text-brand" href={`/admin/customers?${pageHref(kept, page + 1)}`}>Next</Link> : null}
        </p>
      ) : null}
    </main>
  );
}

function pageHref(kept: URLSearchParams, page: number): string {
  const next = new URLSearchParams(kept);
  if (page > 1) next.set("page", String(page));
  return next.toString();
}
