/** Pure payout rules. Stripe calls and database writes stay outside this file. */

export type EarningSlice = {
  id: string;
  remainingCents: number;
  createdAt: string;
};

export type PayoutAllocation = {
  id: string;
  amountCents: number;
};

const payoutStatuses = ["pending", "in_transit", "paid", "failed", "canceled"] as const;
export type PayoutStatus = (typeof payoutStatuses)[number];

/** Stripe can reject a cancel even when this is true. A pending status must come from a fresh retrieve. */
export function payoutCancelAllowed(input: {
  status: string;
  method: string | null;
  automatic: boolean | null;
}): boolean {
  return input.status === "pending" && input.method === "standard" && input.automatic === false;
}

const permanentPayoutFailures = new Set([
  "account_closed",
  "account_frozen",
  "bank_account_restricted",
  "bank_ownership_changed",
  "could_not_process",
  "debit_not_authorized",
  "declined",
  "incorrect_account_holder_name",
  "invalid_account_number",
  "no_account",
  "unsupported_card",
]);

export function payoutFailureKind(code: string | null): "permanent" | "temporary" {
  if (code && permanentPayoutFailures.has(code)) return "permanent";
  return "temporary";
}

/** A paid payout becomes failed only when the bank return is verified. A later event does not reopen a failure. */
export function nextPayoutStatus(current: string | null, incoming: string, returnVerified = false): string | null {
  if (!payoutStatuses.includes(incoming as PayoutStatus)) return current;
  if (!current || current === incoming) return incoming;
  if (current === "failed" || current === "canceled") return current;
  if (current === "paid") return incoming === "failed" && returnVerified ? "failed" : "paid";
  if (current === "in_transit") return incoming === "paid" || incoming === "failed" ? incoming : "in_transit";
  if (current === "pending" && (incoming === "in_transit" || incoming === "paid" || incoming === "failed" || incoming === "canceled")) {
    return incoming;
  }
  return current;
}

export function payoutStatusLabel(status: string | null, audience: "driver" | "admin" = "driver"): string {
  if (status === "pending") return audience === "admin" ? "Bank payout pending" : "Standard payout initiated";
  if (status === "in_transit") return audience === "admin" ? "On the way to the bank" : "On the way to your bank";
  if (status === "paid") return "Bank payout paid";
  if (status === "failed") return "Bank payout failed";
  if (status === "canceled") return "Bank payout canceled";
  return "Awaiting bank payout";
}

export function returnReconciliationLabel(input: {
  status: string | null;
  previousStatus: string | null;
  failureBalanceTransaction: string | null;
  returnFundsAvailable: boolean | null;
  exceptionOpen: boolean;
}): string | null {
  const returned = input.previousStatus === "paid" && (input.status === "failed" || input.status === "paid");
  if (!returned) return null;
  if (!input.failureBalanceTransaction) return "Return reported, waiting for the Stripe failure transaction.";
  if (input.returnFundsAvailable !== true) return "Returned funds are in the driver's Stripe account and are not available yet.";
  if (input.exceptionOpen) return "Returned funds need reconciliation.";
  return "Reconciled.";
}

export type ReturnedFundsTransaction = {
  id: string;
  type: string;
  status: string;
  amountCents: number;
  sourceId: string | null;
};

/** A returned payout is available only when Stripe's failure transaction matches that payout. */
export function interpretReturnedFunds(input: {
  payoutId: string;
  payoutAmountCents: number;
  failureTransactionId: string;
  transaction: ReturnedFundsTransaction;
}): { available: boolean } | { error: string } {
  const transaction = input.transaction;
  if (transaction.id !== input.failureTransactionId) {
    return { error: "The Stripe transaction does not match this payout's failure transaction." };
  }
  if (transaction.type !== "payout_failure") {
    return { error: "The Stripe transaction is not a bank-return transaction." };
  }
  if (transaction.sourceId !== input.payoutId) {
    return { error: "The Stripe transaction is not for this bank payout." };
  }
  if (transaction.amountCents !== input.payoutAmountCents) {
    return { error: "The returned amount does not match the original bank payout." };
  }
  if (transaction.status === "available") return { available: true };
  if (transaction.status === "pending") return { available: false };
  return { error: "Stripe did not say whether the returned funds are available. Nothing was changed." };
}

export function allocateFifo(rows: EarningSlice[], amountCents: number): PayoutAllocation[] | null {
  if (!Number.isInteger(amountCents) || amountCents <= 0) return null;
  const ordered = [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const plan: PayoutAllocation[] = [];
  let left = amountCents;
  for (const row of ordered) {
    if (left === 0) break;
    if (!Number.isInteger(row.remainingCents) || row.remainingCents <= 0) continue;
    const take = Math.min(row.remainingCents, left);
    plan.push({ id: row.id, amountCents: take });
    left -= take;
  }
  if (left !== 0 || plan.length === 0) return null;
  return plan;
}

export type HistoricalMatch =
  | { outcome: "unique"; ids: string[] }
  | { outcome: "ambiguous" }
  | { outcome: "none" }
  | { outcome: "too_many" };

/** More than one combination that sums to the payout is left unmatched. Twelve earnings is the search cap. */
export function matchHistoricalPayout(
  rows: { id: string; amountCents: number }[],
  targetCents: number,
): HistoricalMatch {
  if (!Number.isInteger(targetCents) || targetCents <= 0) return { outcome: "none" };
  if (rows.length > 12) return { outcome: "too_many" };
  if (rows.some((row) => !Number.isInteger(row.amountCents) || row.amountCents <= 0)) return { outcome: "none" };
  const matches: string[][] = [];
  const count = rows.length;
  const limit = 1 << count;
  for (let mask = 1; mask < limit; mask += 1) {
    let sum = 0;
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      if ((mask & (1 << index)) === 0) continue;
      sum += rows[index].amountCents;
      ids.push(rows[index].id);
    }
    if (sum !== targetCents) continue;
    matches.push(ids);
    if (matches.length > 1) return { outcome: "ambiguous" };
  }
  if (matches.length === 1) return { outcome: "unique", ids: matches[0] };
  return { outcome: "none" };
}

export type BankAccountChoice = {
  id: string;
  bankName: string | null;
  last4: string;
  currency: "usd";
  standard: true;
  defaultForCurrency: boolean;
};

export type ExternalBankAccount = {
  id?: string;
  currency?: string | null;
  available_payout_methods?: string[] | null;
  last4?: string | null;
  status?: string | null;
  bank_name?: string | null;
  default_for_currency?: boolean | null;
};

/** One usable standard USD bank account can receive a payout. None or several do not. */
export function chooseBankDestination(items: ExternalBankAccount[]): {
  account: BankAccountChoice | null;
  reason: string | null;
} {
  const rows = items.flatMap((item) => {
    const methods = item.available_payout_methods ?? [];
    const last4 = item.last4 ?? "";
    if (item.currency !== "usd" || !item.id) return [];
    if (!methods.includes("standard") || !/^\d{4}$/.test(last4)) return [];
    if (item.status === "errored" || item.status === "verification_failed") return [];
    return [{
      id: item.id,
      bankName: item.bank_name?.trim() || null,
      last4,
      currency: "usd" as const,
      standard: true as const,
      defaultForCurrency: item.default_for_currency === true,
    }];
  });
  if (rows.length === 1) return { account: rows[0], reason: null };
  const defaults = rows.filter((row) => row.defaultForCurrency);
  if (defaults.length === 1) return { account: defaults[0], reason: null };
  if (rows.length > 1) return { account: null, reason: "More than one standard bank account is on file." };
  return { account: null, reason: null };
}

export function payoutAmount(availableCents: number, eligibleCents: number): number | null {
  if (!Number.isInteger(availableCents) || !Number.isInteger(eligibleCents)) return null;
  const amount = Math.min(availableCents, eligibleCents);
  if (amount <= 0) return null;
  return amount;
}
