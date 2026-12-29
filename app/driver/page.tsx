import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { Suspense } from "react";
import { RestrictionNotice } from "@/components/account/restriction-notice";
import { InstallPrompt } from "@/components/pwa/install-prompt";
import { BetaNotice } from "@/components/beta-notice";
import { DriverHome } from "@/components/driver/driver-home";
import { ReadyChecklist } from "@/components/driver/ready-checklist";
import { ForbiddenAlert } from "@/components/forbidden-alert";
import { LoadingMain } from "@/components/loading-main";
import { singleQuery } from "@/lib/auth/query";
import { requireSignedIn } from "@/lib/auth/session";
import { defaultFeeSettings } from "@/lib/fees";
import { loadDriverTerms } from "@/lib/legal/driver-terms-server";
import {
  acceptableDriverTermsVersion,
  driverTermsErrorMessage,
  driverTermsSatisfied,
} from "@/lib/legal/driver-terms-version";
import { driverMarkets } from "@/lib/markets";
import { hasOtherMarket } from "@/lib/markets/rules";
import { formatCents } from "@/lib/money";
import { applicationStatusCopy } from "@/lib/driver/application-status";
import { prelaunchPayoutLine } from "@/lib/driver/prelaunch";
import { loadPrelaunchMarket } from "@/lib/driver/prelaunch-load";
import { checklistItems, checklistProgress } from "@/lib/driver/checklist";
import type { CoverageDraft } from "@/lib/driver/coverage";
import { loadCoverageSummaries } from "@/lib/driver/coverage-summaries";
import { loadCoveragePrompts } from "@/lib/driver/coverage-prompt-load";
import { ledgerBuckets } from "@/lib/payments/ledger-summary";
import { loadDriverJobs } from "@/lib/jobs/contact-access";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Driver home",
};

export default function DriverPage({ searchParams }: PageProps<"/driver">) {
  return (
    <Suspense fallback={<LoadingMain />}>
      <DriverContent searchParams={searchParams} />
    </Suspense>
  );
}

async function AssignedLinks() {
  const supabase = await createClient();
  const { jobs: data } = await loadDriverJobs(supabase);
  if (data.length === 0) return null;
  return (
    <section className="mt-4" aria-label="Your jobs">
    <h2 className="font-display text-2xl font-semibold text-ink">Your jobs</h2>
    <ul className="mt-3 space-y-2">
      {data.map((job) => (
        <li key={job.id}>
          <Link
            href={`/driver/jobs/${job.id}`}
            className="block min-h-12 rounded-3xl bg-paper-raised p-4 font-semibold text-brand ring-1 ring-line"
          >
            {job.service} · {job.status}
          </Link>
        </li>
      ))}
    </ul>
    </section>
  );
}

async function DriverContent({
  searchParams,
}: {
  searchParams: PageProps<"/driver">["searchParams"];
}) {
  const session = await requireSignedIn("/driver");
  const params = await searchParams;
  const forbidden = singleQuery(params.error) === "forbidden";
  const saved = singleQuery(params.saved);

  const supabase = await createClient();
  const { data: application } = await supabase
    .from("drivers")
    .select(
      "status, review_note, is_online, first_online_at, license_url, license_expires, insurance_expires, insurance_url, checklist_required, agreement_signed_at, terms_version, training_completed_at, services, kit_saved_at, offline_job_alerts",
    )
    .eq("profile_id", session.userId)
    .maybeSingle();
  const { data: coverageRow } = await supabase
    .from("driver_feed_filters")
    .select("cities, zips, radius_miles, radius_zip")
    .eq("profile_id", session.userId)
    .maybeSingle();
  const coverage: CoverageDraft = coverageRow
    ? {
        cities: coverageRow.cities ?? [],
        zips: coverageRow.zips ?? [],
        radius: coverageRow.radius_miles,
        radiusZip: coverageRow.radius_zip ?? "",
        summary: (await loadCoverageSummaries(supabase, session.userId)).get(session.userId),
      }
    : { cities: [], zips: [], radius: null, radiusZip: "" };
  const { data: vehicle } = await supabase
    .from("vehicles")
    .select("type, approved, make, photo_url")
    .eq("driver_id", session.userId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data: notes } = application
    ? await supabase.from("driver_item_reviews").select("item, note").eq("driver_id", session.userId)
    : { data: null };
  const noteMap = Object.fromEntries((notes ?? []).map((row) => [row.item, row.note]));
  const items = application
    ? checklistItems({
        vehicleType: vehicle?.type ?? null,
        insuranceUrl: application.insurance_url ?? null,
        trainingDone: Boolean(application.training_completed_at),
        notes: noteMap,
      })
    : [];
  const approved = application && ["active", "approved_new"].includes(application.status);
  const waiting = application?.status === "pending_review" || application?.status === "applied";
  // A driver who is still Online keeps the switch so they can turn it off.
  const prelaunch =
    (approved || waiting) && !application?.is_online ? await loadPrelaunchMarket(session.userId) : null;
  const statusCopy = applicationStatusCopy(application?.status ?? null, prelaunch);
  const statusLine = waiting
    ? prelaunch
      ? "⏳ Application received"
      : "⏳ Application in review"
    : approved
      ? prelaunch
        ? `✅ Approved for ${prelaunch}`
        : "✅ Approved"
      : null;
  const progress = checklistProgress(items);
  const checklist =
    application && application.status !== "removed" ? (
      <ReadyChecklist
        items={items}
        statusLine={statusLine}
        collapsed={Boolean(approved && progress.done === progress.total)}
        prelaunch={prelaunch}
      />
    ) : null;

  if (session.role === "driver" || application) {
    let earnings: ReturnType<typeof ledgerBuckets> | null = null;
    const [{ data: ledger }, { data: feeRow }, { data: myOffers }, markets, terms, coverageNeeded] = await Promise.all([
      approved
        ? supabase.from("ledger_entries").select("status, amount_cents").eq("driver_id", session.userId)
        : Promise.resolve({ data: null }),
      supabase.from("platform_settings").select("platform_bps, platform_min_cents, service_bps, service_fixed_cents").eq("id", 1).maybeSingle(),
      supabase
        .from("job_offers")
        .select("id, job_id, driver_amount_cents, platform_fee_cents, status")
        .eq("driver_id", session.userId)
        .eq("status", "active")
        .order("created_at", { ascending: false })
        .limit(10),
      driverMarkets(session.userId),
      loadDriverTerms(),
      approved ? loadCoveragePrompts(session.userId) : [],
    ]);
    if (ledger) earnings = ledgerBuckets(ledger);
    const fees = feeRow
      ? {
          platformBps: feeRow.platform_bps,
          platformMinCents: feeRow.platform_min_cents,
          serviceBps: feeRow.service_bps,
          serviceFixedCents: feeRow.service_fixed_cents,
        }
      : defaultFeeSettings;
    return (
      <main className="mx-auto w-full min-w-0 max-w-xl flex-1 overflow-x-clip px-4 py-4">
        <DriverHome
          isOnline={Boolean(application?.is_online)}
          userId={session.userId}
          showFeed={Boolean(application) && application?.status !== "removed" && !prelaunch}
          prelaunch={
            prelaunch && statusCopy ? (
              <section aria-label="Application status" className="rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
                <h2 className="font-display text-2xl font-semibold text-ink">{statusCopy.title}</h2>
                <p className="mt-2 text-base leading-relaxed text-ink">{statusCopy.body}</p>
                {application?.review_note ? (
                  <p className="mt-2 text-base text-ink">Note from Pickuply: {application.review_note}</p>
                ) : null}
                <Link href="/driver/ready/services" className="mt-2 inline-flex min-h-12 items-center font-semibold text-brand">
                  Edit areas I cover
                </Link>
              </section>
            ) : null
          }
          approved={Boolean(approved)}
          vehicleType={vehicle?.type ?? null}
          everOnline={Boolean(application?.first_online_at)}
          promptDismissed={(await cookies()).get("pickuply.online-prompt")?.value === "dismissed"}
          termsAccepted={driverTermsSatisfied(application?.terms_version, terms?.current.sufficientVersions ?? [])}
          termsVersion={acceptableDriverTermsVersion(terms)}
          termsAcceptError={driverTermsErrorMessage(singleQuery(params.error))}
          coverage={coverage}
          coverageNeeded={coverageNeeded ?? undefined}
          offlineAlerts={application?.offline_job_alerts !== false}
          fees={fees}
          setup={!approved ? checklist : null}
          marketName={hasOtherMarket(markets) ? markets.map((market) => market.name).join(" and ") : undefined}
        />
        <p className="mt-6 text-sm font-semibold tracking-wide text-brand uppercase">Driver</p>
        <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-ink">Driver home</h1>
        {prelaunch ? null : <InstallPrompt audience="driver" />}
        {coverageNeeded === null ? (
          <p role="alert" className="mt-3 text-base text-danger">We couldn&apos;t check your area setup. Refresh to try again.</p>
        ) : null}
        <RestrictionNotice surface="driver" />
        <BetaNotice from="/driver" />
        {approved && !application?.insurance_url ? (
          <p className="mt-3 text-base text-ink">Add your insurance card.</p>
        ) : null}
        {saved ? (
          <p role="status" className="mt-3 text-base font-semibold text-ink">
            Saved
          </p>
        ) : null}
        {statusCopy && !prelaunch ? (
          <section className="mt-4" aria-label="Application status">
            <h2 className="font-display text-2xl font-semibold text-ink">{statusCopy.title}</h2>
            <p className="mt-2 text-base leading-relaxed text-ink">{statusCopy.body}</p>
            {application?.review_note ? (
              <p className="mt-2 text-base text-ink">Note from Pickuply: {application.review_note}</p>
            ) : null}
            {application?.status === "removed" ? (
              <Link href="/support" className="mt-3 inline-flex min-h-12 items-center font-semibold text-brand">
                Contact support
              </Link>
            ) : null}
          </section>
        ) : null}
        {session.role === "driver" ? (
          <p className="mt-3">
            <Link href="/driver/notifications" className="inline-flex min-h-12 items-center font-semibold text-brand">
              Alerts
            </Link>
          </p>
        ) : (
          <p className="mt-3 text-base text-muted">Payout setup opens after you are approved.</p>
        )}
        {approved && session.role === "driver" ? (
          <section className="mt-4 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
            <h2 className="font-display text-2xl font-semibold text-ink">Set up payouts to get paid</h2>
            {prelaunch ? (
              <p className="mt-2 text-base text-ink">{prelaunchPayoutLine(prelaunch)}</p>
            ) : (
            <p className="mt-2 text-base text-ink">Earnings stay held until payouts are set up. This does not block going Online. Your earnings become eligible for transfer after the customer's payment is captured and Stripe makes the funds available. A transfer is not a bank deposit.</p>
            )}
            <Link href="/driver/earnings" className="mt-3 inline-flex min-h-12 items-center font-semibold text-brand">
              Set up payouts
            </Link>
          </section>
        ) : null}
        {application?.status === "approved_new" && !prelaunch ? (
          <p className="mt-3 text-base text-muted">
            New drivers see jobs an admin invites them to. You will not see the full public feed yet.
          </p>
        ) : null}
        {(myOffers ?? []).length > 0 ? (
          <section className="mt-6" aria-label="Active offers">
            <h2 className="font-display text-2xl font-semibold text-ink">Active offers</h2>
            <ul className="mt-3 grid gap-2">
              {(myOffers ?? []).map((offer) => (
                <li key={offer.id} className="rounded-3xl bg-paper-raised p-3 ring-1 ring-line">
                  <p>Job Amount: {formatCents(offer.driver_amount_cents + offer.platform_fee_cents)}</p>
                  <p className="font-semibold">Your Estimated Earnings: {formatCents(offer.driver_amount_cents)}</p>
                  <Link href={`/driver/open/${offer.job_id}`} className="mt-2 inline-flex min-h-12 items-center font-semibold text-brand">
                    View details
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {earnings ? (
          <section className="mt-6 grid grid-cols-3 gap-2" aria-label="Earnings">
            <div className="rounded-3xl bg-paper-raised p-3 ring-1 ring-line">
              <p className="text-xs font-semibold text-muted">Completed</p>
              <p className="mt-1 font-semibold text-ink">{formatCents(earnings.completedCents)}</p>
            </div>
            <div className="rounded-3xl bg-paper-raised p-3 ring-1 ring-line">
              <p className="text-xs font-semibold text-muted">Pending</p>
              <p className="mt-1 font-semibold text-ink">{formatCents(earnings.pendingCents)}</p>
            </div>
            <div className="rounded-3xl bg-paper-raised p-3 ring-1 ring-line">
              <p className="text-xs font-semibold text-muted">Transferred</p>
              <p className="mt-1 font-semibold text-ink">{formatCents(earnings.transferredCents)}</p>
            </div>
          </section>
        ) : null}
        {approved ? checklist : null}
        {forbidden ? <ForbiddenAlert /> : null}
        {approved ? <AssignedLinks /> : null}
      </main>
    );
  }

  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center px-5 py-14">
      <p className="text-sm font-semibold tracking-wide text-brand uppercase">Driver</p>
      <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-ink">
        Become a driver
      </h1>
      <p className="mt-4 text-lg leading-relaxed text-muted">
        Have a truck or van? You can haul items for people nearby. Submit an application and we
        will review your documents.
      </p>
      {forbidden ? <ForbiddenAlert /> : null}
      <Link
        href="/driver/onboarding"
        className="mt-8 inline-flex min-h-12 items-center justify-center self-start rounded-full bg-brand px-6 text-base font-semibold text-white transition-colors hover:bg-brand-dark"
      >
        Start driver signup
      </Link>
    </main>
  );
}
