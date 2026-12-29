import Link from "next/link";
import { Suspense } from "react";
import {
  addMarketZip,
  endLegacyTransition,
  recordMarketClearance,
  revokeMarketClearance,
  saveMarketActivation,
  saveMarketRequirement,
} from "@/app/admin/markets/actions";
import { Check, Choice, Field, Fold, reviewChoices, Save } from "@/components/admin/market-fields";
import { BackLink } from "@/components/back-link";
import { LoadingMain } from "@/components/loading-main";
import { requireAdmin } from "@/lib/auth/session";
import { clearanceLabel, reusesDriverDocument, reviewLabel, type Clearance, type Requirement } from "@/lib/markets/admin";
import { stageAuthorized, stageBlockedMessage, type LaunchStages } from "@/lib/markets/launch-stages";
import { marketColumns, type Market } from "@/lib/markets/rules";
import { formatCents } from "@/lib/money";
import { liveCustomerChargesPaused } from "@/lib/payments/paid-bookings";
import { createClient } from "@/lib/supabase/server";
import { formatSignupDate, formatUsWhen } from "@/lib/time/when";

type AdminMarket = Market & LaunchStages & {
  legacy_compliance_exempt: boolean;
  legacy_transition_ended_at: string | null;
  activation_locked: boolean;
  campaign_tag: string | null;
};
type Recruitment = {
  market_id: string;
  campaign_loads: number;
  campaign_visits: number;
  applications: number;
  campaign_applications: number;
  approved: number;
  campaign_approved: number;
};
type Summary = {
  market_id: string;
  zip_count: number;
  approved_drivers: number;
  pending_drivers: number;
  open_jobs: number;
  active_jobs: number;
  completed_jobs: number;
  captured_cents: number;
  clearance_ok: boolean;
  accepts_paid_bookings: boolean;
};

/** A switch the owner has not authorized yet. */
function BlockedCheck({ id, label, reason }: { id: string; label: string; reason: string }) {
  return (
    <div>
      <label className="flex min-h-12 items-center gap-3 text-base font-semibold text-muted">
        <input type="checkbox" disabled aria-describedby={id} className="size-5 shrink-0" />
        {label}
      </label>
      <p id={id} className="pl-8 text-base text-ink">{reason}</p>
    </div>
  );
}

export default function MarketsPage({ searchParams }: PageProps<"/admin/markets">) {
  return (
    <Suspense fallback={<LoadingMain />}>
      <MarketsContent searchParams={searchParams} />
    </Suspense>
  );
}

async function MarketsContent({ searchParams }: { searchParams: PageProps<"/admin/markets">["searchParams"] }) {
  await requireAdmin("/admin/markets");
  const query = await searchParams;
  const supabase = await createClient();
  const [marketsResult, summaryResult, clearanceResult, requirementResult, waitingResult, driverFlags, jobFlags, recruitmentResult] =
    await Promise.all([
      supabase
        .from("markets")
        .select(`${marketColumns}, legacy_compliance_exempt, legacy_transition_ended_at, activation_locked, campaign_tag, driver_approval_authorized, requests_authorized, paid_bookings_authorized`)
        .order("legacy_operating", { ascending: false })
        .order("name"),
      supabase.rpc("admin_market_summary"),
      supabase.from("market_compliance_clearances").select("*").order("seq", { ascending: false }).limit(200),
      supabase.from("market_document_requirements").select("*").order("requirement"),
      supabase.from("driver_markets").select("driver_id, market_id").eq("status", "pending").order("created_at").limit(100),
      supabase
        .from("drivers")
        .select("profile_id, home_zip, status", { count: "exact" })
        .eq("location_review_needed", true)
        .order("created_at", { ascending: false })
        .limit(50),
      supabase
        .from("jobs")
        .select("id, pickup_area, status", { count: "exact" })
        .eq("market_review_needed", true)
        .order("created_at", { ascending: false })
        .limit(50),
      supabase.rpc("admin_recruitment_summary"),
    ]);
  const failed = [marketsResult, summaryResult, clearanceResult, requirementResult, waitingResult, driverFlags, jobFlags, recruitmentResult].some(
    (result) => result.error,
  );
  const markets = (marketsResult.data ?? []) as unknown as AdminMarket[];
  const summaries = (summaryResult.data ?? []) as Summary[];
  const recruitment = (recruitmentResult.data ?? []) as Recruitment[];
  const clearances = (clearanceResult.data ?? []) as Clearance[];
  const requirements = (requirementResult.data ?? []) as Requirement[];
  const waiting = waitingResult.data ?? [];
  const flaggedDrivers = driverFlags.data ?? [];
  const flaggedJobs = jobFlags.data ?? [];

  const personIds = [
    ...new Set([
      ...waiting.map((row) => row.driver_id as string),
      ...flaggedDrivers.map((row) => row.profile_id as string),
      ...clearances.flatMap((row) => (row.reviewed_by ? [row.reviewed_by] : [])),
    ]),
  ];
  const people = personIds.length
    ? ((await supabase.from("profiles").select("id, full_name").in("id", personIds)).data ?? [])
    : [];
  const nameOf = (id: string | null, fallback = "Driver") =>
    (people.find((person) => person.id === id)?.full_name as string | null) || fallback;
  const now = new Date();

  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-8">
      <BackLink href="/admin" label="Admin" />
      <p className="text-sm font-semibold tracking-wide text-brand uppercase">Admin</p>
      <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-ink">Markets</h1>
      <p className="mt-3 text-base text-muted">
        Each switch controls new activity in one market. Turning a switch off leaves existing bookings, payments, refunds,
        payouts, and support working.
      </p>
      {liveCustomerChargesPaused() ? (
        <p className="mt-4 rounded-2xl bg-brand-soft p-4 text-base text-ink">
          Live paid bookings are off for all of Pickuply. No market can take a new live payment until that switch is on.
        </p>
      ) : null}
      {query.saved === "1" ? <p role="status" className="mt-4 text-base text-ink">Saved.</p> : null}
      {typeof query.error === "string" ? <p role="alert" className="mt-4 text-base text-danger">{query.error}</p> : null}

      {failed ? (
        <p role="alert" className="mt-6 text-base text-danger">Markets could not be loaded. Refresh to try again.</p>
      ) : markets.length === 0 ? (
        <p className="mt-6 text-base text-ink">No markets are set up.</p>
      ) : (
        <div className="mt-6 space-y-6">
          {markets.map((market) => {
            const summary = summaries.find((row) => row.market_id === market.id);
            const history = clearances.filter((row) => row.market_id === market.id);
            const latest = history[0];
            const needs = requirements.filter((row) => row.market_id === market.id);
            const queue = waiting.filter((row) => row.market_id === market.id);
            const hidden = <input type="hidden" name="marketId" value={market.id} />;
            const stats: [string, string | number][] = summary
              ? [
                  ["ZIP codes", summary.zip_count],
                  ["Approved drivers", summary.approved_drivers],
                  ["Drivers waiting", summary.pending_drivers],
                  ["Open requests", summary.open_jobs],
                  ["Active bookings", summary.active_jobs],
                  ["Completed", summary.completed_jobs],
                  ["Captured", formatCents(Number(summary.captured_cents))],
                ]
              : [];
            const recruited = recruitment.find((row) => row.market_id === market.id);
            const recruiting: [string, number][] = recruited
              ? [
                  ["Campaign page loads", recruited.campaign_loads],
                  ["Campaign visits", recruited.campaign_visits],
                  ["Driver applications", recruited.applications],
                  ["Applications from campaigns", recruited.campaign_applications],
                  ["Approved", recruited.approved],
                  ["Approved from campaigns", recruited.campaign_approved],
                ]
              : [];
            return (
              <section key={market.id} aria-label={market.name} className="space-y-4 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
                <div>
                  <h2 className="font-display text-2xl font-semibold text-ink">{market.name}</h2>
                  <p className="text-base text-muted">{market.state_code} · {market.timezone}</p>
                </div>
                <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {stats.map(([label, value]) => (
                    <div key={label} className="rounded-2xl bg-paper p-3">
                      <dt className="text-sm text-muted">{label}</dt>
                      <dd className="text-lg font-semibold text-ink">{value}</dd>
                    </div>
                  ))}
                </dl>

                {queue.length > 0 ? (
                  <div>
                    <h3 className="text-lg font-semibold text-ink">Drivers waiting for review</h3>
                    <ul>
                      {queue.map((row) => (
                        <li key={row.driver_id}>
                          <Link href={`/admin/drivers/${row.driver_id}#markets`} className="inline-flex min-h-12 items-center font-semibold text-brand">
                            {nameOf(row.driver_id)}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <div className="space-y-2">
                  <h3 className="text-lg font-semibold text-ink">Recruitment in the last 30 days</h3>
                  <dl aria-label={`${market.name} recruitment`} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {recruiting.map(([label, value]) => (
                      <div key={label} className="rounded-2xl bg-paper p-3">
                        <dt className="text-sm text-muted">{label}</dt>
                        <dd className="text-lg font-semibold text-ink">{value}</dd>
                      </div>
                    ))}
                  </dl>
                  {market.campaign_tag ? (
                    <p className="text-base break-words text-muted">
                      Link ads to the home page with utm_campaign={market.campaign_tag}_ followed by the campaign ID.
                      Visits and campaign applications include only people who allowed optional cookies.
                    </p>
                  ) : null}
                </div>

                {market.activation_locked ? (
                  <div className="space-y-2">
                    <h3 className="text-lg font-semibold text-ink">Activation</h3>
                    <p className="text-base text-ink">
                      Locked. Driver recruitment, customer requests, and paid bookings stay off until the owner approves
                      opening {market.name}.
                    </p>
                  </div>
                ) : (
                <form action={saveMarketActivation} className="space-y-2">
                  {hidden}
                  <h3 className="text-lg font-semibold text-ink">Activation</h3>
                  {market.legacy_operating ? null : (
                    <p className="text-base text-ink">
                      Unlocking this market allows recruitment. Driver approval, customer requests, and paid bookings each
                      need separate authorization from the owner.
                    </p>
                  )}
                  <Check label="Driver recruitment open" name="recruitment" on={market.recruitment_open} />
                  {market.legacy_operating ? null : (
                    <p className="text-base text-ink">
                      {stageAuthorized(market, "driver_approval")
                        ? "Driver approval is authorized. Approve drivers from their application."
                        : stageBlockedMessage.driver_approval}
                    </p>
                  )}
                  {stageAuthorized(market, "customer_requests") ? (
                    <Check label="New customer requests open" name="requests" on={market.requests_open} />
                  ) : (
                    <BlockedCheck id={`${market.slug}-requests`} label="New customer requests open" reason={stageBlockedMessage.customer_requests} />
                  )}
                  {stageAuthorized(market, "paid_bookings") ? (
                    <Check label="New paid bookings open" name="paidBookings" on={market.paid_bookings_open} />
                  ) : (
                    <BlockedCheck id={`${market.slug}-paid`} label="New paid bookings open" reason={stageBlockedMessage.paid_bookings} />
                  )}
                  {!market.legacy_compliance_exempt && !summary?.clearance_ok ? (
                    <p className="text-base text-ink">
                      {market.paid_bookings_open
                        ? "New paid bookings are stopped because clearance is no longer current."
                        : "Paid bookings need current legal and insurance clearance."}
                    </p>
                  ) : null}
                  <Save label={`Save ${market.name} activation`} />
                </form>
                )}

                <div className="space-y-3">
                  <h3 className="text-lg font-semibold text-ink">Legal and insurance clearance</h3>
                  <p className="text-base font-semibold text-ink">{clearanceLabel(latest, now)}</p>
                  {market.legacy_compliance_exempt ? (
                    <p className="text-base text-ink">
                      {market.name} keeps operating as it did before markets. This is a transition only. It is not a legal or
                      insurance approval, and existing obligations still apply.
                    </p>
                  ) : null}
                  {market.legacy_transition_ended_at ? (
                    <p className="text-base text-muted">
                      Transition ended {formatSignupDate(market.legacy_transition_ended_at, market.timezone)}.
                    </p>
                  ) : null}
                  <Fold title="Record a review">
                    <form action={recordMarketClearance} className="space-y-3">
                      {hidden}
                      <p className="text-base text-ink">
                        Record only reviews that qualified legal and insurance professionals have completed. This form stores
                        their result and does not replace that review.
                      </p>
                      <Choice label="Legal and regulatory review" name="legal" options={reviewChoices} />
                      <Field label="Legal document reference" name="legalRef" hint="Memo, opinion, or file reference." />
                      <Choice label="Insurance review" name="insurance" options={reviewChoices} />
                      <Field label="Insurance document reference" name="insuranceRef" hint="Policy number or certificate reference." />
                      <Field label="Valid through (optional)" name="expires" type="date" />
                      <Field label="Review notes" name="notes" required hint="Who reviewed this and what they confirmed." />
                      <Save label="Record review" />
                    </form>
                  </Fold>
                  {latest && !latest.revoked_at ? (
                    <Fold title="Revoke clearance">
                      <form action={revokeMarketClearance} className="space-y-3">
                        {hidden}
                        {market.legacy_compliance_exempt ? null : (
                          <p className="text-base text-ink">This stops new paid bookings in {market.name}.</p>
                        )}
                        <Field label="Reason" name="reason" required />
                        <Save label="Revoke clearance" />
                      </form>
                    </Fold>
                  ) : null}
                  {market.legacy_compliance_exempt && summary?.clearance_ok ? (
                    <Fold title="End transition">
                      <form action={endLegacyTransition} className="space-y-3">
                        {hidden}
                        <p className="text-base text-ink">
                          After this, expired or revoked clearance stops new paid bookings in {market.name}. This cannot be undone.
                        </p>
                        <Field label="Reason" name="reason" required />
                        <Check label="Apply the clearance rules to this market" name="confirm" />
                        <Save label="End transition" />
                      </form>
                    </Fold>
                  ) : null}
                  {history.length > 0 ? (
                    <Fold title="Clearance history">
                      <ul className="space-y-3">
                        {history.map((row) => (
                          <li key={row.id} className="border-t border-line pt-3 text-base break-words text-ink">
                            <p className="font-semibold">
                              {clearanceLabel(row, now)} · {formatUsWhen(row.created_at, market.timezone)}
                            </p>
                            <p>Reviewed by {nameOf(row.reviewed_by, "an admin")}</p>
                            <p>Legal: {reviewLabel(row.legal_status)}{row.legal_document_ref ? ` · ${row.legal_document_ref}` : ""}</p>
                            <p>Insurance: {reviewLabel(row.insurance_status)}{row.insurance_document_ref ? ` · ${row.insurance_document_ref}` : ""}</p>
                            {row.approved_at ? <p>Approved {formatSignupDate(row.approved_at, market.timezone)}</p> : null}
                            {row.expires_at ? <p>Expires {formatUsWhen(row.expires_at, market.timezone)}</p> : null}
                            {row.revoked_at ? (
                              <p>Revoked {formatSignupDate(row.revoked_at, market.timezone)}: {row.revocation_reason}</p>
                            ) : null}
                            <p className="text-muted">{row.notes}</p>
                          </li>
                        ))}
                      </ul>
                    </Fold>
                  ) : null}
                </div>

                {market.legacy_operating ? null : (
                  <div className="space-y-3">
                    <h3 className="text-lg font-semibold text-ink">Driver credentials</h3>
                    <ul className="text-base text-ink">
                      {needs.map((need) => (
                        <li key={need.requirement}>
                          {need.label}: {need.required ? "required" : "optional"}
                          {need.needs_expiration ? ", needs an expiration date" : ""}
                        </li>
                      ))}
                    </ul>
                    <Fold title="Change extra credentials">
                      <div className="space-y-6">
                        <p className="text-base text-ink">
                          Making a credential required stops new work for drivers here until theirs is approved.
                        </p>
                        {[...needs.filter((need) => !reusesDriverDocument(need.requirement)), null].map((need) => (
                          <form key={need?.requirement ?? "new"} action={saveMarketRequirement} className="space-y-2">
                            {hidden}
                            <input type="hidden" name="requirement" value={need?.requirement ?? ""} />
                            <Field label={need ? "Credential name" : "New credential name"} name="title" value={need?.label} required />
                            <Check label="Required" name="required" on={need?.required} />
                            <Check label="Needs an expiration date" name="hasExpiration" on={need?.needs_expiration} />
                            <Save label={need ? `Save ${need.label}` : "Add credential"} />
                          </form>
                        ))}
                      </div>
                    </Fold>
                    <Fold title="Add a ZIP code">
                      <form action={addMarketZip} className="space-y-3">
                        {hidden}
                        <p className="text-base text-ink">Use the center point from the Census ZIP code area data.</p>
                        <Field label="ZIP code" name="zip" required />
                        <Field label="City" name="city" required />
                        <Field label="Latitude" name="latitude" required />
                        <Field label="Longitude" name="longitude" required />
                        <Save label="Add ZIP code" />
                      </form>
                    </Fold>
                  </div>
                )}
              </section>
            );
          })}

          <section aria-label="Locations to review" className="space-y-3 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
            <h2 className="font-display text-2xl font-semibold text-ink">Locations to review</h2>
            <p className="text-base text-muted">
              These records have a missing, unknown, or mismatched ZIP. Their existing access and bookings continue.
            </p>
            <h3 className="text-lg font-semibold text-ink">Drivers ({driverFlags.count ?? 0})</h3>
            {flaggedDrivers.length === 0 ? <p className="text-base text-ink">No drivers need review.</p> : null}
            <ul>
              {flaggedDrivers.map((row) => (
                <li key={row.profile_id}>
                  <Link href={`/admin/drivers/${row.profile_id}`} className="inline-flex min-h-12 items-center font-semibold text-brand">
                    {nameOf(row.profile_id)} · {row.home_zip || "No ZIP"} · {String(row.status).replaceAll("_", " ")}
                  </Link>
                </li>
              ))}
            </ul>
            <h3 className="text-lg font-semibold text-ink">Jobs ({jobFlags.count ?? 0})</h3>
            {flaggedJobs.length === 0 ? <p className="text-base text-ink">No jobs need review.</p> : null}
            <ul>
              {flaggedJobs.map((row) => (
                <li key={row.id}>
                  <Link href={`/admin/requests/${row.id}`} className="inline-flex min-h-12 items-center font-semibold text-brand">
                    {row.pickup_area || "No pickup area"} · {String(row.status).replaceAll("_", " ")}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </main>
  );
}
