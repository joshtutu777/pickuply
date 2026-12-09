import { payoutAmount, payoutFailureKind } from "./payout-allocate";
import { runInBatches } from "./payout-rollout";
import { decidePayout, isPayoutId, type PayoutGate } from "./payout-settle";

/** Live payments scan live accounts only. The local sandbox scans test accounts only. */
export function payoutModes(livePayments: boolean): boolean[] {
  return livePayments ? [true] : [false];
}

export type PayoutCandidate = {
  driverId: string;
  accountId: string;
  remainingCents: number;
};

export type RecoveryClaim = {
  claimId: string;
  driverId: string;
  accountId: string;
  amountCents: number;
  idempotencyKey: string;
  attemptToken: string;
  createdAt: string;
  payoutId: string | null;
};

export type ExternalPayout = {
  id: string;
  amountCents: number;
  status: string;
  automatic: boolean;
  method: string | null;
  arrivalDate: string | null;
  attemptToken: string | null;
  destinationLast4: string | null;
  destinationBank: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  feeCents: number | null;
  initiatedAt: string | null;
  balanceTransaction?: string | null;
  failureBalanceTransaction?: string | null;
  returnFundsAvailable?: boolean | null;
};

export type AccountView = {
  availableCents: number;
  sourceCount: number;
  payoutsEnabled: boolean;
  disabledReason: string | null;
  reviewReason: string | null;
  destination: {
    id: string;
    bankName: string | null;
    last4: string;
    currency: string;
    standard: boolean;
  } | null;
  scheduleInterval: string | null;
  pending: ExternalPayout[];
  /** Failed or canceled payouts to record. They do not block a new payout. */
  settled?: ExternalPayout[];
  /** Set when a payout list could not be verified. No new payout may start. */
  payoutCheck?: "confirmed" | "unverified";
};

export type CreateResult =
  | { ok: true; payout: ExternalPayout }
  | { ok: false; kind: "permanent" | "temporary" | "uncertain"; message: string };

export type PayoutIo = {
  enabled(): Promise<boolean>;
  candidates(livemode: boolean): Promise<PayoutCandidate[]>;
  recoveries(livemode: boolean): Promise<RecoveryClaim[]>;
  account(livemode: boolean, accountId: string): Promise<AccountView | "unavailable">;
  begin(input: {
    driverId: string;
    livemode: boolean;
    amountCents: number;
    last4: string;
    destinationId: string;
    confirmAbsent: boolean;
  }): Promise<PayoutGate>;
  clear(claimId: string): Promise<boolean>;
  record(livemode: boolean, accountId: string, claimId: string | null, payout: ExternalPayout): Promise<boolean>;
  unknown(claimId: string): Promise<void>;
  failed(claimId: string, kind: "permanent" | "temporary" | "uncertain", message: string): Promise<void>;
  cancel(claimId: string, reason: string): Promise<void>;
  exception(driverId: string, payoutId: string | null, amountCents: number | null, reason: string): Promise<void>;
  find(livemode: boolean, accountId: string, token: string, since: string): Promise<
    { state: "found"; payout: ExternalPayout } | { state: "absent" } | { state: "incomplete" }
  >;
  create(livemode: boolean, input: {
    accountId: string;
    amountCents: number;
    destinationId: string;
    idempotencyKey: string;
    attemptToken: string;
    claimId: string;
    driverId: string;
  }): Promise<CreateResult>;
  modes(): boolean[];
};

export type PayoutPassResult = {
  enabled: boolean;
  created: number;
  recorded: number;
  held: number;
};

export type ListedPayout = {
  id: string;
  status: string;
  source: "pending" | "in_transit";
};

export type OpenPayoutReview = {
  open: Array<{ id: string; status: "pending" | "in_transit" }>;
  settled: Array<{ id: string; status: "failed" | "canceled" }>;
  paid: string[];
  blocked: boolean;
};

const knownPayoutStatuses = new Set(["pending", "in_transit", "paid", "failed", "canceled"]);

function groupListedPayouts(listed: ListedPayout[]): Map<string, ListedPayout[]> {
  const groups = new Map<string, ListedPayout[]>();
  for (const payout of listed) {
    const rows = groups.get(payout.id) ?? [];
    rows.push(payout);
    groups.set(payout.id, rows);
  }
  return groups;
}

/** A listed status that does not match its filter, or disagrees with another row, must be retrieved. */
export function payoutIdsNeedingRetrieval(listed: ListedPayout[]): string[] {
  const ids: string[] = [];
  for (const [id, rows] of groupListedPayouts(listed)) {
    if (!id) continue;
    const statuses = new Set(rows.map((row) => row.status));
    const contradicts = rows.some((row) => row.status !== row.source || !knownPayoutStatuses.has(row.status));
    if (statuses.size > 1 || contradicts) ids.push(id);
  }
  return ids;
}

/**
 * Only a retrieved or filter-matching pending or in-transit payout blocks the next payout.
 * A confirmed paid payout is ignored. Failed and canceled payouts are returned for the existing record path.
 * A missing id, an unknown status, or a failed retrieve blocks every new payout.
 */
export function reviewListedPayouts(
  listed: ListedPayout[],
  retrieved: Readonly<Record<string, string | null>>,
): OpenPayoutReview {
  const review: OpenPayoutReview = { open: [], settled: [], paid: [], blocked: false };
  for (const [id, rows] of groupListedPayouts(listed)) {
    if (!id) {
      review.blocked = true;
      continue;
    }
    const needsRetrieval = payoutIdsNeedingRetrieval(rows).length > 0;
    let status = rows[0]?.status ?? "";
    if (needsRetrieval) {
      if (!Object.prototype.hasOwnProperty.call(retrieved, id) || retrieved[id] == null) {
        review.blocked = true;
        continue;
      }
      status = retrieved[id] ?? "";
    }
    if (status === "pending" || status === "in_transit") {
      review.open.push({ id, status });
    } else if (status === "paid") {
      review.paid.push(id);
    } else if (status === "failed" || status === "canceled") {
      review.settled.push({ id, status });
    } else {
      review.blocked = true;
    }
  }
  return review;
}

/** Reads every page. An unfinished list blocks payout initiation instead of guessing. */
export async function collectPaged<T extends { id: string }>(
  load: (startingAfter: string | undefined) => Promise<{ data: T[]; hasMore: boolean }>,
  maxPages = 10,
): Promise<T[] | "incomplete"> {
  const rows: T[] = [];
  let startingAfter: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const batch = await load(startingAfter);
    rows.push(...batch.data);
    if (!batch.hasMore) return rows;
    const last = batch.data[batch.data.length - 1]?.id;
    if (!last || last === startingAfter) return "incomplete";
    startingAfter = last;
  }
  return "incomplete";
}

/**
 * Pickuply starts a bank payout only when Stripe says this account is on a manual schedule.
 * Daily, weekly, monthly, or an unreadable schedule is skipped. The schedule itself is not changed.
 */
export function payoutScheduleBlock(interval: string | null | undefined): string | null {
  if (interval === "manual") return null;
  if (interval === "daily" || interval === "weekly" || interval === "monthly") {
    return "Stripe pays this connected account on an automatic schedule. Pickuply will not start a bank payout.";
  }
  return "The Stripe payout schedule could not be verified. Pickuply will not start a bank payout.";
}

/** A stable reason so a repeated scheduler run does not open a second exception. */
export function accountBlockReason(account: Pick<AccountView, "payoutsEnabled" | "disabledReason" | "destination">): string | null {
  if (!account.payoutsEnabled) return "Payouts are not enabled on this connected account.";
  if (account.disabledReason) return "Stripe paused payouts on this connected account.";
  if (!account.destination?.standard || account.destination.currency !== "usd") return "No usable bank account is on file.";
  return null;
}

export async function runPayoutPass(io: PayoutIo): Promise<PayoutPassResult> {
  const enabled = await io.enabled();
  let created = 0;
  let recorded = 0;
  let held = 0;
  const busy = new Set<string>();

  for (const livemode of io.modes()) {
    const recoveries = await io.recoveries(livemode);
    for (const claim of recoveries) {
      busy.add(claim.driverId);
      const outcome = await recoverClaim(io, livemode, claim, enabled);
      if (outcome === "created") created += 1;
      if (outcome === "recorded") recorded += 1;
      if (outcome === "held") held += 1;
    }
    if (!enabled) continue;
    const candidates = (await io.candidates(livemode)).filter((candidate) => !busy.has(candidate.driverId));
    const groups = new Map<string, PayoutCandidate[]>();
    for (const candidate of candidates) {
      const group = groups.get(candidate.driverId) ?? [];
      group.push(candidate);
      groups.set(candidate.driverId, group);
    }
    const batches = await runInBatches([...groups.values()], 3, async (group) => {
      const outcomes: Array<"created" | "recorded" | "held" | "skipped"> = [];
      for (const candidate of group) {
        try {
          outcomes.push(await startPayout(io, livemode, candidate));
        } catch {
          outcomes.push("held");
        }
      }
      return outcomes;
    });
    for (const batch of batches) {
      const outcomes = batch === "failed" ? ["held" as const] : batch;
      for (const outcome of outcomes) {
        if (outcome === "created") created += 1;
        if (outcome === "recorded") recorded += 1;
        if (outcome === "held") held += 1;
      }
    }
  }
  return { enabled, created, recorded, held };
}

async function recoverClaim(
  io: PayoutIo,
  livemode: boolean,
  claim: RecoveryClaim,
  enabled: boolean,
): Promise<"created" | "recorded" | "held" | "skipped"> {
  const found = await io.find(livemode, claim.accountId, claim.attemptToken, claim.createdAt);
  const gate: PayoutGate = {
    action: "lookup",
    claimId: claim.claimId,
    idempotencyKey: claim.idempotencyKey,
    attemptToken: claim.attemptToken,
    payoutId: claim.payoutId,
    amountCents: claim.amountCents,
    destinationId: null,
    reason: null,
  };
  const decision = decidePayout({
    gate,
    lookup: found.state,
    foundPayoutId: found.state === "found" ? found.payout.id : null,
    allowCreate: false,
  });
  if (decision.action === "record") {
    const payout = found.state === "found" ? found.payout : null;
    if (!payout) return "held";
    const saved = await io.record(livemode, claim.accountId, claim.claimId, payout);
    return saved ? "recorded" : "held";
  }
  if (found.state !== "absent") {
    await io.unknown(claim.claimId);
    return "held";
  }
  if (!enabled) return "held";
  const opened = await io.begin({
    driverId: claim.driverId,
    livemode,
    amountCents: claim.amountCents,
    last4: "0000",
    destinationId: "",
    confirmAbsent: true,
  });
  return sendGate(io, livemode, claim.accountId, claim.driverId, opened);
}

async function startPayout(
  io: PayoutIo,
  livemode: boolean,
  candidate: PayoutCandidate,
): Promise<"created" | "recorded" | "held" | "skipped"> {
  const account = await io.account(livemode, candidate.accountId);
  if (account === "unavailable") return "held";
  if (account.reviewReason) {
    await io.exception(candidate.driverId, null, account.availableCents, account.reviewReason);
    return "skipped";
  }
  const block = accountBlockReason(account);
  if (block) {
    await io.exception(candidate.driverId, null, account.availableCents, block);
    return "skipped";
  }
  if (account.sourceCount > 1) {
    await io.exception(candidate.driverId, null, account.availableCents, "More than one Stripe balance source is available.");
    return "skipped";
  }
  for (const payout of account.settled ?? []) {
    await io.record(livemode, candidate.accountId, null, payout);
  }
  for (const pending of account.pending) {
    await io.record(livemode, candidate.accountId, null, pending);
  }
  if (account.payoutCheck === "unverified") return "held";
  if (account.pending.length > 0) return "skipped";
  const scheduleBlock = payoutScheduleBlock(account.scheduleInterval);
  if (scheduleBlock) {
    await io.exception(candidate.driverId, null, account.availableCents, scheduleBlock);
    return "skipped";
  }
  const destination = account.destination;
  if (!destination) return "skipped";
  const amount = payoutAmount(account.availableCents, candidate.remainingCents);
  if (amount == null) return "skipped";
  const opened = await io.begin({
    driverId: candidate.driverId,
    livemode,
    amountCents: amount,
    last4: destination.last4,
    destinationId: destination.id,
    confirmAbsent: false,
  });
  return sendGate(io, livemode, candidate.accountId, candidate.driverId, opened);
}

async function sendGate(
  io: PayoutIo,
  livemode: boolean,
  accountId: string,
  driverId: string,
  gate: PayoutGate,
): Promise<"created" | "recorded" | "held" | "skipped"> {
  const decision = decidePayout({ gate, lookup: "absent", foundPayoutId: null, allowCreate: gate.action === "send" });
  if (decision.action === "skip") return "skipped";
  if (decision.action === "record" && isPayoutId(decision.payoutId)) return "recorded";
  if (decision.action !== "create" || !gate.claimId || !gate.destinationId || !gate.amountCents) return "held";
  const clear = await io.clear(gate.claimId);
  if (!clear) {
    await io.cancel(gate.claimId, "The payout was no longer eligible immediately before it was sent.");
    return "skipped";
  }
  const created = await io.create(livemode, {
    accountId,
    amountCents: gate.amountCents,
    destinationId: gate.destinationId,
    idempotencyKey: decision.idempotencyKey,
    attemptToken: decision.attemptToken,
    claimId: gate.claimId,
    driverId,
  });
  if (!created.ok) {
    if (created.kind === "uncertain") {
      await io.unknown(gate.claimId);
      return "held";
    }
    await io.failed(gate.claimId, created.kind === "permanent" ? "permanent" : "temporary", created.message);
    return "skipped";
  }
  const saved = await io.record(livemode, accountId, gate.claimId, created.payout);
  if (!saved) {
    await io.unknown(gate.claimId);
    return "held";
  }
  return "created";
}

export function classifyCreateFailure(code: string | null, uncertain: boolean): "permanent" | "temporary" | "uncertain" {
  if (uncertain) return "uncertain";
  return payoutFailureKind(code) === "permanent" ? "permanent" : "temporary";
}
