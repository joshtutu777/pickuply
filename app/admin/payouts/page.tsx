import { Suspense } from "react";
import Link from "next/link";
import { checkReturnedFunds, recordOutsidePayment, recoverDeduction, recoverReversal, matchHistoricalPayout, releasePayoutBlock, resolvePayoutException, setAutomatedPayouts, setPayoutExclusion, setPayoutOperatingMode, setPayoutPilot } from "@/app/admin/payouts/actions";
import { BackLink } from "@/components/back-link";
import { LoadingMain } from "@/components/loading-main";
import { IncludeTestData } from "@/components/admin/include-test-data";
import { inTestLane, includeTestParam } from "@/lib/admin/test-lane";
import { resolveTestLane } from "@/lib/admin/test-lane-server";
import { PersonLink } from "@/components/admin/person-link";
import { requireAdmin } from "@/lib/auth/session";
import { currentStripeLivemode } from "@/lib/payments/payments-mode";
import { earningsTransferSentence, formatEastern } from "@/lib/payments/payout-hold";
import { formatCents } from "@/lib/money";
import { arrivalDetail } from "@/lib/payments/earnings-timeline";
import { payoutStatusLabel, returnReconciliationLabel } from "@/lib/payments/payout-allocate";
import { readPilotBank } from "@/lib/payments/payouts";
import { createClient } from "@/lib/supabase/server";

export default function PayoutsPage({ searchParams }: PageProps<"/admin/payouts">) {
  return (
    <Suspense fallback={<LoadingMain />}>
      <Payouts searchParams={searchParams} />
    </Suspense>
  );
}

async function Payouts({ searchParams }: { searchParams: PageProps<"/admin/payouts">["searchParams"] }) {
  const session = await requireAdmin("/admin/payouts");
  const query = await searchParams;
  const lane = await resolveTestLane(includeTestParam(query.includeTest));
  const supabase = await createClient();
  const [{ data: entries }, { data: recoveries }, { data: drivers }, { data: accounts }, { data: settings }, { data: payoutRun }, { data: bankPayouts }, { data: claims }, { data: exceptions }, { data: unpaid }] = await Promise.all([
    supabase
      .from("ledger_entries")
      .select("id, job_id, driver_id, amount_cents, status, hold_reason, transfer_status, stripe_transfer_id, external_method, available_on, hold_until, entry_kind")
      .order("created_at", { ascending: false })
      .limit(50),
    supabase
      .from("recovery_obligations")
      .select("id, amount_cents, status, reason, ledger_id")
      .eq("status", "recovery_due")
      .limit(25),
    supabase.from("drivers").select("profile_id, status").in("status", ["approved_new", "active", "paused"]),
    supabase.from("driver_connect_accounts").select("driver_id, payouts_enabled, disabled_reason").eq("livemode", currentStripeLivemode()),
    supabase.from("platform_settings").select("automated_payouts_enabled, payout_pilot_driver_id, payout_operating_mode, payout_scheduler_at, payout_recovery_at, payout_watchdog_at, payout_scheduler_stale").eq("id", 1).maybeSingle(),
    supabase.from("cron_job_runs").select("finished_at, ok, error_message").eq("job_name", "payouts").maybeSingle(),
    supabase.from("driver_bank_payouts").select("stripe_payout_id, driver_id, amount_cents, status, previous_status, arrival_date, destination_last4, destination_bank, failure_message, failure_balance_transaction, balance_transaction, return_funds_available, failed_at, automatic, source, initiated_at, created_at").order("created_at", { ascending: false }).limit(30),
    supabase.from("stripe_payout_claims").select("id, driver_id, amount_cents, state, failure_kind, failure_message, created_at").in("state", ["sending", "ambiguous", "failed"]).order("created_at", { ascending: false }).limit(30),
    supabase.from("payout_reconciliation_exceptions").select("id, driver_id, stripe_payout_id, amount_cents, reason, created_at, resolved_at").is("resolved_at", null).order("created_at", { ascending: false }).limit(30),
    supabase.rpc("admin_unpaid_earnings"),
  ]);
  const pilotId = settings?.payout_pilot_driver_id ?? null;
  const payoutsOn = Boolean(settings?.automated_payouts_enabled);
  const payoutMode = settings?.payout_operating_mode === "pilot" || settings?.payout_operating_mode === "all" ? settings.payout_operating_mode : "disabled";
  const [{ data: recoveryRun }, { data: summary }, { data: restoreRows }] = await Promise.all([
    supabase.from("cron_job_runs").select("finished_at, ok, error_message").eq("job_name", "payout-recovery").maybeSingle(),
    supabase.rpc("admin_payout_rollout_summary"),
    supabase.from("driver_payout_enrollments").select("driver_id, state, restore_error, restore_attempts, restore_pending, updated_at").not("restore_error", "is", null).order("updated_at", { ascending: false }).limit(20),
  ]);
  const rollout = summary && typeof summary === "object" ? summary as {
    connected_live?: number;
    enrolled?: number;
    awaiting_enrollment?: number;
    excluded?: number;
    needs_review?: number;
    restore_pending?: number;
    restore_deferred?: number;
    pending_payouts?: number;
    failed_payouts?: number;
    exceptions?: number;
    eligible?: number;
    ineligible?: number;
  } : {};
  const [{ data: me }, { data: pilotChoices }, { data: pilotProfile }, { data: pilotAccount }] = await Promise.all([
    supabase.from("profiles").select("is_test").eq("id", session.userId).maybeSingle(),
    supabase.rpc("admin_payout_pilot_choices"),
    pilotId
      ? supabase.from("profiles").select("full_name").eq("id", pilotId).maybeSingle()
      : Promise.resolve({ data: null as { full_name: string | null } | null }),
    pilotId
      ? supabase.from("driver_connect_accounts").select("stripe_account_id").eq("driver_id", pilotId).eq("livemode", currentStripeLivemode()).maybeSingle()
      : Promise.resolve({ data: null as { stripe_account_id: string } | null }),
  ]);
  const pilotBank = pilotAccount?.stripe_account_id
    ? await readPilotBank(pilotAccount.stripe_account_id, currentStripeLivemode())
    : null;
  const readyAccounts = new Set((accounts ?? []).filter((account) => account.payouts_enabled).map((account) => account.driver_id));
  const entryJobs = [...new Set((entries ?? []).map((entry) => entry.job_id))];
  const driverIds = (drivers ?? []).map((driver) => driver.profile_id);
  const [{ data: jobFlags }, { data: driverFlags }] = await Promise.all([
    entryJobs.length ? supabase.from("jobs").select("id, is_test").in("id", entryJobs) : Promise.resolve({ data: [] as { id: string; is_test: boolean }[] }),
    driverIds.length ? supabase.from("profiles").select("id, is_test").in("id", driverIds) : Promise.resolve({ data: [] as { id: string; is_test: boolean }[] }),
  ]);
  const testJobs = new Map((jobFlags ?? []).map((row) => [row.id, row.is_test === true]));
  const testDrivers = new Map((driverFlags ?? []).map((row) => [row.id, row.is_test === true]));
  const laneEntries = (entries ?? []).filter((entry) => inTestLane(testJobs.get(entry.job_id) ?? false, lane));
  const laneDrivers = (drivers ?? []).filter((driver) => inTestLane(testDrivers.get(driver.profile_id) ?? false, lane));
  const needsOnboarding = laneDrivers.filter((driver) => !readyAccounts.has(driver.profile_id));
  const nameIds = [...new Set([
    ...needsOnboarding.map((driver) => driver.profile_id),
    ...(bankPayouts ?? []).map((payout) => payout.driver_id),
    ...(exceptions ?? []).map((item) => item.driver_id),
  ])];
  const payoutIds = (bankPayouts ?? []).map((payout) => payout.stripe_payout_id);
  const [{ data: nameRows }, { data: allocationRows }] = await Promise.all([
    nameIds.length
      ? supabase.from("profiles").select("id, full_name").in("id", nameIds)
      : Promise.resolve({ data: [] as { id: string; full_name: string | null }[] }),
    payoutIds.length
      ? supabase.from("driver_payout_allocations").select("stripe_payout_id, ledger_id, amount_cents").in("stripe_payout_id", payoutIds)
      : Promise.resolve({ data: [] as { stripe_payout_id: string; ledger_id: string; amount_cents: number }[] }),
  ]);
  const names = new Map((nameRows ?? []).map((row) => [row.id, row.full_name]));
  const linkedLedgerIds = [...new Set((allocationRows ?? []).map((row) => row.ledger_id))];
  const { data: linkedLedgers } = linkedLedgerIds.length
    ? await supabase.from("ledger_entries").select("id, job_id, stripe_transfer_id").in("id", linkedLedgerIds)
    : { data: [] as { id: string; job_id: string; stripe_transfer_id: string | null }[] };
  const linkedJobIds = [...new Set([...(linkedLedgers ?? []).map((row) => row.job_id), ...entryJobs])];
  const { data: areaRows } = linkedJobIds.length
    ? await supabase.from("jobs").select("id, pickup_area").in("id", linkedJobIds)
    : { data: [] as { id: string; pickup_area: string | null }[] };
  const ledgerById = new Map((linkedLedgers ?? []).map((row) => [row.id, row]));
  const areaByJob = new Map((areaRows ?? []).map((row) => [row.id, row.pickup_area]));
  const bookingsByPayout = new Map<string, { ledgerId: string; jobId: string; area: string | null; amountCents: number; transferId: string | null }[]>();
  for (const row of allocationRows ?? []) {
    const ledger = ledgerById.get(row.ledger_id);
    const list = bookingsByPayout.get(row.stripe_payout_id) ?? [];
    list.push({
      ledgerId: row.ledger_id,
      jobId: ledger?.job_id ?? "",
      area: ledger ? areaByJob.get(ledger.job_id) ?? null : null,
      amountCents: row.amount_cents,
      transferId: ledger?.stripe_transfer_id ?? null,
    });
    bookingsByPayout.set(row.stripe_payout_id, list);
  }
  const failedTransfers = laneEntries.filter((entry) => entry.transfer_status === "failed");

  return (
    <main className="px-4 py-8">
      <BackLink href="/admin" label="Admin" />
      <h1 className="font-display text-4xl font-semibold text-ink">Payouts</h1>
      {lane === "test" ? null : (
        <IncludeTestData include={lane === "all"} path="/admin/payouts" search={lane === "all" ? "includeTest=1" : ""} />
      )}
      <p className="mt-2 text-base text-muted">
        A transfer sends earnings to the driver Stripe account. It is not a deposit in their bank. Paid outside Stripe is an admin record, not a transfer.
      </p>
      {query.saved === "1" ? <p className="mt-4">Saved.</p> : null}
      <section className="mt-6 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
        <h2 className="text-2xl font-semibold">Automated bank payouts</h2>
        <p className="mt-2">These payouts are {payoutsOn ? "on" : "off"}. The mode is {payoutMode === "all" ? "all eligible drivers" : payoutMode === "pilot" ? "one pilot driver" : "disabled"}. Turning them off stops new bank payouts. Transfers, booking payments, and payout updates from Stripe keep running.</p>
        <p className="mt-2">Scheduler: {payoutRun ? `${payoutRun.ok ? "Succeeded" : "Failed"} ${new Date(payoutRun.finished_at).toLocaleString()}` : "No payout run has been recorded."}{settings?.payout_scheduler_stale ? " The last successful payout run is stale." : ""}</p>
        <p className="mt-2">Recovery: {recoveryRun ? `${recoveryRun.ok ? "Succeeded" : "Failed"} ${new Date(recoveryRun.finished_at).toLocaleString()}` : "No recovery run has been recorded."}{settings?.payout_watchdog_at ? ` Database watch last ran ${new Date(settings.payout_watchdog_at).toLocaleString()}.` : " The database watch has not run yet."}</p>
        <p className="mt-2">Live connected drivers: {rollout.connected_live ?? 0}. Eligible from Pickuply records: {rollout.eligible ?? 0}. Not eligible: {rollout.ineligible ?? 0}. Enrolled: {rollout.enrolled ?? 0}. Waiting to enroll: {rollout.awaiting_enrollment ?? 0}. Excluded: {rollout.excluded ?? 0}. Needs review: {rollout.needs_review ?? 0}. Waiting to restore a Stripe schedule: {(rollout.restore_pending ?? 0) + (rollout.restore_deferred ?? 0)}. Pending or in transit: {rollout.pending_payouts ?? 0}. Failed: {rollout.failed_payouts ?? 0}. Open exceptions: {rollout.exceptions ?? 0}.</p>
        {(restoreRows ?? []).length > 0 ? (
          <ul className="mt-2 grid gap-2">
            {(restoreRows ?? []).map((row) => (
              <li key={row.driver_id} className="rounded-2xl bg-paper px-3 py-3 ring-1 ring-line">
                <p className="font-semibold">Schedule restoration needs attention</p>
                <p><PersonLink id={row.driver_id} role="driver" name={null} fallback="Driver" /></p>
                <p>{row.state}{row.restore_pending ? " · still waiting" : ""}{row.restore_attempts ? ` · ${row.restore_attempts} failed attempt${row.restore_attempts === 1 ? "" : "s"}` : ""}</p>
                <p>{row.restore_error}</p>
              </li>
            ))}
          </ul>
        ) : null}
        {me?.is_test ? <p className="mt-2">A test admin cannot change live payout settings.</p> : (
          <form action={setPayoutOperatingMode} className="mt-3">
            <label htmlFor="payoutMode" className="font-semibold">Operating mode</label>
            <select id="payoutMode" name="mode" defaultValue={payoutMode} className="mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4">
              <option value="disabled">Disabled</option>
              <option value="pilot">Single-driver pilot</option>
              <option value="all">All eligible drivers</option>
            </select>
            <button type="submit" className="mt-2 inline-flex min-h-12 items-center font-semibold text-brand">Save payout mode</button>
          </form>
        )}
        {payoutRun && !payoutRun.ok && payoutRun.error_message ? <p className="text-danger">{payoutRun.error_message}</p> : null}
        {me?.is_test ? null : (
        <form action={setAutomatedPayouts} className="mt-3">
          <label className="flex min-h-12 items-center gap-2 font-semibold">
            <input type="checkbox" name="enabled" defaultChecked={payoutsOn} />
            Allow the 15-minute job to start standard bank payouts
          </label>
          <button type="submit" className="mt-2 inline-flex min-h-12 items-center font-semibold text-brand">Save payout switch</button>
        </form>
        )}
        <h3 className="mt-4 text-xl font-semibold">Pilot driver</h3>
        <p className="mt-2">Only the selected driver can be paid, and only while automated payouts are {payoutsOn ? "on" : "off"}. Choosing a driver does not turn payouts on.</p>
        {pilotId ? (
          <p className="mt-2">
            <PersonLink id={pilotId} role="driver" name={pilotProfile?.full_name} fallback="Selected driver" />.{" "}
            {pilotBank
              ? `${pilotBank.bankName || "Bank"} ending ${pilotBank.last4}`
              : pilotAccount?.stripe_account_id
                ? "The bank account could not be read."
                : "No bank account is on file for this payout mode."}
          </p>
        ) : (
          <p className="mt-2">No pilot driver is selected. Nobody will be paid.</p>
        )}
        {me?.is_test ? <p className="mt-2">A test admin cannot choose the pilot driver.</p> : null}
        {payoutsOn ? <p className="mt-2">Turn automated payouts off before changing the pilot driver.</p> : null}
        {!me?.is_test ? (
          <form action={setPayoutExclusion} className="mt-4">
            <label htmlFor="excludedDriver" className="font-semibold">Exclude a driver from managed payouts</label>
            <select id="excludedDriver" name="driverId" className="mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4">
              <option value="">Choose a driver</option>
              {(pilotChoices ?? []).map((choice: { driver_id: string; full_name: string | null }) => (
                <option key={choice.driver_id} value={choice.driver_id}>{choice.full_name || "Driver"}</option>
              ))}
            </select>
            <label htmlFor="exclusionReason" className="mt-2 block font-semibold">Reason</label>
            <input id="exclusionReason" name="reason" className="mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4" />
            <label className="mt-2 flex min-h-12 items-center gap-2 font-semibold">
              <input type="checkbox" name="excluded" defaultChecked />
              Exclude this driver and restore the original Stripe schedule when it is safe
            </label>
            <button type="submit" className="mt-2 inline-flex min-h-12 items-center font-semibold text-brand">Save exclusion</button>
          </form>
        ) : null}
        {!me?.is_test && !payoutsOn ? (
          <form action={setPayoutPilot} className="mt-3">
            <label htmlFor="pilotDriver" className="font-semibold">Pilot driver</label>
            <select id="pilotDriver" name="driverId" defaultValue={pilotId ?? ""} className="mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4">
              <option value="">Nobody</option>
              {(pilotChoices ?? []).map((choice: { driver_id: string; full_name: string | null }) => (
                <option key={choice.driver_id} value={choice.driver_id}>{choice.full_name || "Driver"}</option>
              ))}
            </select>
            <button type="submit" className="mt-2 inline-flex min-h-12 items-center font-semibold text-brand">Save pilot driver</button>
          </form>
        ) : null}
      </section>
      <h2 className="mt-6 text-2xl font-semibold">Earnings waiting for a bank payout</h2>
      {(unpaid ?? []).filter((row: { is_test?: boolean; ledger_id: string; remaining_cents: number; payouts_enabled: boolean; disabled_reason: string | null }) => inTestLane(row.is_test === true, lane)).length === 0 ? <p className="mt-2">No transferred earnings are waiting.</p> : null}
      <ul className="mt-2 grid gap-2">
        {(unpaid ?? []).filter((row: { is_test?: boolean }) => inTestLane(row.is_test === true, lane)).map((row: { ledger_id: string; remaining_cents: number; payouts_enabled: boolean; disabled_reason: string | null }) => (
          <li key={row.ledger_id}>{formatCents(row.remaining_cents)} · payouts {row.payouts_enabled ? "enabled" : "not enabled"}{row.disabled_reason ? ` · ${row.disabled_reason}` : ""}</li>
        ))}
      </ul>
      <h2 className="mt-6 text-2xl font-semibold">Bank payouts</h2>
      <p className="mt-2">Successful bank payouts shown here: {exactCents((bankPayouts ?? []).reduce((sum, payout) => sum + (payout.status === "paid" ? payout.amount_cents ?? 0 : 0), 0))}. A failed or returned payout is not included in that figure.</p>
      {(bankPayouts ?? []).length === 0 ? <p className="mt-2">No bank payout has been recorded.</p> : null}
      <ul className="mt-2 grid gap-2">
        {(bankPayouts ?? []).map((payout) => {
          const bookings = bookingsByPayout.get(payout.stripe_payout_id) ?? [];
          const allocated = bookings.reduce((sum, booking) => sum + booking.amountCents, 0);
          const payoutCents = payout.amount_cents ?? 0;
          const started = payout.initiated_at ?? payout.created_at;
          const returnOpen = (exceptions ?? []).some((item) => item.stripe_payout_id === payout.stripe_payout_id && item.resolved_at == null && item.reason.includes("return"));
          const reconciliation = returnReconciliationLabel({
            status: payout.status,
            previousStatus: payout.previous_status,
            failureBalanceTransaction: payout.failure_balance_transaction,
            returnFundsAvailable: payout.return_funds_available,
            exceptionOpen: returnOpen,
          });
          return (
            <li key={payout.stripe_payout_id} className="rounded-2xl bg-paper px-3 py-3 ring-1 ring-line">
              <p className="font-semibold">{exactCents(payoutCents)} · {payoutStatusLabel(payout.status, "admin")} · {payout.automatic ? "Stripe automatic" : payout.source}</p>
              {payout.previous_status ? <p>Previous status {payoutStatusLabel(payout.previous_status, "admin")}</p> : null}
              <p><PersonLink id={payout.driver_id} role="driver" name={names.get(payout.driver_id)} fallback="Driver" /></p>
              <p>Payout {payout.stripe_payout_id}</p>
              <p>{payout.destination_bank || "Bank"} {payout.destination_last4 ? `ending ${payout.destination_last4}` : "on file with Stripe"}</p>
              {started ? <p>Started {formatEastern(started)}</p> : null}
              {payout.failed_at ? <p>Failed {formatEastern(payout.failed_at)}</p> : null}
              <p>{arrivalDetail(dateOnly(payout.arrival_date))}</p>
              {payout.failure_message ? <p>{payout.failure_message}</p> : null}
              {payout.balance_transaction ? <p>Stripe balance transaction {payout.balance_transaction}</p> : null}
              {payout.failure_balance_transaction ? <p>Stripe failure transaction {payout.failure_balance_transaction}</p> : null}
              {reconciliation ? <p>{reconciliation}</p> : null}
              {payout.previous_status === "paid" && payout.status === "failed" ? <p>The bank payout was unsuccessful and is under review. No replacement payout has been started.</p> : null}
              {payout.previous_status === "paid" && payout.status === "failed" && payout.failure_balance_transaction ? (
                <form action={checkReturnedFunds} className="mt-2">
                  <input type="hidden" name="payoutId" value={payout.stripe_payout_id} />
                  <button type="submit" className="inline-flex min-h-12 items-center font-semibold text-brand">Check returned funds</button>
                  <p>This asks Stripe whether the returned money is available in the driver's Stripe account. It does not start a payout.</p>
                </form>
              ) : null}
              <details open className="mt-2">
                <summary className="min-h-12 cursor-pointer font-semibold">Bookings in this payout</summary>
                {bookings.length === 0 ? <p className="mt-2">No booking is attached to this payout.</p> : null}
                <ul className="mt-2 grid gap-2">
                  {bookings.map((booking) => (
                    <li key={booking.ledgerId}>
                      {booking.jobId ? (
                        <Link className="font-semibold text-brand" href={`/admin/requests/${booking.jobId}`}>
                          {booking.area || "Booking"} · {booking.jobId.slice(0, 8)}
                        </Link>
                      ) : (
                        <span>{booking.area || "Booking"}</span>
                      )}
                      <p>{exactCents(booking.amountCents)}</p>
                      <p>Transfer {booking.transferId ?? "not recorded"}</p>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 font-semibold">Total {exactCents(payoutCents)}</p>
                {allocated !== payoutCents ? <p>Part of this payout is not matched to a booking yet. The lines above are not added on top of the total.</p> : null}
              </details>
            </li>
          );
        })}
      </ul>
      <h2 className="mt-6 text-2xl font-semibold">Unresolved payout attempts</h2>
      {(claims ?? []).length === 0 ? <p className="mt-2">No unresolved payout attempts.</p> : null}
      <ul className="mt-2 grid gap-2">
        {(claims ?? []).map((claim) => (
          <li key={claim.id} className="rounded-2xl bg-paper px-3 py-3 ring-1 ring-line">
            <p>{formatCents(claim.amount_cents)} · {claim.state}{claim.failure_kind ? ` · ${claim.failure_kind}` : ""}</p>
            {claim.failure_message ? <p>{claim.failure_message}</p> : null}
            {claim.state === "failed" && claim.failure_kind === "permanent" ? (
              <form action={releasePayoutBlock}>
                <input type="hidden" name="claimId" value={claim.id} />
                <button type="submit" className="inline-flex min-h-12 items-center font-semibold text-brand">Allow another payout to this bank</button>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
      <h2 className="mt-6 text-2xl font-semibold">Historical match exceptions</h2>
      <p className="mt-2 text-base text-muted">A past payout is matched only when one combination of unpaid earnings equals it. Pariz's $187 and Darlington's $72.25 fit that rule. An unclear payout stays here and is not paid again.</p>
      {(exceptions ?? []).length === 0 ? <p className="mt-2">No open exceptions.</p> : null}
      <ul className="mt-2 grid gap-2">
        {(exceptions ?? []).map((item) => (
          <li key={item.id} className="rounded-2xl bg-paper px-3 py-3 ring-1 ring-line">
            <p className="font-semibold"><PersonLink id={item.driver_id} role="driver" name={names.get(item.driver_id)} fallback="Driver" /> · {item.amount_cents == null ? "Amount not recorded" : exactCents(item.amount_cents)}</p>
            <p>{item.stripe_payout_id ? `Payout ${item.stripe_payout_id}` : "No Stripe payout id is attached."}</p>
            <p>Detected {formatEastern(item.created_at)}</p>
            <p>{item.resolved_at ? `Reviewed ${formatEastern(item.resolved_at)}` : item.reason.includes("returned and needs reconciliation") ? "Open. The original booking lines stay visible, and this payout is not counted as paid." : "Open. This amount stays out of allocated earnings."}</p>
            <p>{item.reason}</p>
            {item.stripe_payout_id && (bookingsByPayout.get(item.stripe_payout_id) ?? []).length > 0 ? (
              <ul className="mt-2 grid gap-1">
                {(bookingsByPayout.get(item.stripe_payout_id) ?? []).map((booking) => (
                  <li key={booking.ledgerId}>
                    {booking.jobId ? <Link className="font-semibold text-brand" href={`/admin/requests/${booking.jobId}`}>{booking.area || "Booking"} · {booking.jobId.slice(0, 8)}</Link> : booking.area || "Booking"}
                    {" · "}{exactCents(booking.amountCents)}
                    {booking.transferId ? ` · Transfer ${booking.transferId}` : ""}
                  </li>
                ))}
              </ul>
            ) : (
              <p>No booking is attached. An unclear payout is not split across earnings by guess.</p>
            )}
            {item.reason.includes("returned and needs reconciliation") ? <p>These earnings stay on hold until this return is reconciled. No replacement payout is started automatically.</p> : null}
            <form action={resolvePayoutException}>
              <input type="hidden" name="exceptionId" value={item.id} />
              <button type="submit" className="inline-flex min-h-12 items-center font-semibold text-brand">Mark reviewed</button>
            </form>
          </li>
        ))}
      </ul>
      <form action={matchHistoricalPayout} className="mt-4 grid gap-2 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
        <h2 className="text-lg font-semibold">Match a recorded payout</h2>
        <p>This does not send money. It records a match only when the earnings add up exactly once.</p>
        <label className="font-semibold" htmlFor="history-driver">Driver id<input id="history-driver" name="driverId" required className="mt-1 min-h-12 w-full rounded-2xl border border-line px-3" /></label>
        <label className="font-semibold" htmlFor="history-payout">Payout id<input id="history-payout" name="payoutId" required className="mt-1 min-h-12 w-full rounded-2xl border border-line px-3" /></label>
        <label className="font-semibold" htmlFor="history-amount">Amount in cents<input id="history-amount" name="amountCents" required inputMode="numeric" className="mt-1 min-h-12 w-full rounded-2xl border border-line px-3" /></label>
        <label className="font-semibold" htmlFor="history-date">Arrival date<input id="history-date" name="arrivalDate" type="date" className="mt-1 min-h-12 w-full rounded-2xl border border-line px-3" /></label>
        <label className="font-semibold" htmlFor="history-bank">Bank name<input id="history-bank" name="bank" className="mt-1 min-h-12 w-full rounded-2xl border border-line px-3" /></label>
        <label className="font-semibold" htmlFor="history-last4">Last four<input id="history-last4" name="last4" maxLength={4} className="mt-1 min-h-12 w-full rounded-2xl border border-line px-3" /></label>
        <label className="flex min-h-12 items-center gap-2 font-semibold"><input type="checkbox" name="automatic" /> Stripe started this payout</label>
        <button type="submit" className="inline-flex min-h-12 items-center font-semibold text-brand">Match payout</button>
      </form>
      {typeof query.error === "string" ? <p className="mt-4 text-danger">{query.error}</p> : null}
      <h2 className="mt-6 text-2xl font-semibold">Drivers who still need payout setup</h2>
      {needsOnboarding.length === 0 ? <p className="mt-2">Every approved driver can receive transfers.</p> : null}
      <ul className="mt-2 grid gap-2">
        {needsOnboarding.map((driver) => (
          <li key={driver.profile_id}>
            <PersonLink id={driver.profile_id} role="driver" name={names.get(driver.profile_id)} fallback="Driver" />
          </li>
        ))}
      </ul>
      <h2 className="mt-6 text-2xl font-semibold">Failed transfers</h2>
      {failedTransfers.length === 0 ? <p className="mt-2">No failed transfers.</p> : null}
      <ul className="mt-2 grid gap-2">
        {failedTransfers.map((entry) => (
          <li key={entry.id}>
            {formatCents(entry.amount_cents)} · {entry.hold_reason ?? "The transfer failed and will be tried again."}
          </li>
        ))}
      </ul>
      {laneEntries.length === 0 ? <p className="mt-6">No earnings yet.</p> : null}
      <p className="mt-6 text-base text-muted">These lines are the same earnings shown inside the bank payouts. They are not a second total.</p>
      <ul className="mt-3 grid gap-4">
        {laneEntries.filter((entry) => entry.amount_cents > 0).map((entry) => (
          <li key={entry.id} className="rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
            <p className="font-semibold">{formatCents(entry.amount_cents)} · {entry.entry_kind === "tip" ? "Tip" : "Delivery"} · {entry.status === "externally_paid" ? "Paid outside Stripe" : entry.status.replaceAll("_", " ")}</p>
            <p>
              <Link className="font-semibold text-brand" href={`/admin/requests/${entry.job_id}`}>
                {areaByJob.get(entry.job_id) || "Booking"} · {entry.job_id.slice(0, 8)}
              </Link>
            </p>
            <p>Transfer {entry.transfer_status ?? "not sent"}{entry.stripe_transfer_id ? ` · ${entry.stripe_transfer_id}` : ""}</p>
            <p>{earningsTransferSentence}</p>
            <p>A transfer is not a bank deposit.</p>
            <p>{entry.available_on ? `Stripe funds available ${formatEastern(entry.available_on)}` : "Stripe funds are not available yet"}</p>
            {entry.external_method ? <p>Paid outside Stripe by {entry.external_method}</p> : null}
            {entry.hold_reason ? <p>{entry.hold_reason}</p> : null}
            {entry.status !== "transferred" && entry.status !== "externally_paid" && entry.status !== "recovered" ? (
              <form action={recordOutsidePayment} className="mt-3 grid gap-2">
                <input type="hidden" name="entryId" value={entry.id} />
                <label className="font-semibold" htmlFor={`method-${entry.id}`}>
                  Method
                  <input id={`method-${entry.id}`} name="method" required className="mt-1 min-h-12 w-full rounded-2xl border border-line px-3" />
                </label>
                <label className="font-semibold" htmlFor={`reference-${entry.id}`}>
                  Reference
                  <input id={`reference-${entry.id}`} name="reference" className="mt-1 min-h-12 w-full rounded-2xl border border-line px-3" />
                </label>
                <label className="font-semibold" htmlFor={`reason-${entry.id}`}>
                  Reason
                  <input id={`reason-${entry.id}`} name="reason" required minLength={3} className="mt-1 min-h-12 w-full rounded-2xl border border-line px-3" />
                </label>
                <button type="submit" className="inline-flex min-h-12 items-center font-semibold text-brand">
                  Record external payment
                </button>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
      <h2 className="mt-8 text-2xl font-semibold">Recovery</h2>
      <p className="mt-2 text-base text-muted">Nothing is deducted or reversed until you choose it here.</p>
      {(recoveries ?? []).length === 0 ? <p className="mt-3">No recoveries due.</p> : null}
      <ul className="mt-3 grid gap-4">
        {(recoveries ?? []).map((item) => (
          <li key={item.id} className="rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
            <p className="font-semibold">{formatCents(item.amount_cents)} due</p>
            <p>{item.reason}</p>
            <form action={recoverReversal} className="mt-3 grid gap-2">
              <input type="hidden" name="obligationId" value={item.id} />
              <label className="font-semibold" htmlFor={`reverse-${item.id}`}>
                Reason for reversing the transfer
                <input id={`reverse-${item.id}`} name="reason" required minLength={3} className="mt-1 min-h-12 w-full rounded-2xl border border-line px-3" />
              </label>
              <button type="submit" className="inline-flex min-h-12 items-center font-semibold text-brand">
                Reverse the transfer
              </button>
            </form>
            <form action={recoverDeduction} className="mt-3 grid gap-2">
              <input type="hidden" name="obligationId" value={item.id} />
              <label className="font-semibold" htmlFor={`entry-${item.id}`}>
                Future earning id
                <input id={`entry-${item.id}`} name="entryId" required className="mt-1 min-h-12 w-full rounded-2xl border border-line px-3" />
              </label>
              <label className="font-semibold" htmlFor={`deduct-${item.id}`}>
                Reason
                <input id={`deduct-${item.id}`} name="reason" required minLength={3} className="mt-1 min-h-12 w-full rounded-2xl border border-line px-3" />
              </label>
              <button type="submit" className="inline-flex min-h-12 items-center font-semibold text-brand">
                Deduct from that earning
              </button>
            </form>
          </li>
        ))}
      </ul>
    </main>
  );
}

function exactCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function dateOnly(value: string | null): string | null {
  if (!value) return null;
  const day = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}
