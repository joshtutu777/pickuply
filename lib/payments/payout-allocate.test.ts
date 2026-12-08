import assert from "node:assert/strict";
import test from "node:test";
import {
  allocateFifo,
  matchHistoricalPayout,
  nextPayoutStatus,
  payoutStatusLabel,
  returnReconciliationLabel,
  payoutAmount,
  chooseBankDestination,
  payoutCancelAllowed,
  payoutFailureKind,
  interpretReturnedFunds,
} from "./payout-allocate";

test("one job uses the available balance and does not pay more than the earnings", () => {
  assert.deepEqual(allocateFifo([{ id: "a", remainingCents: 7225, createdAt: "2026-12-07T00:00:00Z" }], 7225), [
    { id: "a", amountCents: 7225 },
  ]);
  assert.equal(payoutAmount(5000, 7225), 5000);
  assert.equal(payoutAmount(0, 7225), null);
});

test("two jobs share one payout in oldest-first order", () => {
  const plan = allocateFifo(
    [
      { id: "later", remainingCents: 8500, createdAt: "2026-12-02T00:00:00Z" },
      { id: "earlier", remainingCents: 10200, createdAt: "2026-12-01T00:00:00Z" },
    ],
    18700,
  );
  assert.deepEqual(plan, [
    { id: "earlier", amountCents: 10200 },
    { id: "later", amountCents: 8500 },
  ]);
});

test("a short balance pays the oldest earnings first and leaves the rest", () => {
  assert.deepEqual(
    allocateFifo(
      [
        { id: "a", remainingCents: 4000, createdAt: "2026-12-01T00:00:00Z" },
        { id: "b", remainingCents: 3000, createdAt: "2026-12-02T00:00:00Z" },
      ],
      5000,
    ),
    [
      { id: "a", amountCents: 4000 },
      { id: "b", amountCents: 1000 },
    ],
  );
});

test("Pariz's combined payout matches both jobs and an equal split does not", () => {
  assert.deepEqual(
    matchHistoricalPayout(
      [
        { id: "yvonne", amountCents: 10200 },
        { id: "adeyemi", amountCents: 8500 },
      ],
      18700,
    ),
    { outcome: "unique", ids: ["yvonne", "adeyemi"] },
  );
  assert.deepEqual(matchHistoricalPayout([{ id: "victoria", amountCents: 7225 }], 7225), {
    outcome: "unique",
    ids: ["victoria"],
  });
  assert.equal(
    matchHistoricalPayout(
      [
        { id: "whole", amountCents: 10000 },
        { id: "half-a", amountCents: 5000 },
        { id: "half-b", amountCents: 5000 },
      ],
      10000,
    ).outcome,
    "ambiguous",
  );
  assert.equal(matchHistoricalPayout([{ id: "a", amountCents: 100 }], 7225).outcome, "none");
});

test("a paid or failed payout does not move backward", () => {
  assert.equal(nextPayoutStatus("paid", "pending"), "paid");
  assert.equal(nextPayoutStatus("paid", "failed"), "paid");
  assert.equal(nextPayoutStatus("paid", "failed", true), "failed");
  assert.equal(nextPayoutStatus("failed", "paid"), "failed");
  assert.equal(nextPayoutStatus("failed", "pending"), "failed");
  assert.equal(nextPayoutStatus("pending", "in_transit"), "in_transit");
  assert.equal(nextPayoutStatus("in_transit", "paid"), "paid");
  assert.equal(nextPayoutStatus("in_transit", "failed"), "failed");
  assert.equal(nextPayoutStatus("in_transit", "pending"), "in_transit");
  assert.equal(nextPayoutStatus("pending", "paid"), "paid");
  assert.equal(nextPayoutStatus("pending", "canceled"), "canceled");
  assert.equal(nextPayoutStatus("paid", "canceled"), "paid");
  assert.equal(nextPayoutStatus(null, "pending"), "pending");
  assert.equal(nextPayoutStatus("pending", "returned"), "pending");
  assert.equal(payoutStatusLabel("in_transit"), "On the way to your bank");
  assert.equal(payoutStatusLabel("in_transit", "admin"), "On the way to the bank");
  assert.equal(payoutStatusLabel("failed"), "Bank payout failed");
  assert.equal(
    returnReconciliationLabel({
      status: "failed",
      previousStatus: "paid",
      failureBalanceTransaction: null,
      returnFundsAvailable: null,
      exceptionOpen: true,
    }),
    "Return reported, waiting for the Stripe failure transaction.",
  );
  assert.equal(
    returnReconciliationLabel({
      status: "failed",
      previousStatus: "paid",
      failureBalanceTransaction: "txn_return",
      returnFundsAvailable: false,
      exceptionOpen: true,
    }),
    "Returned funds are in the driver's Stripe account and are not available yet.",
  );
  assert.equal(
    returnReconciliationLabel({
      status: "failed",
      previousStatus: "paid",
      failureBalanceTransaction: "txn_return",
      returnFundsAvailable: true,
      exceptionOpen: false,
    }),
    "Reconciled.",
  );
});

test("only a pending manual standard payout is even eligible to cancel", () => {
  assert.equal(payoutCancelAllowed({ status: "pending", method: "standard", automatic: false }), true);
  assert.equal(payoutCancelAllowed({ status: "pending", method: "standard", automatic: true }), false);
  assert.equal(payoutCancelAllowed({ status: "paid", method: "standard", automatic: false }), false);
  assert.equal(payoutCancelAllowed({ status: "pending", method: "instant", automatic: false }), false);
});

const bank = (overrides: Record<string, unknown> = {}) => ({
  id: "ba_test",
  currency: "usd",
  available_payout_methods: ["standard"],
  last4: "9297",
  status: "new",
  bank_name: "Capital One",
  default_for_currency: true,
  ...overrides,
});

test("one usable bank account is selected", () => {
  const choice = chooseBankDestination([bank()]);
  assert.equal(choice.account?.last4, "9297");
  assert.equal(choice.reason, null);
});

test("a closed or invalid bank account is not usable", () => {
  assert.equal(chooseBankDestination([bank({ status: "errored" })]).account, null);
  assert.equal(chooseBankDestination([bank({ status: "verification_failed" })]).account, null);
  assert.equal(chooseBankDestination([bank({ last4: "92" })]).account, null);
  assert.equal(chooseBankDestination([]).account, null);
  assert.equal(chooseBankDestination([]).reason, null);
});

test("one default bank is used when other accounts are also listed", () => {
  const choice = chooseBankDestination([
    bank({ id: "ba_other", last4: "1111", default_for_currency: false }),
    bank({ id: "ba_default", last4: "9297", default_for_currency: true }),
  ]);
  assert.equal(choice.account?.id, "ba_default");
  assert.equal(choice.reason, null);
});

test("several standard bank accounts are not chosen", () => {
  const choice = chooseBankDestination([
    bank({ id: "ba_one", default_for_currency: false }),
    bank({ id: "ba_two", last4: "1111", default_for_currency: false }),
  ]);
  assert.equal(choice.account, null);
  assert.match(choice.reason ?? "", /More than one/);
});

const returned = {
  id: "txn_localreturn157",
  type: "payout_failure",
  status: "available",
  amountCents: 15725,
  sourceId: "po_localshotpaid",
};

test("available returned funds are accepted only for the matching payout", () => {
  assert.deepEqual(
    interpretReturnedFunds({
      payoutId: "po_localshotpaid",
      payoutAmountCents: 15725,
      failureTransactionId: "txn_localreturn157",
      transaction: returned,
    }),
    { available: true },
  );
  assert.deepEqual(
    interpretReturnedFunds({
      payoutId: "po_localshotpaid",
      payoutAmountCents: 15725,
      failureTransactionId: "txn_localreturn157",
      transaction: { ...returned, status: "pending" },
    }),
    { available: false },
  );
});

test("a bare or mismatched failure transaction does not mark funds available", () => {
  const input = {
    payoutId: "po_localshotpaid",
    payoutAmountCents: 15725,
    failureTransactionId: "txn_localreturn157",
    transaction: returned,
  };
  const message = (transaction: typeof returned) => {
    const result = interpretReturnedFunds({ ...input, transaction });
    return "error" in result ? result.error : "";
  };
  assert.match(message({ ...returned, id: "txn_other" }), /does not match/);
  assert.match(message({ ...returned, type: "payout" }), /not a bank-return/);
  assert.match(message({ ...returned, sourceId: "po_other" }), /not for this bank payout/);
  assert.match(message({ ...returned, amountCents: 100 }), /does not match the original/);
  assert.match(message({ ...returned, status: "unknown" }), /did not say/);
});

test("a closed bank account is a permanent payout failure", () => {
  assert.equal(payoutFailureKind("account_closed"), "permanent");
  assert.equal(payoutFailureKind("insufficient_funds"), "temporary");
  assert.equal(payoutFailureKind(null), "temporary");
});
