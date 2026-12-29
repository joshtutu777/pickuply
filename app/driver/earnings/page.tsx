import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { refreshPayoutSetup, startPayoutSetup } from "@/app/driver/connect/actions";
import { BackLink } from "@/components/back-link";
import { LoadingMain } from "@/components/loading-main";
import { requireSignedIn } from "@/lib/auth/session";
import { prelaunchPayoutLine } from "@/lib/driver/prelaunch";
import { loadPrelaunchMarket } from "@/lib/driver/prelaunch-load";
import { payoutSetupLabel, requirementLabels } from "@/lib/payments/requirements";
import { refreshConnectAccount } from "@/lib/payments/connect";
import { currentStripeLivemode } from "@/lib/payments/payments-mode";
import { earningsTransferSentence, formatEastern } from "@/lib/payments/payout-hold";
import { formatCents } from "@/lib/money";
import { earningsAvailability } from "@/lib/payments/earnings";
import { arrivalDetail, earningsTimeline } from "@/lib/payments/earnings-timeline";
import { payoutStatusLabel } from "@/lib/payments/payout-allocate";
import { ledgerBuckets } from "@/lib/payments/ledger-summary";
import { createClient } from "@/lib/supabase/server";

export default function EarningsPage({ searchParams }: PageProps<"/driver/earnings">) {
  return (
    <Suspense fallback={<LoadingMain />}>
      <Earnings searchParams={searchParams} />
    </Suspense>
  );
}

async function Earnings({ searchParams }: { searchParams: PageProps<"/driver/earnings">["searchParams"] }) {
  await connection();
  const session = await requireSignedIn("/driver/earnings");
  if (session.role !== "driver") {
    return (
      <main className="mx-auto w-full max-w-xl flex-1 px-4 py-8">
        <BackLink href="/driver" label="Driver home" />
        <h1 className="font-display text-4xl font-semibold text-ink">Earnings</h1>
        <p className="mt-4 text-base text-muted">Payout setup is for drivers.</p>
      </main>
    );
  }
  const query = await searchParams;
  const supabase = await createClient();
  const { data } = await supabase
    .from("driver_connect_accounts")
    .select("stripe_account_id, charges_enabled, payouts_enabled, details_submitted, requirements_due, disabled_reason")
    .eq("driver_id", session.userId)
    .eq("livemode", currentStripeLivemode())
    .maybeSingle();

  if (query.connect === "return" && data?.stripe_account_id) {
    try {
      await refreshConnectAccount(session.userId, data.stripe_account_id);
    } catch {
      // The page still shows the last saved status.
    }
  }

  const { data: fresh } = await supabase
    .from("driver_connect_accounts")
    .select("stripe_account_id, charges_enabled, payouts_enabled, details_submitted, requirements_due, disabled_reason")
    .eq("driver_id", session.userId)
    .eq("livemode", currentStripeLivemode())
    .maybeSingle();
  const missing = requirementLabels(fresh?.requirements_due ?? []);
  const ready = Boolean(fresh?.payouts_enabled);
  const [{ data: entries }, { data: lines, error: lineError }, { data: statements }] = await Promise.all([
    supabase
      .from("ledger_entries")
      .select("id, job_id, amount_cents, status, hold_reason, transfer_status, external_method, created_at, available_on")
      .eq("driver_id", session.userId)
      .order("created_at", { ascending: false }),
    supabase.rpc("driver_earnings_board"),
    supabase.rpc("driver_payout_statements"),
  ]);
  const prelaunch = ready ? null : await loadPrelaunchMarket(session.userId);
  const totals = ledgerBuckets(entries ?? []);
  const weekAgo = new Date().getTime() - 7 * 24 * 60 * 60 * 1000;
  const week = (entries ?? []).filter((entry) => new Date(entry.created_at).getTime() >= weekAgo);
  const weekTotal = (status: string) =>
    week.filter((entry) => entry.status === status).reduce((sum, entry) => sum + entry.amount_cents, 0);

  return (
    <main className="mx-auto w-full max-w-xl flex-1 px-4 py-8">
      <BackLink href="/driver" label="Driver home" />
      <p className="text-sm font-semibold tracking-wide text-brand uppercase">Driver</p>
      <h1 className="mt-3 font-display text-4xl font-semibold text-ink">Earnings</h1>
      <p className="mt-3 text-base text-muted">
        These totals are your earnings. A card authorization is not earnings until the payment is captured. {earningsTransferSentence}
      </p>
      <section className="mt-6 grid gap-3" aria-label="Earnings summary">
        <div className="rounded-3xl bg-brand p-4 text-white">
          <p className="text-sm font-semibold">Completed earnings</p>
          <p className="mt-1 font-display text-3xl font-semibold">{formatCents(totals.completedCents)}</p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <MoneyBox label="Pending" cents={sumStatus(entries ?? [], ["pending"])} />
          <MoneyBox label="Held" cents={sumStatus(entries ?? [], ["held", "held_until_onboarding"])} />
          <MoneyBox label="Eligible for transfer" cents={sumStatus(entries ?? [], ["ready"])} />
          <MoneyBox label="Transferred" cents={sumStatus(entries ?? [], ["transferred"])} />
        </div>
      </section>
      <section className="mt-6 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
        <h2 className="text-lg font-semibold text-ink">{payoutSetupLabel(fresh)}</h2>
        {ready ? (
          <p className="mt-2 text-base text-ink">Stripe can send your earnings. Bank deposit timing is separate and shows after a transfer.</p>
        ) : (
          <p className="mt-2 text-base text-ink">
            {prelaunch ? prelaunchPayoutLine(prelaunch) : "You can still take jobs."} Earnings stay held until Stripe can pay you, unless an admin records an outside payment.
          </p>
        )}
        {fresh?.disabled_reason ? (
          <p className="mt-2 text-base text-danger">Stripe paused this payout account. Open setup to see what they need.</p>
        ) : null}
        {missing.length > 0 ? (
          <ul className="mt-3 list-disc pl-5 text-base text-ink">
            {missing.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ) : null}
        <form action={startPayoutSetup} className="mt-4">
          <button type="submit" className="inline-flex min-h-12 items-center justify-center rounded-full bg-brand px-6 font-semibold text-white">
            {fresh ? (ready ? "Review payout setup" : "Finish payout setup") : "Set up payouts"}
          </button>
        </form>
        {fresh ? (
          <form action={refreshPayoutSetup} className="mt-2">
            <button type="submit" className="inline-flex min-h-12 items-center font-semibold text-brand">
              Check payout status
            </button>
          </form>
        ) : null}
        {typeof query.error === "string" ? <p className="mt-3 text-base text-danger">{query.error}</p> : null}
        {query.saved === "1" ? <p className="mt-3 text-base text-ink">Payout status updated.</p> : null}
      </section>
      <section className="mt-4 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
        <h2 className="text-lg font-semibold text-ink">This week</h2>
        <p>Pending {formatCents(weekTotal("pending"))}</p>
        <p>Held {formatCents(weekTotal("held") + weekTotal("held_until_onboarding"))}</p>
        <p>Transferred {formatCents(weekTotal("transferred"))}</p>
        <p className="mt-2 text-base text-muted">
          A transfer moves earnings into your Stripe account. A transfer is not a bank deposit. Stripe's arrival date is not a guaranteed time.
        </p>
        {lineError ? <p className="mt-3 text-danger">Earnings details are not available yet.</p> : null}
        {(statements ?? []).length === 0 ? <p className="mt-3">No bank payout yet.</p> : null}
        <ul className="mt-3 grid gap-3">
          {(statements ?? []).map((payout: {
            stripe_payout_id: string;
            amount_cents: number | null;
            status: string;
            arrival_date: string | null;
            destination_bank: string | null;
            destination_last4: string | null;
            initiated_at: string | null;
            paid_at: string | null;
            failure_message: string | null;
            previous_status?: string | null;
            allocations: { ledger_id?: string; amount_cents?: number; area?: string }[] | null;
          }) => {
            const allocations = Array.isArray(payout.allocations) ? payout.allocations : [];
            const allocated = allocations.reduce((sum: number, item: { amount_cents?: number }) => sum + (item.amount_cents ?? 0), 0);
            return (
              <li key={payout.stripe_payout_id} className="rounded-2xl bg-paper px-3 py-3 ring-1 ring-line">
                <p className="font-semibold">{formatCents(payout.amount_cents ?? 0)} · {payoutStatusLabel(payout.status)}</p>
                {payout.previous_status === "paid" && payout.status === "failed" ? <p>The bank payout was unsuccessful and is under review.</p> : null}
                <p>{arrivalDetail(payout.arrival_date)}</p>
                <p>{payout.destination_bank ? `${payout.destination_bank} ` : "Bank "}{payout.destination_last4 ? `ending ${payout.destination_last4}` : "on file with Stripe"}</p>
                {payout.initiated_at ? <p>Started {formatEastern(payout.initiated_at)}</p> : null}
                {payout.paid_at ? <p>Stripe marked it paid {formatEastern(payout.paid_at)}</p> : null}
                {payout.failure_message ? <p>{payout.failure_message}</p> : null}
                <ul className="mt-2 grid gap-1">
                  {allocations.map((item: { ledger_id?: string; amount_cents?: number; area?: string }) => (
                    <li key={item.ledger_id}>{formatCents(item.amount_cents ?? 0)} from {item.area || "a booking"}</li>
                  ))}
                </ul>
                {payout.amount_cents != null && allocated !== payout.amount_cents ? (
                  <p>Part of this payout is not matched to a booking yet.</p>
                ) : null}
              </li>
            );
          })}
        </ul>
        {(lines ?? []).length === 0 && (entries ?? []).length === 0 ? <p className="mt-3">No earnings yet.</p> : null}
        <ul className="mt-3 grid gap-3">
          {(lines ?? []).filter((entry: { amount_cents: number }) => entry.amount_cents > 0).map((entry: {
            ledger_id: string;
            amount_cents: number;
            area: string | null;
            captured_at: string | null;
            available_on: string | null;
            status: string;
            transferred_at: string | null;
            payout_status: "pending" | "in_transit" | "paid" | "failed" | "canceled" | null;
            previous_status?: "pending" | "in_transit" | "paid" | "failed" | "canceled" | null;
            payout_amount_cents: number | null;
            allocation_cents: number | null;
            arrival_date: string | null;
            payout_initiated_at: string | null;
            payout_paid_at: string | null;
            destination_bank: string | null;
            destination_last4: string | null;
            failure_message: string | null;
            entry_kind?: string | null;
          }) => {
            const steps = earningsTimeline({
              amountCents: entry.amount_cents,
              paymentCollectedAt: entry.captured_at,
              availableOn: entry.available_on,
              transferred: entry.status === "transferred" || entry.status === "externally_paid",
              transferredAt: entry.transferred_at,
              payoutStatus: entry.payout_status,
              previousPayoutStatus: entry.previous_status ?? null,
              payoutAmountCents: entry.payout_amount_cents,
              allocationCents: entry.allocation_cents,
              arrivalDate: entry.arrival_date,
              payoutInitiatedAt: entry.payout_initiated_at,
              payoutPaidAt: entry.payout_paid_at,
              destinationBank: entry.destination_bank,
              destinationLast4: entry.destination_last4,
              failureMessage: entry.failure_message,
              now: new Date().toISOString(),
            });
            return (
              <li key={entry.ledger_id} className="rounded-2xl bg-paper px-3 py-3 ring-1 ring-line">
                <p className="font-semibold">
                  {formatCents(entry.amount_cents)} · {entry.entry_kind === "tip" ? "Tip" : entry.area || "Booking"}
                </p>
                <p className="text-sm text-muted">
                  {entry.entry_kind === "tip" ? "Tip payment" : "Delivery earnings"} · {earningsAvailability(entry.status).label}
                  {entry.available_on ? ` · available ${formatEastern(entry.available_on)}` : ""}
                </p>
                <ol className="mt-2 grid gap-2">
                  {steps.map((step) => (
                    <li key={step.id}>
                      <p className="font-semibold">{step.label}</p>
                      <p className="text-sm text-muted">{step.detail}</p>
                    </li>
                  ))}
                </ol>
              </li>
            );
          })}
        </ul>
      </section>
      <p className="mt-4">
        <Link href="/driver" className="inline-flex min-h-12 items-center font-semibold text-brand">
          Driver home
        </Link>
      </p>
    </main>
  );
}

function sumStatus(entries: { status: string; amount_cents: number }[], statuses: string[]) {
  return entries.filter((entry) => statuses.includes(entry.status)).reduce((sum, entry) => sum + entry.amount_cents, 0);
}

function MoneyBox({ label, cents }: { label: string; cents: number }) {
  return (
    <div className="rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
      <p className="text-sm font-semibold text-muted">{label}</p>
      <p className="mt-1 text-xl font-semibold text-ink">{formatCents(cents)}</p>
    </div>
  );
}
