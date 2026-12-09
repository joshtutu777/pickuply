import assert from "node:assert/strict";
import test from "node:test";
import { arrivalDetail, earningsTimeline } from "./earnings-timeline";

test("a transfer is not described as a bank deposit", () => {
  const steps = earningsTimeline({
    amountCents: 7225,
    paymentCollectedAt: "2026-12-04T20:06:00Z",
    availableOn: "2026-12-08T00:00:00Z",
    transferred: true,
    transferredAt: "2026-12-08T00:00:03Z",
    payoutStatus: null,
    payoutAmountCents: null,
    allocationCents: null,
    arrivalDate: null,
    payoutInitiatedAt: null,
    payoutPaidAt: null,
    destinationBank: null,
    destinationLast4: null,
    failureMessage: null,
    now: "2026-12-08T00:30:00Z",
  });
  const transferred = steps.find((step) => step.id === "transferred");
  assert.equal(transferred?.label, "Transferred to Stripe");
  assert.equal(steps.find((step) => step.id === "processing")?.label, "Stripe settlement completed");
  assert.equal(steps.find((step) => step.id === "initiated")?.label, "Awaiting bank payout");
  assert.equal(steps.find((step) => step.id === "paid"), undefined);
  assert.match(transferred?.detail ?? "", /not a bank deposit/);
  assert.match(arrivalDetail(null), /not a guaranteed/);
});

test("an unfinished settlement does not use a completed heading", () => {
  const steps = earningsTimeline({
    amountCents: 7225,
    paymentCollectedAt: "2026-12-08T18:00:00Z",
    availableOn: "2026-12-10T00:00:00Z",
    transferred: false,
    transferredAt: null,
    payoutStatus: null,
    payoutAmountCents: null,
    allocationCents: null,
    arrivalDate: null,
    payoutInitiatedAt: null,
    payoutPaidAt: null,
    destinationBank: null,
    destinationLast4: null,
    failureMessage: null,
    now: "2026-12-08T20:00:00Z",
  });
  assert.equal(steps.find((step) => step.id === "processing")?.label, "Awaiting Stripe settlement");
  assert.equal(steps.find((step) => step.id === "availability")?.label, "Expected funds availability");
  assert.equal(steps.find((step) => step.id === "transferred")?.label, "Awaiting transfer to Stripe");
  assert.equal(steps.find((step) => step.id === "initiated")?.label, "Awaiting bank payout");
  assert.equal(steps.find((step) => step.id === "paid"), undefined);
});

test("an aggregated payout shows the booking contribution separately", () => {
  const steps = earningsTimeline({
    amountCents: 10200,
    paymentCollectedAt: "2026-12-02T01:39:00Z",
    availableOn: "2026-12-04T00:00:00Z",
    transferred: true,
    transferredAt: "2026-12-04T00:00:03Z",
    payoutStatus: "paid",
    payoutAmountCents: 18700,
    allocationCents: 10200,
    arrivalDate: "2026-12-04",
    payoutInitiatedAt: "2026-12-04T02:30:36Z",
    payoutPaidAt: "2026-12-04T12:00:00Z",
    destinationBank: "Visa",
    destinationLast4: "8527",
    failureMessage: null,
    now: "2026-12-08T00:00:00Z",
  });
  const initiated = steps.find((step) => step.id === "initiated");
  assert.match(initiated?.detail ?? "", /\$187/);
  assert.match(initiated?.detail ?? "", /\$102/);
  assert.match(initiated?.detail ?? "", /ending 8527/);
  assert.match(arrivalDetail("2026-12-04"), /December 4, 2026/);
  assert.match(arrivalDetail("2026-12-04"), /not a guaranteed time/);
});

test("a failed payout asks for action", () => {
  const steps = earningsTimeline({
    amountCents: 7225,
    paymentCollectedAt: "2026-12-04T20:06:00Z",
    availableOn: "2026-12-08T00:00:00Z",
    transferred: true,
    transferredAt: "2026-12-08T00:00:03Z",
    payoutStatus: "failed",
    payoutAmountCents: 7225,
    allocationCents: 7225,
    arrivalDate: "2026-12-08",
    payoutInitiatedAt: "2026-12-08T00:22:18Z",
    payoutPaidAt: null,
    destinationBank: "Capital One",
    destinationLast4: "9297",
    failureMessage: "The bank account could not be used.",
    now: "2026-12-08T02:00:00Z",
  });
  assert.equal(steps.find((step) => step.id === "initiated")?.label, "Bank payout failed");
  assert.equal(steps.find((step) => step.id === "paid"), undefined);
  assert.match(steps.find((step) => step.id === "initiated")?.detail ?? "", /not paid/);
});

test("a pending payout does not use a paid heading", () => {
  const steps = earningsTimeline({
    amountCents: 4000,
    paymentCollectedAt: "2026-12-07T22:00:00Z",
    availableOn: "2026-12-08T02:29:00Z",
    transferred: true,
    transferredAt: "2026-12-08T02:25:00Z",
    payoutStatus: "pending",
    payoutAmountCents: 4000,
    allocationCents: 4000,
    arrivalDate: "2026-12-08",
    payoutInitiatedAt: "2026-12-08T02:39:00Z",
    payoutPaidAt: null,
    destinationBank: "Capital One",
    destinationLast4: "9297",
    failureMessage: null,
    now: "2026-12-08T16:00:00Z",
  });
  assert.equal(steps.find((step) => step.id === "initiated")?.label, "Standard payout initiated");
  assert.match(steps.find((step) => step.id === "initiated")?.detail ?? "", /does not owe this amount again/);
  assert.equal(steps.find((step) => step.id === "paid"), undefined);
  assert.match(arrivalDetail("2026-12-08"), /not a guaranteed time/);
});

test("a canceled payout says it was canceled", () => {
  const steps = earningsTimeline({
    amountCents: 4000,
    paymentCollectedAt: "2026-12-07T22:00:00Z",
    availableOn: "2026-12-08T02:29:00Z",
    transferred: true,
    transferredAt: "2026-12-08T02:25:00Z",
    payoutStatus: "canceled",
    payoutAmountCents: 4000,
    allocationCents: 4000,
    arrivalDate: null,
    payoutInitiatedAt: null,
    payoutPaidAt: null,
    destinationBank: null,
    destinationLast4: null,
    failureMessage: null,
    now: "2026-12-08T16:00:00Z",
  });
  assert.equal(steps.find((step) => step.id === "initiated")?.label, "Bank payout canceled");
  assert.equal(steps.find((step) => step.id === "paid"), undefined);
  assert.match(steps.find((step) => step.id === "initiated")?.detail ?? "", /not a second payout/);
});

test("an in-transit payout is on the way and is not paid", () => {
  const steps = earningsTimeline({
    amountCents: 4000,
    paymentCollectedAt: "2026-12-07T22:00:00Z",
    availableOn: "2026-12-08T02:29:00Z",
    transferred: true,
    transferredAt: "2026-12-08T02:25:00Z",
    payoutStatus: "in_transit",
    payoutAmountCents: 4000,
    allocationCents: 4000,
    arrivalDate: "2026-12-08",
    payoutInitiatedAt: "2026-12-08T02:39:00Z",
    payoutPaidAt: null,
    destinationBank: "Capital One",
    destinationLast4: "9297",
    failureMessage: null,
    now: "2026-12-08T16:00:00Z",
  });
  assert.equal(steps.find((step) => step.id === "initiated")?.label, "On the way to your bank");
  assert.match(steps.find((step) => step.id === "initiated")?.detail ?? "", /not a guaranteed/);
  assert.equal(steps.find((step) => step.id === "paid"), undefined);
});

test("a paid payout that the bank returned says it is under review", () => {
  const steps = earningsTimeline({
    amountCents: 7225,
    paymentCollectedAt: "2026-12-02T18:00:00Z",
    availableOn: "2026-12-04T00:00:00Z",
    transferred: true,
    transferredAt: "2026-12-03T23:20:00Z",
    payoutStatus: "failed",
    previousPayoutStatus: "paid",
    payoutAmountCents: 15725,
    allocationCents: 7225,
    arrivalDate: "2026-12-04",
    payoutInitiatedAt: "2026-12-03T23:30:00Z",
    payoutPaidAt: "2026-12-04T15:00:00Z",
    destinationBank: "Capital One",
    destinationLast4: "9297",
    failureMessage: "The bank returned this payout.",
    now: "2026-12-08T16:00:00Z",
  });
  assert.equal(steps.find((step) => step.id === "initiated")?.label, "Bank payout failed");
  assert.match(steps.find((step) => step.id === "initiated")?.detail ?? "", /under review/);
  assert.equal(steps.find((step) => step.id === "paid"), undefined);
});

test("a paid payout is the only step labeled paid", () => {
  const steps = earningsTimeline({
    amountCents: 7225,
    paymentCollectedAt: "2026-12-02T18:00:00Z",
    availableOn: "2026-12-04T00:00:00Z",
    transferred: true,
    transferredAt: "2026-12-03T23:20:00Z",
    payoutStatus: "paid",
    payoutAmountCents: 15725,
    allocationCents: 7225,
    arrivalDate: "2026-12-04",
    payoutInitiatedAt: "2026-12-03T23:30:00Z",
    payoutPaidAt: "2026-12-04T15:00:00Z",
    destinationBank: "Capital One",
    destinationLast4: "9297",
    failureMessage: null,
    now: "2026-12-08T16:00:00Z",
  });
  assert.equal(steps.find((step) => step.id === "paid")?.label, "Bank payout paid");
  assert.match(steps.find((step) => step.id === "paid")?.detail ?? "", /not confirmation/);
  assert.equal(steps.filter((step) => step.label === "Bank payout paid").length, 1);
});
