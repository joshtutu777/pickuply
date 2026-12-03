import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  addHours,
  bookingCompletedAt,
  clearInternalPayoutHold,
  earningsTransferSentence,
  formatEastern,
  transferEligible,
} from "@/lib/payments/payout-hold";

const confirmed = "2026-12-02T01:39:05.462Z";
const captured = "2026-12-02T01:39:08.000Z";
const funds = "2026-12-04T00:00:00.000Z";
const beforeFunds = "2026-12-03T02:00:00.000Z";

test("the hold uses the completion instant in UTC and displays Eastern time across daylight saving", () => {
  assert.equal(bookingCompletedAt(confirmed, captured), captured);
  assert.equal(bookingCompletedAt(confirmed, null), confirmed);
  assert.equal(formatEastern(addHours(confirmed, 24)), "Dec 2, 2026, 8:39:05 PM EST");
  const spring = "2026-03-07T07:00:00.000Z";
  assert.equal(addHours(spring, 24), "2026-03-08T07:00:00.000Z");
  assert.match(formatEastern(addHours(spring, 24)), /3:00:00 AM EDT/);
});

test("a new driver and an experienced driver are eligible as soon as Stripe funds are available", () => {
  const base = {
    status: "pending",
    availableOn: funds,
    now: beforeFunds,
    payoutsEnabled: true,
    disputed: false,
    stripeTransferId: null,
    externallyPaid: false,
  };
  assert.equal(transferEligible(base), false);
  assert.equal(transferEligible({ ...base, now: funds }), true);
  assert.equal(transferEligible({ ...base, now: funds, disputed: true }), false);
  assert.equal(transferEligible({ ...base, now: funds, payoutsEnabled: false }), false);
  assert.equal(transferEligible({ ...base, now: funds, stripeTransferId: "tr_123" }), false);
  assert.equal(transferEligible({ ...base, now: funds, status: "transferred" }), false);
  assert.equal(transferEligible({ ...base, now: funds, externallyPaid: true }), false);
  assert.equal(transferEligible({ ...base, now: funds, status: "recovered" }), false);
});

test("pending internal holds clear without changing the amount or the Stripe date", () => {
  const yvonne = clearInternalPayoutHold({
    status: "pending",
    holdReason: "Waiting for the card payment to become available",
    holdUntil: "2026-12-03T01:39:07.000Z",
    stripeTransferId: null,
    externalMethod: null,
    disputed: false,
    amountCents: 10200,
    availableOn: funds,
  });
  assert.equal(yvonne.clear, true);
  assert.equal(yvonne.amountCents, 10200);
  assert.equal(yvonne.availableOn, funds);
  const adeyemi = clearInternalPayoutHold({
    status: "pending",
    holdReason: "Earnings stay held for 24 hours after a new driver finishes a job",
    holdUntil: "2026-12-03T23:36:43.000Z",
    stripeTransferId: null,
    externalMethod: null,
    disputed: false,
    amountCents: 8500,
    availableOn: funds,
  });
  assert.equal(adeyemi.clear, true);
  assert.equal(adeyemi.amountCents, 8500);
  assert.equal(adeyemi.availableOn, funds);
  assert.equal(
    clearInternalPayoutHold({
      status: "transferred",
      holdReason: "Earnings stay held for 24 hours after a new driver finishes a job",
      holdUntil: funds,
      stripeTransferId: "tr_123",
      externalMethod: null,
      disputed: false,
      amountCents: 10200,
      availableOn: funds,
    }).clear,
    false,
  );
  assert.equal(
    clearInternalPayoutHold({
      status: "externally_paid",
      holdReason: "Earnings stay held for 24 hours after a new driver finishes a job",
      holdUntil: funds,
      stripeTransferId: null,
      externalMethod: "check",
      disputed: false,
      amountCents: 8500,
      availableOn: funds,
    }).clear,
    false,
  );
  assert.equal(
    clearInternalPayoutHold({
      status: "pending",
      holdReason: "Earnings stay held for 24 hours after a new driver finishes a job",
      holdUntil: funds,
      stripeTransferId: null,
      externalMethod: null,
      disputed: true,
      amountCents: 10200,
      availableOn: funds,
    }).clear,
    false,
  );
  assert.equal(
    clearInternalPayoutHold({
      status: "pending",
      holdReason: "Needs payout setup",
      holdUntil: null,
      stripeTransferId: null,
      externalMethod: null,
      disputed: false,
      amountCents: 10200,
      availableOn: funds,
    }).clear,
    false,
  );
});

test("the payout migration removes the internal wait and does not send a transfer", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0162_remove_payout_wait.sql", import.meta.url), "utf8");
  const post = sql.slice(sql.indexOf("function public.post_driver_earnings"), sql.indexOf("function public.refresh_ledger_readiness"));
  const refresh = sql.slice(sql.indexOf("function public.refresh_ledger_readiness"), sql.indexOf("insert into public.audit_log"));
  assert.equal(post.includes("driver_completed_jobs"), false);
  assert.equal(refresh.includes("driver_completed_jobs"), false);
  assert.equal(sql.includes("interval '24 hours'"), false);
  assert.match(sql, /available_on <= now\(\)/);
  assert.match(sql, /Waiting for the card payment to become available/);
  assert.match(sql, /job_disputes/);
  assert.match(sql, /card_disputes/);
  assert.match(sql, /stripe_transfer_id is null/);
  assert.equal(sql.includes("stripe.transfers"), false);
  const adjustment = sql.slice(sql.indexOf("update public.ledger_entries as entry"));
  assert.equal(adjustment.includes("amount_cents ="), false);
  assert.equal(adjustment.includes("available_on ="), false);
  assert.equal(adjustment.includes("customer_confirmed_at"), false);
  assert.equal(adjustment.includes("captured_at"), false);
  assert.match(sql, /remove_internal_payout_wait/);
  assert.match(sql, /payout_wait_removed/);
  assert.equal(earningsTransferSentence.includes("24"), false);
  for (const file of ["../../app/driver/page.tsx", "../../app/driver/earnings/page.tsx", "../../app/admin/payouts/page.tsx", "../../lib/help/topics.ts"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.equal(
      source.includes(earningsTransferSentence) || source.includes("{earningsTransferSentence}"),
      true,
    );
    assert.equal(source.includes("New drivers wait 24 hours"), false);
    assert.equal(source.includes("fewer than five completed"), false);
    assert.equal(source.includes("A transfer is not a bank deposit") || source.includes("A transfer to Stripe is not a deposit in the bank"), true);
  }
});
