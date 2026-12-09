import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decidePayout, type PayoutGate } from "./payout-settle";
import { accountBlockReason, collectPaged, payoutIdsNeedingRetrieval, payoutModes, payoutScheduleBlock, reviewListedPayouts, runPayoutPass, type AccountView, type ExternalPayout, type PayoutIo } from "./payout-run";

const gate = (overrides: Partial<PayoutGate> = {}): PayoutGate => ({
  action: "send",
  claimId: "claim-1",
  idempotencyKey: "payout:claim-1",
  attemptToken: "payatt_claim1",
  payoutId: null,
  amountCents: 7225,
  destinationId: "ba_test",
  reason: null,
  ...overrides,
});

test("production payout mode does not scan test accounts", () => {
  assert.deepEqual(payoutModes(true), [true]);
  assert.deepEqual(payoutModes(false), [false]);
});

test("historical allocation does not create a bank payout", () => {
  const sql = readFileSync(new URL("../../scripts/sql/allocate-verified-payout.sql", import.meta.url), "utf8");
  assert.equal(sql.includes("insert into public.driver_bank_payouts"), false);
  assert.equal(sql.includes("stripe.payouts"), false);
  assert.equal(sql.includes("execute boolean"), true);
});

function samplePayout(id: string, status: ExternalPayout["status"]): ExternalPayout {
  return {
    id,
    amountCents: status === "paid" ? 18700 : 5950,
    status,
    automatic: false,
    method: "standard",
    arrivalDate: "2026-12-04",
    attemptToken: null,
    destinationLast4: "8527",
    destinationBank: null,
    failureCode: null,
    failureMessage: null,
    feeCents: 0,
    initiatedAt: "2026-12-04T02:30:36Z",
  };
}

test("a paid payout in the in-transit list does not block the next eligible payout", () => {
  const listed = [{ id: "po_1UimGeDGm0M28Q4cgNOY9ett", status: "paid", source: "in_transit" as const }];
  assert.deepEqual(payoutIdsNeedingRetrieval(listed), ["po_1UimGeDGm0M28Q4cgNOY9ett"]);
  const confirmed = reviewListedPayouts(listed, { po_1UimGeDGm0M28Q4cgNOY9ett: "paid" });
  assert.equal(confirmed.blocked, false);
  assert.deepEqual(confirmed.open, []);
  assert.deepEqual(confirmed.paid, ["po_1UimGeDGm0M28Q4cgNOY9ett"]);
  const missing = reviewListedPayouts(listed, {});
  assert.equal(missing.blocked, true);
  assert.deepEqual(missing.open, []);
  const failedRetrieve = reviewListedPayouts(listed, { po_1UimGeDGm0M28Q4cgNOY9ett: null });
  assert.equal(failedRetrieve.blocked, true);
});

test("only a confirmed pending or in-transit payout blocks the next payout", () => {
  const pending = reviewListedPayouts(
    [{ id: "po_pending", status: "pending", source: "pending" }],
    {},
  );
  assert.deepEqual(pending.open, [{ id: "po_pending", status: "pending" }]);
  const moving = reviewListedPayouts(
    [{ id: "po_moving", status: "in_transit", source: "in_transit" }],
    {},
  );
  assert.deepEqual(moving.open, [{ id: "po_moving", status: "in_transit" }]);
});

test("duplicate payout ids are confirmed once", () => {
  const sameList = reviewListedPayouts(
    [
      { id: "po_pending", status: "pending", source: "pending" },
      { id: "po_pending", status: "pending", source: "pending" },
    ],
    {},
  );
  assert.deepEqual(sameList.open, [{ id: "po_pending", status: "pending" }]);
  const acrossLists = [
    { id: "po_same", status: "pending", source: "pending" as const },
    { id: "po_same", status: "in_transit", source: "in_transit" as const },
  ];
  assert.deepEqual(payoutIdsNeedingRetrieval(acrossLists), ["po_same"]);
  assert.equal(reviewListedPayouts(acrossLists, {}).blocked, true);
  const confirmed = reviewListedPayouts(acrossLists, { po_same: "in_transit" });
  assert.equal(confirmed.blocked, false);
  assert.deepEqual(confirmed.open, [{ id: "po_same", status: "in_transit" }]);
});

test("failed and canceled payouts are recorded without blocking, and an unknown status blocks", () => {
  const failed = reviewListedPayouts(
    [{ id: "po_failed", status: "failed", source: "in_transit" }],
    { po_failed: "failed" },
  );
  assert.equal(failed.blocked, false);
  assert.deepEqual(failed.open, []);
  assert.deepEqual(failed.settled, [{ id: "po_failed", status: "failed" }]);
  const canceled = reviewListedPayouts(
    [{ id: "po_canceled", status: "canceled", source: "pending" }],
    { po_canceled: "canceled" },
  );
  assert.deepEqual(canceled.settled, [{ id: "po_canceled", status: "canceled" }]);
  const unknown = reviewListedPayouts(
    [{ id: "po_unknown", status: "processing", source: "pending" }],
    { po_unknown: "processing" },
  );
  assert.equal(unknown.blocked, true);
  assert.deepEqual(unknown.open, []);
});

test("an unfinished payout list blocks instead of guessing", async () => {
  const pages = await collectPaged(async (startingAfter) => {
    if (!startingAfter) return { data: [{ id: "po_page" }], hasMore: true };
    return { data: [], hasMore: true };
  });
  assert.equal(pages, "incomplete");
  const done = await collectPaged(async (startingAfter) => {
    if (!startingAfter) return { data: [{ id: "po_one" }, { id: "po_two" }], hasMore: true };
    return { data: [{ id: "po_three" }], hasMore: false };
  });
  assert.deepEqual(done, [{ id: "po_one" }, { id: "po_two" }, { id: "po_three" }]);
});

test("a lost response is recorded from metadata and does not create another payout", () => {
  assert.deepEqual(
    decidePayout({ gate: gate({ action: "lookup" }), lookup: "found", foundPayoutId: "po_found", allowCreate: false }),
    { action: "record", payoutId: "po_found" },
  );
  assert.equal(
    decidePayout({ gate: gate({ action: "lookup" }), lookup: "incomplete", foundPayoutId: null, allowCreate: false }).action,
    "hold",
  );
});

test("create reuses the saved idempotency key", () => {
  const decision = decidePayout({ gate: gate(), lookup: "absent", foundPayoutId: null, allowCreate: true });
  assert.deepEqual(decision, { action: "create", idempotencyKey: "payout:claim-1", attemptToken: "payatt_claim1" });
});

test("the kill switch does not create a payout", () => {
  assert.equal(
    decidePayout({ gate: gate({ action: "disabled" }), lookup: "absent", foundPayoutId: null, allowCreate: true }).action,
    "skip",
  );
});

function account(overrides: Partial<AccountView> = {}): AccountView {
  return {
    availableCents: 7225,
    sourceCount: 1,
    payoutsEnabled: true,
    disabledReason: null,
    reviewReason: null,
    destination: { id: "ba_test", bankName: "Capital One", last4: "9297", currency: "usd", standard: true },
    scheduleInterval: "manual",
    pending: [],
    ...overrides,
  };
}

function io(overrides: Partial<PayoutIo> = {}): PayoutIo & { created: number; records: string[] } {
  const state = { created: 0, records: [] as string[] };
  const base: PayoutIo = {
    async enabled() {
      return true;
    },
    async candidates() {
      return [{ driverId: "driver-1", accountId: "acct_test", remainingCents: 7225 }];
    },
    async recoveries() {
      return [];
    },
    async account() {
      return account();
    },
    async begin() {
      return gate();
    },
    async clear() {
      return true;
    },
    async record(_livemode, _accountId, _claimId, payout) {
      state.records.push(payout.id);
      return true;
    },
    async unknown() {},
    async failed() {},
    async cancel() {},
    async exception() {},
    async find() {
      return { state: "absent" };
    },
    async create() {
      state.created += 1;
      return {
        ok: true,
        payout: {
          id: "po_created",
          amountCents: 7225,
          status: "pending",
          automatic: false,
          method: "standard",
          arrivalDate: "2026-12-08",
          attemptToken: "payatt_claim1",
          destinationLast4: "9297",
          destinationBank: "Capital One",
          failureCode: null,
          failureMessage: null,
          feeCents: 0,
          initiatedAt: "2026-12-08T00:22:18Z",
        },
      };
    },
    modes: () => [true],
    ...overrides,
  };
  return Object.assign(base, state);
}

test("the remaining eligible payout still starts after a paid payout is recognized", async () => {
  let amount = 0;
  const ports = io({
    async candidates() {
      return [{ driverId: "pariz", accountId: "acct_1Ub29QDGm0M28Q4c", remainingCents: 5950 }];
    },
    async account() {
      return account({ availableCents: 5950, pending: [], settled: [], payoutCheck: "confirmed" });
    },
    async begin(input) {
      amount = input.amountCents;
      return gate({ amountCents: 5950 });
    },
  });
  const result = await runPayoutPass(ports);
  assert.equal(result.created, 1);
  assert.equal(amount, 5950);
  assert.equal(ports.records.includes("po_1UimGeDGm0M28Q4cgNOY9ett"), false);
});

test("a failed payout is recorded and does not block the next payout", async () => {
  const ports = io({
    async account() {
      return account({ pending: [], settled: [samplePayout("po_failed", "failed")] });
    },
  });
  const result = await runPayoutPass(ports);
  assert.equal(result.created, 1);
  assert.equal(ports.records[0], "po_failed");
});

test("an unverified payout list does not start a payout", async () => {
  const ports = io({
    async account() {
      return account({ payoutCheck: "unverified", pending: [samplePayout("po_open", "pending")] });
    },
  });
  const result = await runPayoutPass(ports);
  assert.equal(result.created, 0);
  assert.equal(result.held, 1);
  assert.deepEqual(ports.records, ["po_open"]);
});

test("automation off does not start a payout", async () => {
  const ports = io({
    async enabled() {
      return false;
    },
  });
  const result = await runPayoutPass(ports);
  assert.equal(result.created, 0);
  assert.deepEqual(ports.records, []);
});

test("the payout reader retrieves a contradictory payout from the connected account", () => {
  const source = readFileSync(new URL("./payouts.ts", import.meta.url), "utf8");
  assert.equal(source.includes("payouts.retrieve"), true);
  assert.equal(source.includes("stripeAccount: accountId"), true);
  assert.equal(source.includes("reviewListedPayouts"), true);
  assert.equal(source.includes("collectPaged"), true);
});

test("one available job creates one standard payout", async () => {
  const ports = io();
  const result = await runPayoutPass(ports);
  assert.equal(result.created, 1);
  assert.deepEqual(ports.records, ["po_created"]);
});

test("a zero balance and a pending payout do not create another payout", async () => {
  const zero = io({
    async account() {
      return account({ availableCents: 0 });
    },
  });
  assert.equal((await runPayoutPass(zero)).created, 0);
  const pending = io({
    async account() {
      return account({
        pending: [{
          id: "po_pending",
          amountCents: 7225,
          status: "pending",
          automatic: false,
          method: "standard",
          arrivalDate: "2026-12-08",
          attemptToken: null,
          destinationLast4: "9297",
          destinationBank: "Capital One",
          failureCode: null,
          failureMessage: null,
          feeCents: 0,
          initiatedAt: null,
        }],
      });
    },
  });
  const result = await runPayoutPass(pending);
  assert.equal(result.created, 0);
  assert.deepEqual(pending.records, ["po_pending"]);
});

test("disabled automation records a found payout and does not create one", async () => {
  const ports = io({
    async enabled() {
      return false;
    },
    async recoveries() {
      return [{
        claimId: "claim-1",
        driverId: "driver-1",
        accountId: "acct_test",
        amountCents: 7225,
        idempotencyKey: "payout:claim-1",
        attemptToken: "payatt_claim1",
        createdAt: "2026-12-08T00:00:00Z",
        payoutId: null,
      }];
    },
    async find() {
      return {
        state: "found",
        payout: {
          id: "po_found",
          amountCents: 7225,
          status: "pending",
          automatic: false,
          method: "standard",
          arrivalDate: "2026-12-08",
          attemptToken: "payatt_claim1",
          destinationLast4: "9297",
          destinationBank: null,
          failureCode: null,
          failureMessage: null,
          feeCents: 0,
          initiatedAt: null,
        },
      };
    },
  });
  const result = await runPayoutPass(ports);
  assert.equal(result.enabled, false);
  assert.equal(result.created, 0);
  assert.deepEqual(ports.records, ["po_found"]);
});

test("an open dispute cancels the attempt before Stripe is called", async () => {
  let canceled = false;
  let created = 0;
  const ports = io({
    async clear() {
      return false;
    },
    async cancel() {
      canceled = true;
    },
    async create() {
      created += 1;
      throw new Error("Stripe should not be called");
    },
  });
  const result = await runPayoutPass(ports);
  assert.equal(result.created, 0);
  assert.equal(created, 0);
  assert.equal(canceled, true);
});

test("two jobs are one payout for the combined amount", async () => {
  let amount = 0;
  const ports = io({
    async candidates() {
      return [{ driverId: "driver-1", accountId: "acct_test", remainingCents: 18700 }];
    },
    async account() {
      return account({ availableCents: 18700 });
    },
    async begin() {
      return gate({ amountCents: 18700 });
    },
    async create(_livemode, input) {
      amount = input.amountCents;
      return {
        ok: true,
        payout: {
          id: "po_combined",
          amountCents: input.amountCents,
          status: "pending",
          automatic: false,
          method: "standard",
          arrivalDate: "2026-12-04",
          attemptToken: "payatt_claim1",
          destinationLast4: "8527",
          destinationBank: null,
          failureCode: null,
          failureMessage: null,
          feeCents: 0,
          initiatedAt: null,
        },
      };
    },
  });
  await runPayoutPass(ports);
  assert.equal(amount, 18700);
});

test("a connected account with payouts disabled cannot start a bank payout", async () => {
  const reasons: string[] = [];
  const ports = io({
    async account() {
      return account({ payoutsEnabled: false });
    },
    async exception(_driverId, _payoutId, _amount, reason) {
      reasons.push(reason);
    },
    async create() {
      throw new Error("Stripe should not be called");
    },
  });
  assert.equal((await runPayoutPass(ports)).created, 0);
  assert.deepEqual(reasons, ["Payouts are not enabled on this connected account."]);
  assert.equal(accountBlockReason(account({ payoutsEnabled: false })), reasons[0]);
});

test("a missing bank account is reported once per reason and does not create a payout", async () => {
  const reasons: string[] = [];
  const ports = io({
    async account() {
      return account({ destination: null });
    },
    async exception(_driverId, _payoutId, _amount, reason) {
      reasons.push(reason);
    },
    async create() {
      throw new Error("Stripe should not be called");
    },
  });
  await runPayoutPass(ports);
  await runPayoutPass(ports);
  assert.deepEqual(reasons, ["No usable bank account is on file.", "No usable bank account is on file."]);
});

test("several bank accounts are skipped before Stripe is called", async () => {
  let created = 0;
  const reasons: string[] = [];
  const ports = io({
    async account() {
      return account({ reviewReason: "More than one standard bank account is on file.", destination: null });
    },
    async exception(_driverId, _payoutId, _amount, reason) {
      reasons.push(reason);
    },
    async create() {
      created += 1;
      throw new Error("Stripe should not be called");
    },
  });
  assert.equal((await runPayoutPass(ports)).created, 0);
  assert.equal(created, 0);
  assert.match(reasons[0] ?? "", /More than one/);
});

test("a short Stripe balance does not pay more than the available amount", async () => {
  let amount = 0;
  const ports = io({
    async account() {
      return account({ availableCents: 1000 });
    },
    async begin() {
      return gate({ amountCents: 1000 });
    },
    async create(_livemode, input) {
      amount = input.amountCents;
      return {
        ok: true,
        payout: {
          id: "po_short",
          amountCents: input.amountCents,
          status: "pending",
          automatic: false,
          method: "standard",
          arrivalDate: "2026-12-08",
          attemptToken: "payatt_claim1",
          destinationLast4: "9297",
          destinationBank: "Capital One",
          failureCode: null,
          failureMessage: null,
          feeCents: 0,
          initiatedAt: null,
        },
      };
    },
  });
  await runPayoutPass(ports);
  assert.equal(amount, 1000);
});

test("a second candidate for the same driver does not create a second payout", async () => {
  let creates = 0;
  let begins = 0;
  const ports = io({
    async candidates() {
      return [
        { driverId: "driver-1", accountId: "acct_test", remainingCents: 7225 },
        { driverId: "driver-1", accountId: "acct_test", remainingCents: 7225 },
      ];
    },
    async begin() {
      begins += 1;
      return begins === 1 ? gate() : gate({ action: "refused", reason: "A payout attempt is already open." });
    },
    async create() {
      creates += 1;
      return {
        ok: true,
        payout: {
          id: "po_once",
          amountCents: 7225,
          status: "pending",
          automatic: false,
          method: "standard",
          arrivalDate: "2026-12-08",
          attemptToken: "payatt_claim1",
          destinationLast4: "9297",
          destinationBank: "Capital One",
          failureCode: null,
          failureMessage: null,
          feeCents: 0,
          initiatedAt: null,
        },
      };
    },
  });
  const result = await runPayoutPass(ports);
  assert.equal(result.created, 1);
  assert.equal(creates, 1);
});

test("a manual payout schedule can start one standard payout", () => {
  assert.equal(payoutScheduleBlock("manual"), null);
});

test("an automatic payout schedule does not start a Pickuply payout", async () => {
  for (const interval of ["daily", "weekly", "monthly"]) {
    const reasons: string[] = [];
    const ports = io({
      async account() {
        return account({ scheduleInterval: interval });
      },
      async exception(_driverId, _payoutId, _amountCents, reason) {
        reasons.push(reason);
      },
    });
    const result = await runPayoutPass(ports);
    assert.equal(result.created, 0);
    assert.equal(reasons.length, 1);
    assert.match(reasons[0], /automatic schedule/);
    const again = await runPayoutPass(ports);
    assert.equal(again.created, 0);
    assert.equal(reasons[1], reasons[0]);
  }
});

test("a missing or unknown payout schedule does not start a payout", async () => {
  for (const interval of [null, "instant"]) {
    const reasons: string[] = [];
    const ports = io({
      async account() {
        return account({ scheduleInterval: interval });
      },
      async exception(_driverId, _payoutId, _amountCents, reason) {
        reasons.push(reason);
      },
    });
    assert.equal((await runPayoutPass(ports)).created, 0);
    assert.match(reasons[0] ?? "", /could not be verified/);
  }
});

test("a Stripe account that cannot be read does not start a payout", async () => {
  const ports = io({
    async account() {
      return "unavailable";
    },
  });
  const result = await runPayoutPass(ports);
  assert.equal(result.created, 0);
  assert.equal(result.held, 1);
});

test("an automatic schedule still records a payout Stripe already started", async () => {
  const ports = io({
    async account() {
      return account({
        scheduleInterval: "daily",
        pending: [{
          id: "po_moving",
          amountCents: 7225,
          status: "in_transit",
          automatic: true,
          method: "standard",
          arrivalDate: "2026-12-08",
          attemptToken: null,
          destinationLast4: "9297",
          destinationBank: "Capital One",
          failureCode: null,
          failureMessage: null,
          feeCents: 0,
          initiatedAt: null,
        }],
      });
    },
  });
  const result = await runPayoutPass(ports);
  assert.equal(result.created, 0);
  assert.deepEqual(ports.records, ["po_moving"]);
});

test("a lost create stays on the same attempt", async () => {
  const ports = io({
    async create() {
      return { ok: false, kind: "uncertain", message: "The response was lost." };
    },
  });
  let unknown = 0;
  ports.unknown = async () => {
    unknown += 1;
  };
  const result = await runPayoutPass(ports);
  assert.equal(result.created, 0);
  assert.equal(result.held, 1);
  assert.equal(unknown, 1);
});
