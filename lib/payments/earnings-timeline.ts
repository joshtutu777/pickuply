export type TimelineState = "done" | "current" | "upcoming" | "attention";

export type TimelineStep = {
  id: string;
  label: string;
  detail: string;
  state: TimelineState;
};

export type EarningsTimelineInput = {
  amountCents: number;
  paymentCollectedAt: string | null;
  availableOn: string | null;
  transferred: boolean;
  transferredAt: string | null;
  payoutStatus: "pending" | "in_transit" | "paid" | "failed" | "canceled" | null;
  previousPayoutStatus?: "pending" | "in_transit" | "paid" | "failed" | "canceled" | null;
  payoutAmountCents: number | null;
  allocationCents: number | null;
  arrivalDate: string | null;
  payoutInitiatedAt: string | null;
  payoutPaidAt: string | null;
  destinationBank: string | null;
  destinationLast4: string | null;
  failureMessage: string | null;
  now: string;
};

export function stripeArrivalLabel(date: string | null): string | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date(`${date}T12:00:00Z`));
}

export function arrivalDetail(date: string | null): string {
  const label = stripeArrivalLabel(date);
  if (!label) return "Stripe has not given an arrival date. A date here is not a guaranteed deposit time.";
  return `Stripe's expected date is ${label}. The bank may post later. This is not a guaranteed time.`;
}

function when(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(date);
}

function passed(iso: string | null, now: string): boolean {
  if (!iso) return false;
  const time = new Date(iso).getTime();
  return !Number.isNaN(time) && time <= new Date(now).getTime();
}

function mask(bank: string | null, last4: string | null): string {
  if (!last4 || !/^\d{4}$/.test(last4)) return "Stripe has the bank account. The full number is not shown here.";
  const name = bank?.trim() || "Bank";
  return `${name} ending ${last4}`;
}

/** One booking shows its own earnings. A shared payout is named, not added again. */
export function earningsTimeline(input: EarningsTimelineInput): TimelineStep[] {
  const collected = Boolean(input.paymentCollectedAt);
  const available = passed(input.availableOn, input.now);
  const transferred = input.transferred;
  const paid = input.payoutStatus === "paid";
  const failed = input.payoutStatus === "failed";
  const canceled = input.payoutStatus === "canceled";
  const inTransit = input.payoutStatus === "in_transit";
  const payoutStarted = input.payoutStatus === "pending" || inTransit || paid || failed;
  const availabilityText = input.availableOn
    ? `Stripe expects these funds to be available ${when(input.availableOn)}.`
    : "Stripe has not given an availability time yet.";
  const shared =
    input.allocationCents != null &&
    input.payoutAmountCents != null &&
    input.allocationCents !== input.payoutAmountCents;
  const included = shared
    ? ` Included in a ${cents(input.payoutAmountCents)} bank payout. This booking contributes ${cents(input.allocationCents)}.`
    : input.allocationCents != null
      ? ` This booking's ${cents(input.allocationCents)} is in that bank payout.`
      : "";

  const steps: TimelineStep[] = [
    {
      id: "collected",
      label: "Customer payment collected",
      detail: collected
        ? `The payment was captured ${when(input.paymentCollectedAt)}.`
        : "The customer payment has not been captured.",
      state: collected ? "done" : "current",
    },
    {
      id: "processing",
      label: available || transferred ? "Stripe settlement completed" : "Awaiting Stripe settlement",
      detail: available || transferred
        ? "Stripe has finished this settlement wait."
        : "The card payment is still settling. A transfer cannot start before Stripe makes it available.",
      state: available || transferred ? "done" : collected ? "current" : "upcoming",
    },
    {
      id: "availability",
      label: available || transferred ? "Funds available for transfer" : "Expected funds availability",
      detail: availabilityText,
      state: available || transferred ? "done" : collected ? "current" : "upcoming",
    },
    {
      id: "transferred",
      label: transferred ? "Transferred to Stripe" : "Awaiting transfer to Stripe",
      detail: transferred
        ? `Transferred to the driver's Stripe account${when(input.transferredAt) ? ` ${when(input.transferredAt)}` : ""}. This is not a bank deposit.`
        : "Not transferred yet. A transfer moves earnings into the Stripe account, not into the bank.",
      state: transferred ? "done" : available ? "current" : "upcoming",
    },
    {
      id: "initiated",
      label: bankHeading(input.payoutStatus),
      detail: bankDetail(input, included, mask(input.destinationBank, input.destinationLast4), when),
      state: failed || canceled ? "attention" : paid ? "done" : payoutStarted || transferred ? "current" : "upcoming",
    },
    {
      id: "arrival",
      label: "Expected bank arrival date",
      detail: arrivalDetail(input.arrivalDate),
      state: input.arrivalDate && payoutStarted ? "done" : payoutStarted ? "current" : "upcoming",
    },
  ];
  if (paid) {
    steps.push({
      id: "paid",
      label: "Bank payout paid",
      detail: `Stripe marked this payout paid${when(input.payoutPaidAt) ? ` ${when(input.payoutPaidAt)}` : ""}. That is Stripe's record. It is not confirmation that the driver's bank has posted the money.`,
      state: "done",
    });
  }
  return steps;
}

function bankHeading(status: EarningsTimelineInput["payoutStatus"]): string {
  if (status === "failed") return "Bank payout failed";
  if (status === "canceled") return "Bank payout canceled";
  if (status === "in_transit") return "On the way to your bank";
  if (status === "paid") return "Bank payout started";
  if (status === "pending") return "Standard payout initiated";
  return "Awaiting bank payout";
}

function bankDetail(
  input: EarningsTimelineInput,
  included: string,
  bank: string,
  when: (iso: string | null) => string,
): string {
  if (input.payoutStatus === "failed") {
    if (input.previousPayoutStatus === "paid") {
      return "The bank payout was unsuccessful and is under review. These earnings are not paid, and Pickuply has not started another payout.";
    }
    const reason = input.failureMessage?.trim() || "The bank payout failed.";
    return `${reason} These earnings are not paid, and they are not a second payout.`;
  }
  if (input.payoutStatus === "in_transit") {
    return `Stripe has submitted this payout to the bank.${included} ${bank} This is not a guaranteed deposit time.`;
  }
  if (input.payoutStatus === "canceled") {
    return "This bank payout was canceled before the bank posted it. The earnings stay in Stripe and are not a second payout.";
  }
  if (input.payoutStatus === "pending" || input.payoutStatus === "paid") {
    return `A standard payout started from the Stripe account${when(input.payoutInitiatedAt) ? ` ${when(input.payoutInitiatedAt)}` : ""}.${included} ${bank} Pickuply does not owe this amount again.`;
  }
  return "No bank payout has started. Money in the Stripe account is still not a bank deposit.";
}

function cents(value: number | null): string {
  if (value == null) return "";
  const dollars = value / 100;
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`;
}
