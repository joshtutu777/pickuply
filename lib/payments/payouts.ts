import "server-only";

import type Stripe from "stripe";
import { stripeArrivalLabel } from "@/lib/payments/earnings-timeline";
import { chooseBankDestination } from "@/lib/payments/payout-allocate";
import { classifyCreateFailure, collectPaged, payoutIdsNeedingRetrieval, payoutModes, reviewListedPayouts, runPayoutPass, type AccountView, type ExternalPayout, type ListedPayout, type PayoutIo } from "@/lib/payments/payout-run";
import { enrollmentStep, isPayoutOperatingMode, payoutsMayStart, recoveryMayRestore, restoreDecision, runInBatches, scheduleMatches, scheduleUpdate, type ScheduleSnapshot } from "@/lib/payments/payout-rollout";
import type { PayoutGate } from "@/lib/payments/payout-settle";
import { currentStripeLivemode } from "@/lib/payments/payments-mode";
import { getStripeForRecordedMode } from "@/lib/stripe";
import { createServiceClient } from "@/lib/supabase/service";

type ServiceClient = ReturnType<typeof createServiceClient>;

export async function sendReadyPayouts(): Promise<{ enabled: boolean; created: number; recorded: number; held: number }> {
  const supabase = createServiceClient();
  await supabase.rpc("record_payout_scheduler_heartbeat");
  await enrollEligibleDrivers(supabase);
  return runPayoutPass(payoutIo(supabase));
}

function payoutIo(supabase: ServiceClient): PayoutIo {
  return {
    async enabled() {
      const result = await supabase.rpc("payout_automation_enabled");
      if (result.error) {
        if (missingPayoutFunction(result.error.message)) return false;
        throw new Error("The payout switch could not be read.");
      }
      return result.data === true;
    },
    async candidates(livemode) {
      const result = await supabase.rpc("payout_candidates", { target_livemode: livemode });
      if (result.error) throw new Error("Payout earnings could not be listed.");
      return (result.data ?? []).map((row: { driver_id: string; stripe_account_id: string; remaining_cents: number }) => ({
        driverId: row.driver_id,
        accountId: row.stripe_account_id,
        remainingCents: row.remaining_cents,
      }));
    },
    async recoveries(livemode) {
      const result = await supabase.rpc("payout_claims_to_recover", { target_livemode: livemode });
      if (result.error) throw new Error("Open payout attempts could not be listed.");
      return (result.data ?? []).map((row: {
        claim_id: string;
        driver_id: string;
        stripe_account_id: string;
        amount_cents: number;
        idempotency_key: string;
        attempt_token: string;
        created_at: string;
        stripe_payout_id: string | null;
      }) => ({
        claimId: row.claim_id,
        driverId: row.driver_id,
        accountId: row.stripe_account_id,
        amountCents: row.amount_cents,
        idempotencyKey: row.idempotency_key,
        attemptToken: row.attempt_token,
        createdAt: row.created_at,
        payoutId: row.stripe_payout_id,
      }));
    },
    async account(livemode, accountId) {
      try {
        return await readAccount(getStripeForRecordedMode(livemode), accountId);
      } catch {
        return "unavailable";
      }
    },
    async begin(input) {
      const result = await supabase.rpc("begin_payout_send", {
        target_driver: input.driverId,
        target_livemode: livemodeOf(input.livemode),
        amount_cents: input.amountCents,
        destination_last4: input.last4,
        destination_id: input.destinationId,
        confirm_absent: input.confirmAbsent,
      });
      if (result.error) return { action: "refused", claimId: null, idempotencyKey: null, attemptToken: null, payoutId: null, amountCents: null, destinationId: null, reason: "The payout attempt could not be saved." };
      return readGate(result.data);
    },
    async clear(claimId) {
      const result = await supabase.rpc("payout_claim_is_clear", { target_claim: claimId });
      return result.data === true;
    },
    async record(livemode, accountId, claimId, payout) {
      if (!claimId) {
        await applyExternal(supabase, accountId, payout);
        return true;
      }
      const result = await supabase.rpc("record_claimed_payout", {
        target_claim: claimId,
        payout_id: payout.id,
        payout_status: normalizeStatus(payout.status),
        amount_cents: payout.amountCents,
        arrival_date: payout.arrivalDate,
        payout_method: payout.method,
        automatic: payout.automatic,
        destination_bank: payout.destinationBank,
        destination_last4: payout.destinationLast4,
        failure_code: payout.failureCode,
        failure_message: payout.failureMessage,
        fee_cents: payout.feeCents,
        initiated_at: payout.initiatedAt,
        arrival_label: arrivalSentence(payout.arrivalDate),
      });
      return !result.error && result.data === true;
    },
    async unknown(claimId) {
      await supabase.rpc("note_payout_unknown", { target_claim: claimId });
    },
    async failed(claimId, kind, message) {
      await supabase.rpc("note_payout_failed", { target_claim: claimId, kind, reason: message.slice(0, 300) });
    },
    async cancel(claimId, reason) {
      await supabase.rpc("cancel_payout_claim", { target_claim: claimId, reason: reason.slice(0, 300) });
    },
    async exception(driverId, payoutId, amountCents, reason) {
      await supabase.rpc("note_payout_exception", {
        target_driver: driverId,
        payout_id: payoutId,
        amount_cents: amountCents,
        reason: reason.slice(0, 300),
      });
    },
    async find(livemode, accountId, token, since) {
      try {
        return await findAttempt(getStripeForRecordedMode(livemode), accountId, token, since);
      } catch {
        return { state: "incomplete" };
      }
    },
    async create(livemode, input) {
      try {
        const stripe = getStripeForRecordedMode(livemode);
        const payout = await stripe.payouts.create(
          {
            amount: input.amountCents,
            currency: "usd",
            method: "standard",
            destination: input.destinationId,
            metadata: {
              attempt_token: input.attemptToken,
              claim_id: input.claimId,
              driver_id: input.driverId,
            },
          },
          { stripeAccount: input.accountId, idempotencyKey: input.idempotencyKey },
        );
        return { ok: true, payout: await describePayout(stripe, input.accountId, payout) };
      } catch (error) {
        const coded = error as { code?: string; type?: string; message?: string };
        const uncertain = coded.type === "StripeConnectionError" || coded.type === "StripeAPIError" || coded.type === "StripeIdempotencyError";
        return {
          ok: false,
          kind: classifyCreateFailure(coded.code ?? null, uncertain || coded.type == null),
          message: coded.message ?? "The bank payout could not be sent.",
        };
      }
    },
    modes: () => payoutModes(currentStripeLivemode()),
  };
}

function livemodeOf(value: boolean): boolean {
  return value;
}

function missingPayoutFunction(message: string): boolean {
  return message.includes("payout_automation_enabled") && message.includes("does not exist");
}

function readGate(value: unknown): PayoutGate {
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const action = row.action;
  const allowed = action === "send" || action === "lookup" || action === "recorded" || action === "disabled" || action === "blocked" || action === "refused";
  return {
    action: allowed ? action : "refused",
    claimId: typeof row.claim_id === "string" ? row.claim_id : null,
    idempotencyKey: typeof row.idempotency_key === "string" ? row.idempotency_key : null,
    attemptToken: typeof row.attempt_token === "string" ? row.attempt_token : null,
    payoutId: typeof row.payout_id === "string" ? row.payout_id : null,
    amountCents: typeof row.amount_cents === "number" ? row.amount_cents : null,
    destinationId: typeof row.destination_id === "string" ? row.destination_id : null,
    reason: typeof row.reason === "string" ? row.reason : null,
  };
}

function normalizeStatus(status: string): string {
  if (status === "paid" || status === "failed" || status === "canceled" || status === "pending" || status === "in_transit") return status;
  return "pending";
}

function arrivalSentence(date: string | null): string {
  const label = stripeArrivalLabel(date);
  if (!label) return "Stripe has not given an arrival date.";
  return `Stripe's expected arrival date is ${label}.`;
}

async function listPayoutStatus(
  stripe: Stripe,
  accountId: string,
  status: "pending" | "in_transit",
  startingAfter: string | undefined,
): Promise<{ data: Stripe.Payout[]; hasMore: boolean }> {
  const list = await stripe.payouts.list(
    { limit: 100, status, ...(startingAfter ? { starting_after: startingAfter } : {}) },
    { stripeAccount: accountId },
  );
  return { data: list.data, hasMore: list.has_more };
}

async function readAccount(stripe: Stripe, accountId: string): Promise<AccountView> {
  const [account, balance, pendingList, transitList] = await Promise.all([
    stripe.accounts.retrieve(accountId, { expand: ["external_accounts"] }),
    stripe.balance.retrieve({}, { stripeAccount: accountId }),
    collectPaged((startingAfter) => listPayoutStatus(stripe, accountId, "pending", startingAfter)),
    collectPaged((startingAfter) => listPayoutStatus(stripe, accountId, "in_transit", startingAfter)),
  ]);
  if (pendingList === "incomplete" || transitList === "incomplete") {
    throw new Error("The payout list could not be verified.");
  }
  const listed: ListedPayout[] = [
    ...pendingList.map((payout) => ({ id: payout.id, status: payout.status, source: "pending" as const })),
    ...transitList.map((payout) => ({ id: payout.id, status: payout.status, source: "in_transit" as const })),
  ];
  const objects = new Map<string, Stripe.Payout>();
  for (const payout of [...pendingList, ...transitList]) objects.set(payout.id, payout);
  const retrieved: Record<string, string | null> = {};
  for (const id of payoutIdsNeedingRetrieval(listed)) {
    try {
      const payout = await stripe.payouts.retrieve(id, {}, { stripeAccount: accountId });
      retrieved[id] = payout.status;
      objects.set(id, payout);
    } catch {
      retrieved[id] = null;
    }
  }
  const review = reviewListedPayouts(listed, retrieved);
  const describeId = async (id: string) => {
    const payout = objects.get(id);
    if (!payout) throw new Error("The payout could not be verified.");
    return describePayout(stripe, accountId, payout);
  };
  const usd = balance.available.find((entry) => entry.currency === "usd");
  const sources = Object.entries(usd?.source_types ?? {}).filter(([, amount]) => amount > 0);
  const destination = chooseDestination(account);
  return {
    availableCents: usd?.amount ?? 0,
    sourceCount: sources.length,
    payoutsEnabled: Boolean(account.payouts_enabled),
    disabledReason: account.requirements?.disabled_reason ?? null,
    reviewReason: destination.reason,
    destination: destination.account,
    scheduleInterval: account.settings?.payouts?.schedule?.interval ?? null,
    pending: await Promise.all(review.open.map((payout) => describeId(payout.id))),
    settled: await Promise.all(review.settled.map((payout) => describeId(payout.id))),
    payoutCheck: review.blocked ? "unverified" : "confirmed",
  };
}

export async function readPilotBank(
  accountId: string,
  livemode: boolean,
): Promise<{ bankName: string | null; last4: string } | null> {
  try {
    const stripe = getStripeForRecordedMode(livemode);
    const account = await stripe.accounts.retrieve(accountId, { expand: ["external_accounts"] });
    const choice = chooseDestination(account);
    if (!choice.account) return null;
    return { bankName: choice.account.bankName, last4: choice.account.last4 };
  } catch {
    return null;
  }
}

function chooseDestination(account: Stripe.Account): {
  account: AccountView["destination"];
  reason: string | null;
} {
  return chooseBankDestination(
    (account.external_accounts?.data ?? []).map((item) => ({
      id: item.id,
      currency: "currency" in item ? item.currency : null,
      available_payout_methods: "available_payout_methods" in item ? item.available_payout_methods : null,
      last4: "last4" in item ? item.last4 : null,
      status: "status" in item ? item.status : null,
      bank_name: "bank_name" in item && typeof item.bank_name === "string" ? item.bank_name : null,
      default_for_currency: "default_for_currency" in item ? item.default_for_currency : false,
    })),
  );
}

async function findAttempt(
  stripe: Stripe,
  accountId: string,
  token: string,
  since: string,
): Promise<{ state: "found"; payout: ExternalPayout } | { state: "absent" } | { state: "incomplete" }> {
  const created = Math.floor(new Date(since).getTime() / 1000) - 120;
  let startingAfter: string | undefined;
  for (let page = 0; page < 3; page += 1) {
    const list = await stripe.payouts.list(
      {
        limit: 100,
        created: { gte: created },
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      },
      { stripeAccount: accountId },
    );
    for (const payout of list.data) {
      if (payout.metadata?.attempt_token === token) {
        return { state: "found", payout: await describePayout(stripe, accountId, payout) };
      }
    }
    if (!list.has_more || list.data.length === 0) return { state: "absent" };
    startingAfter = list.data[list.data.length - 1]?.id;
  }
  return { state: "incomplete" };
}

async function describePayout(stripe: Stripe, accountId: string, payout: Stripe.Payout): Promise<ExternalPayout> {
  let fee: number | null = null;
  if (typeof payout.balance_transaction === "string") {
    try {
      const transaction = await stripe.balanceTransactions.retrieve(payout.balance_transaction, {}, { stripeAccount: accountId });
      fee = transaction.fee;
    } catch {
      fee = null;
    }
  } else if (payout.balance_transaction && typeof payout.balance_transaction === "object") {
    fee = payout.balance_transaction.fee;
  }
  return {
    id: payout.id,
    amountCents: payout.amount,
    status: payout.status,
    automatic: payout.automatic,
    method: payout.method,
    arrivalDate: payout.arrival_date ? new Date(payout.arrival_date * 1000).toISOString().slice(0, 10) : null,
    attemptToken: payout.metadata?.attempt_token ?? null,
    destinationLast4: null,
    destinationBank: null,
    failureCode: payout.failure_code,
    failureMessage: payout.failure_message,
    feeCents: fee,
    initiatedAt: payout.created ? new Date(payout.created * 1000).toISOString() : null,
    balanceTransaction: transactionId(payout.balance_transaction),
    failureBalanceTransaction: transactionId(payout.failure_balance_transaction),
    returnFundsAvailable: returnedFundsAvailable(payout.failure_balance_transaction),
  };
}

function transactionId(value: string | { id?: string } | null | undefined): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value.id === "string") return value.id;
  return null;
}

function returnedFundsAvailable(value: string | { status?: string } | null | undefined): boolean | null {
  if (!value || typeof value === "string") return null;
  if (value.status === "available") return true;
  if (value.status === "pending") return false;
  return null;
}

async function applyExternal(supabase: ServiceClient, accountId: string, payout: ExternalPayout): Promise<void> {
  await supabase.rpc("apply_payout_webhook", {
    account_id: accountId,
    payout_id: payout.id,
    payout_status: normalizeStatus(payout.status),
    amount_cents: payout.amountCents,
    arrival_date: payout.arrivalDate,
    payout_method: payout.method,
    automatic: payout.automatic,
    failure_code: payout.failureCode,
    failure_message: payout.failureMessage,
    attempt_token: payout.attemptToken,
    fee_cents: payout.feeCents,
    initiated_at: payout.initiatedAt,
    arrival_label: arrivalSentence(payout.arrivalDate),
    failure_balance_transaction: payout.failureBalanceTransaction ?? null,
    balance_transaction: payout.balanceTransaction ?? null,
    return_funds_available: payout.returnFundsAvailable ?? null,
  });
}

export async function recordConnectedPayout(input: {
  accountId: string;
  payout: Stripe.Payout;
  livemode: boolean;
}): Promise<void> {
  const supabase = createServiceClient();
  let described: ExternalPayout;
  try {
    described = await describePayout(getStripeForRecordedMode(input.livemode), input.accountId, input.payout);
  } catch {
    described = {
      id: input.payout.id,
      amountCents: input.payout.amount,
      status: input.payout.status,
      automatic: input.payout.automatic,
      method: input.payout.method,
      arrivalDate: input.payout.arrival_date ? new Date(input.payout.arrival_date * 1000).toISOString().slice(0, 10) : null,
      attemptToken: input.payout.metadata?.attempt_token ?? null,
      destinationLast4: null,
      destinationBank: null,
      failureCode: input.payout.failure_code,
      failureMessage: input.payout.failure_message,
      feeCents: null,
      initiatedAt: input.payout.created ? new Date(input.payout.created * 1000).toISOString() : null,
      balanceTransaction: transactionId(input.payout.balance_transaction),
      failureBalanceTransaction: transactionId(input.payout.failure_balance_transaction),
      returnFundsAvailable: returnedFundsAvailable(input.payout.failure_balance_transaction),
    };
  }
  await applyExternal(supabase, input.accountId, described);
}

async function readRollout(supabase: ServiceClient): Promise<{ enabled: boolean; mode: "disabled" | "pilot" | "all" }> {
  const result = await supabase.from("platform_settings").select("automated_payouts_enabled, payout_operating_mode").eq("id", 1).maybeSingle();
  const mode = result.data?.payout_operating_mode;
  return {
    enabled: result.data?.automated_payouts_enabled === true,
    mode: typeof mode === "string" && isPayoutOperatingMode(mode) ? mode : "disabled",
  };
}

async function readSchedule(stripe: Stripe, accountId: string): Promise<ScheduleSnapshot> {
  const account = await stripe.accounts.retrieve(accountId);
  const schedule = account.settings?.payouts?.schedule;
  return {
    interval: schedule?.interval ?? "",
    delayDays: typeof schedule?.delay_days === "number" ? schedule.delay_days : null,
  };
}

async function writeSchedule(stripe: Stripe, accountId: string, target: ScheduleSnapshot): Promise<void> {
  const update = scheduleUpdate(target);
  if (update.interval !== "manual" && update.interval !== "daily" && update.interval !== "weekly" && update.interval !== "monthly") {
    throw new Error("The payout schedule could not be verified.");
  }
  const schedule: { interval: "manual" | "daily" | "weekly" | "monthly"; delay_days?: number } = {
    interval: update.interval,
  };
  if (update.delayDays != null) schedule.delay_days = update.delayDays;
  await stripe.accounts.update(accountId, { settings: { payouts: { schedule } } });
}

/** Full mode enrolls drivers whose history and payout state are clear. It does not repeat a schedule change. */
export async function enrollEligibleDrivers(supabase: ServiceClient): Promise<{ enrolled: number; reviewed: number; skipped: number }> {
  const rollout = await readRollout(supabase);
  if (!payoutsMayStart(rollout.enabled, rollout.mode) || rollout.mode !== "all") {
    return { enrolled: 0, reviewed: 0, skipped: 0 };
  }
  const livemode = currentStripeLivemode();
  const queue = await supabase.rpc("payout_enrollment_queue", { target_livemode: livemode });
  if (queue.error) return { enrolled: 0, reviewed: 0, skipped: 0 };
  const rows = (queue.data ?? []) as Array<{
    driver_id: string;
    stripe_account_id: string;
    state: string | null;
    history_clear: boolean;
    original_delay_days: number | null;
    original_interval: string | null;
  }>;
  const outcomes = await runInBatches(rows, 3, async (row) => {
    const stripe = getStripeForRecordedMode(livemode);
    let account: AccountView;
    try {
      account = await readAccount(stripe, row.stripe_account_id);
    } catch {
      return "skipped" as const;
    }
    const state = row.state === "pending_schedule" || row.state === "restored" || row.state === "enrolled" || row.state === "excluded" || row.state === "needs_review" || row.state === "restore_deferred" || row.state === "restore_pending"
      ? row.state
      : null;
    const step = enrollmentStep({
      state,
      stripeInterval: account.scheduleInterval,
      historyClear: row.history_clear === true,
      payoutOpen: account.pending.length > 0 || account.payoutCheck !== "confirmed",
      safeguardsPass: account.payoutsEnabled && !account.disabledReason && !account.reviewReason && account.destination != null && account.sourceCount <= 1,
    });
    if (step === "review") {
      await supabase.rpc("mark_payout_review", {
        target_driver: row.driver_id,
        reason: "A paid payout is not fully allocated. This driver stays on Stripe's own schedule.",
      });
      return "reviewed" as const;
    }
    if (step === "skip") return "skipped" as const;
    const before = await readSchedule(stripe, row.stripe_account_id);
    if (!before.interval) return "skipped" as const;
    if (before.interval === "manual" && row.original_delay_days != null && before.delayDays !== row.original_delay_days) {
      if (row.original_interval && row.original_interval !== "manual") {
        await writeSchedule(stripe, row.stripe_account_id, { interval: row.original_interval, delayDays: row.original_delay_days });
      }
      await supabase.rpc("mark_payout_review", {
        target_driver: row.driver_id,
        reason: "The Stripe delay changed while the schedule was being switched to manual. The original schedule was requested again.",
      });
      return "reviewed" as const;
    }
    if (step === "save" || step === "update_stripe") {
      const saved = await supabase.rpc("save_payout_enrollment", {
        target_driver: row.driver_id,
        target_livemode: livemode,
        original_interval: before.interval,
        original_delay: before.delayDays,
      });
      if (saved.error) return "skipped" as const;
    }
    if (before.interval !== "manual") {
      await writeSchedule(stripe, row.stripe_account_id, { interval: "manual", delayDays: before.delayDays });
      const after = await readSchedule(stripe, row.stripe_account_id);
      if (!scheduleMatches(after, { interval: "manual", delayDays: before.delayDays })) {
        await writeSchedule(stripe, row.stripe_account_id, before);
        await supabase.rpc("mark_payout_review", {
          target_driver: row.driver_id,
          reason: "The Stripe schedule did not stay on the recorded delay. The original schedule was put back.",
        });
        return "reviewed" as const;
      }
    }
    const completed = await supabase.rpc("complete_payout_enrollment", { target_driver: row.driver_id });
    return completed.error ? "skipped" as const : "enrolled" as const;
  });
  return {
    enrolled: outcomes.filter((item) => item === "enrolled").length,
    reviewed: outcomes.filter((item) => item === "reviewed").length,
    skipped: outcomes.filter((item) => item === "skipped" || item === "failed").length,
  };
}

/** Restores original Stripe schedules when automation is off. An open payout stays deferred. */
export async function restoreManagedSchedules(): Promise<{ restored: number; deferred: number }> {
  const supabase = createServiceClient();
  await supabase.rpc("record_payout_recovery_heartbeat");
  const rollout = await readRollout(supabase);
  const pending = await supabase
    .from("driver_payout_enrollments")
    .select("driver_id, livemode, state, original_interval, original_delay_days, restore_pending")
    .eq("restore_pending", true)
    .in("state", ["restore_pending", "restore_deferred", "excluded"]);
  const rows = pending.data ?? [];
  let restored = 0;
  let deferred = 0;
  for (const row of rows) {
    const payouts = await supabase
      .from("driver_bank_payouts")
      .select("stripe_payout_id")
      .eq("driver_id", row.driver_id)
      .in("status", ["pending", "in_transit"])
      .limit(1);
    const claims = await supabase
      .from("stripe_payout_claims")
      .select("id")
      .eq("driver_id", row.driver_id)
      .in("state", ["open", "sending", "ambiguous"])
      .limit(1);
    const payoutOpen = (payouts.data ?? []).length > 0;
    const claimOpen = (claims.data ?? []).length > 0;
    if (!recoveryMayRestore(rollout.enabled, rollout.mode)) {
      if (payoutOpen || claimOpen) deferred += 1;
      continue;
    }
    const decision = restoreDecision({
      restorePending: row.restore_pending === true,
      payoutOpen,
      claimOpen,
      stripeSecretConfigured: true,
    });
    if (decision === "defer") {
      deferred += 1;
      continue;
    }
    if (decision !== "restore") continue;
    const account = await supabase
      .from("driver_connect_accounts")
      .select("stripe_account_id")
      .eq("driver_id", row.driver_id)
      .eq("livemode", row.livemode === true)
      .maybeSingle();
    if (!account.data?.stripe_account_id || !row.original_interval) {
      await noteRestoreFailure(supabase, row.driver_id, "The original Stripe schedule could not be restored.");
      deferred += 1;
      continue;
    }
    try {
      const stripe = getStripeForRecordedMode(row.livemode === true);
      await writeSchedule(stripe, account.data.stripe_account_id, {
        interval: row.original_interval,
        delayDays: row.original_delay_days,
      });
      const after = await readSchedule(stripe, account.data.stripe_account_id);
      if (!scheduleMatches(after, { interval: row.original_interval, delayDays: row.original_delay_days })) {
        await noteRestoreFailure(supabase, row.driver_id, "Stripe did not keep the restored payout schedule.");
        deferred += 1;
        continue;
      }
      const saved = await supabase.rpc("mark_payout_restored", { target_driver: row.driver_id });
      if (saved.error) {
        await noteRestoreFailure(supabase, row.driver_id, "The restored schedule could not be saved.");
        deferred += 1;
        continue;
      }
      restored += 1;
    } catch {
      await noteRestoreFailure(supabase, row.driver_id, "Stripe schedule restoration failed.");
      deferred += 1;
    }
  }
  return { restored, deferred };
}

async function noteRestoreFailure(supabase: ServiceClient, driverId: string, reason: string): Promise<void> {
  await supabase.rpc("note_payout_restore_failure", {
    target_driver: driverId,
    reason,
  });
}
