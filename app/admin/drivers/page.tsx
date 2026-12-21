import Link from "next/link";
import { Suspense } from "react";
import { AccountSearch } from "@/components/admin/account-search";
import { PersonLink } from "@/components/admin/person-link";
import { StatusChip } from "@/components/admin/status-chip";
import { LoadingMain } from "@/components/loading-main";
import { accountSearchPageSize, accountStatusLabel } from "@/lib/admin/account-search";
import { searchAdminAccounts } from "@/lib/admin/account-search-load";
import { expiringDrivers, loadAdminDashboard } from "@/lib/admin/load";
import { documentExpiresSoon, driverQueueLabel, filterDrivers, onlineByZone, sortDriverQueue, waitLabel, type AdminDriver } from "@/lib/admin/ops";
import { IncludeTestData } from "@/components/admin/include-test-data";
import { includeTestParam } from "@/lib/admin/test-lane";
import { resolveTestLane } from "@/lib/admin/test-lane-server";
import { requireAdmin } from "@/lib/auth/session";
import { displayFullName } from "@/lib/auth/name";
import { formatUsPhone } from "@/lib/phone";
import { createClient } from "@/lib/supabase/server";

export default function AdminDriversPage({ searchParams }: PageProps<"/admin/drivers">) {
  return (
    <Suspense fallback={<LoadingMain />}>
      <DriversContent searchParams={searchParams} />
    </Suspense>
  );
}

async function DriversContent({ searchParams }: { searchParams: PageProps<"/admin/drivers">["searchParams"] }) {
  await requireAdmin("/admin/drivers");
  const params = await searchParams;
  const status = one(params.status);
  const online = one(params.online);
  const zone = one(params.zone);
  const covers = one(params.covers).trim();
  const q = one(params.q);
  const page = Math.max(1, Number(one(params.page) || "1") || 1);
  const lane = await resolveTestLane(includeTestParam(params.includeTest));
  const data = await loadAdminDashboard(lane);
  if (data.error) {
    return (
      <main className="px-4 py-8">
        <p className="text-sm font-semibold tracking-wide text-brand uppercase">Admin</p>
        <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-ink">Drivers</h1>
        {lane === "test" ? null : (
          <IncludeTestData include={lane === "all"} path="/admin/drivers" search={lane === "all" ? "includeTest=1" : ""} />
        )}
        <p role="alert" className="mt-6 text-lg text-danger">
          We couldn&apos;t load drivers. Try again.
        </p>
      </main>
    );
  }
  let drivers = data.drivers;
  if (covers) {
    const supabase = await createClient();
    const { data: covered } = await supabase.rpc("drivers_covering_pickup", { pickup_area: covers });
    const allowed = new Set((covered ?? []).map((row: { profile_id: string }) => row.profile_id));
    drivers = drivers.filter((driver) => allowed.has(driver.id));
  }

  return (
    <main className="px-4 py-8">
      <p className="text-sm font-semibold tracking-wide text-brand uppercase">Admin</p>
      <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-ink">Drivers</h1>
      {lane === "test" ? null : (
        <IncludeTestData include={lane === "all"} path="/admin/drivers" search={lane === "all" ? "includeTest=1" : ""} />
      )}
      <div className="mt-6">
        <Suspense fallback={<p className="text-sm text-muted">Loading search…</p>}>
          <AccountSearch label="Search drivers" />
        </Suspense>
      </div>
      {q.trim() ? (
        <DriverSearchResults query={q} lane={lane} page={page} status={status} includeTest={lane === "all"} />
      ) : (
        <DriverList
          drivers={sortDriverQueue(filterDrivers(drivers, { status, online, zone }))}
          covers={covers}
          everyone={data.drivers}
          zones={data.zones}
          now={data.now}
          status={status}
        />
      )}
    </main>
  );
}

async function DriverSearchResults({
  query,
  lane,
  page,
  status,
  includeTest,
}: {
  query: string;
  lane: Awaited<ReturnType<typeof resolveTestLane>>;
  page: number;
  status: string;
  includeTest: boolean;
}) {
  const found = await searchAdminAccounts({ role: "driver", query, lane, page, driverStatus: status || undefined });
  const pages = Math.max(1, Math.ceil(found.count / accountSearchPageSize));
  const kept = new URLSearchParams();
  kept.set("q", query.trim());
  if (status) kept.set("status", status);
  if (includeTest) kept.set("includeTest", "1");
  if (found.error) return <p role="alert" className="mt-6 text-base text-danger">Driver search could not be loaded.</p>;
  return (
    <section className="mt-6">
      <DriverStatusFilters status={status} query={query} includeTest={includeTest} />
      {found.rows.length === 0 ? <p className="mt-4 text-base text-muted">No matching drivers.</p> : null}
      {found.count > 0 ? <p className="mt-4 text-base text-muted">Showing {found.rows.length} of {found.count} matching drivers.</p> : null}
      <ul className="mt-4 space-y-3">
        {found.rows.map((driver) => (
          <li key={driver.id} className="rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
            <PersonLink
              id={driver.id}
              role="driver"
              name={displayFullName({ firstName: driver.first_name, lastName: driver.last_name, fullName: driver.full_name })}
              fallback="Applicant"
            />
            <p className="mt-1 text-sm text-muted">{driver.email || "No email"}</p>
            <p className="text-sm text-muted">{driver.phone ? formatUsPhone(driver.phone) ?? driver.phone : "No phone"}</p>
            <p className="mt-1 text-sm text-muted">{accountStatusLabel({ deletedAt: driver.deleted_at, blocked: driver.blocked, driverStatus: driver.driverStatus })}</p>
          </li>
        ))}
      </ul>
      {pages > 1 ? (
        <p className="mt-4 flex gap-3">
          {page > 1 ? <Link className="inline-flex min-h-12 items-center font-semibold text-brand" href={`/admin/drivers?${driverPageHref(kept, page - 1)}`}>Previous</Link> : null}
          {page < pages ? <Link className="inline-flex min-h-12 items-center font-semibold text-brand" href={`/admin/drivers?${driverPageHref(kept, page + 1)}`}>Next</Link> : null}
        </p>
      ) : null}
    </section>
  );
}

function driverPageHref(kept: URLSearchParams, page: number): string {
  const next = new URLSearchParams(kept);
  if (page > 1) next.set("page", String(page));
  return next.toString();
}

function DriverStatusFilters({ status, query, includeTest }: { status: string; query?: string; includeTest?: boolean }) {
  const filters = [
    ["", "All"],
    ["pending_review", "Pending"],
    ["approved_new", "Approved, new"],
    ["active", "Active"],
    ["paused", "Paused"],
  ] as const;
  return (
    <div className="mt-4 flex flex-wrap gap-2">
      {filters.map(([value, label]) => {
        const params = new URLSearchParams();
        if (value) params.set("status", value);
        if (query?.trim()) params.set("q", query.trim());
        if (includeTest) params.set("includeTest", "1");
        const href = params.toString() ? `/admin/drivers?${params.toString()}` : "/admin/drivers";
        return (
          <Link
            key={value || "all"}
            href={href}
            aria-current={status === value ? "page" : undefined}
            className={`inline-flex min-h-12 items-center rounded-full px-4 text-base font-semibold ${
              status === value ? "bg-brand text-white" : "bg-paper-raised text-ink ring-1 ring-line"
            }`}
          >
            {label}
          </Link>
        );
      })}
    </div>
  );
}

function DriverList({
  drivers,
  everyone,
  zones,
  now,
  status,
  covers,
}: {
  drivers: AdminDriver[];
  everyone: AdminDriver[];
  zones: { id: string; name: string }[];
  now: number;
  status: string;
  covers: string;
}) {
  const zoneNames = new Map(zones.map((zone) => [zone.id, zone.name]));
  const online = onlineByZone(everyone, zoneNames);
  const expiring = expiringDrivers(everyone, now);
  return (
    <>
      <DriverStatusFilters status={status} />
      <form className="mt-6" action="/admin/drivers">
        <label className="block text-base font-semibold text-ink" htmlFor="covers">
          Coverage includes this pickup city or ZIP
          <input
            id="covers"
            name="covers"
            defaultValue={covers}
            className="mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper-raised px-4"
          />
        </label>
        <button type="submit" className="mt-3 inline-flex min-h-12 items-center font-semibold text-brand">
          Filter drivers
        </button>
      </form>
      <h2 className="mt-8 text-xl font-semibold text-ink">Online right now</h2>
      {online.length === 0 ? (
        <p className="mt-2 text-base text-muted">No drivers are online.</p>
      ) : (
        <ul className="mt-2 space-y-1">
          {online.map((item) => (
            <li key={item.name} className="text-base text-ink">
              {item.name}: {item.count}
            </li>
          ))}
        </ul>
      )}
      <h2 className="mt-8 text-xl font-semibold text-ink">Documents expiring within 30 days</h2>
      {expiring.length === 0 ? (
        <p className="mt-2 text-base text-muted">No licenses or insurance expire within 30 days.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {expiring.map((driver) => (
            <li key={driver.id}>
              <span className="inline-flex min-h-12 items-center gap-1">
                <PersonLink id={driver.id} role="driver" name={driver.name} fallback="Applicant" />
                {documentExpiresSoon(driver.licenseExpires, now) ? " · license" : ""}
                {documentExpiresSoon(driver.insuranceExpires, now) ? " · insurance" : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      {drivers.length === 0 ? (
        <p className="mt-6 text-base leading-relaxed text-muted">No driver applications yet.</p>
      ) : (
        <ul className="mt-6 space-y-3">
          {drivers.map((driver) => {
            const licenseSoon = documentExpiresSoon(driver.licenseExpires, now);
            const insuranceSoon = documentExpiresSoon(driver.insuranceExpires, now);
            return (
              <li key={driver.id}>
                <div className="block min-h-12 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
                  <PersonLink id={driver.id} role="driver" name={driver.name} fallback="Applicant" />
                  <span className="mt-1 block text-base text-muted">
                    {driver.homeCity || "No city"}
                    {driver.coverage ? ` · ${driver.coverage}` : ""}
                    {" · "}
                    {new Date(driver.createdAt).toLocaleDateString()}
                    {" · "}
                    {waitLabel(driver.createdAt, now)}
                  </span>
                  <span className="mt-2 inline-flex">
                    <StatusChip value={driverQueueLabel(driver).toLowerCase().replaceAll(" ", "_")} kind="driver" />
                  </span>
                  {licenseSoon || insuranceSoon ? (
                    <span className="mt-2 block text-base font-semibold text-danger">
                      {licenseSoon ? "License expires within 30 days. " : ""}
                      {insuranceSoon ? "Insurance expires within 30 days." : ""}
                    </span>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function one(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}
