# Service fee refund policy (proposal for review)

> **Proposal only. Not legal advice and not in effect.** Prepared December 29, 2026 for the owner and counsel. No refund behavior was changed. Checked against the isolated database at schema `0195`.

## Summary

The database can refund the 5% Service fee, but the app never asks it to. After a card is charged, an admin using the app can refund at most the offer amount. The recommendation below is to refund the Service fee whenever the whole offer is refunded, and to build that capability before the Customer Terms promise it.

## How refunds work today

Example used throughout: a $50.00 offer plus a $2.50 Service fee. The customer pays $52.50, the driver earns $42.50, and Pickuply keeps $7.50 commission.

| Situation | What happens today | Where |
| --- | --- | --- |
| Before capture | The whole $52.50 hold is released. Nothing is charged, including the fee. | `begin_refund` |
| After capture, from the app | At most $50.00 can be refunded. A request for $52.50 is rejected. | `refund_cap_cents`, `lib/payments/refunds.ts` |
| After capture, with `include_service_fee = true` | Up to $52.50 can be refunded. No app screen uses this. | `begin_refund`, `refund_cap_cents` |
| Job with a late-cancel or trip fee | The whole remaining charge can be refunded. Both fees are $0 today. | `refund_cap_cents` |
| Tips | Refunded separately. Tips carry no Service fee. | `begin_tip_refund` |

### The limitation in detail

1. `begin_refund(target_job, amount_cents, reason, include_service_fee default false)` is the only way to start a refund. Only an admin can call it.
2. `refund_cap_cents` computes the limit. With `include_service_fee` false, the limit is the remaining charge minus the stored `jobs.service_fee_cents`. With it true, the limit is the whole remaining charge.
3. `requestRefund` in `lib/payments/refunds.ts` passes only the job, amount, and reason, so the flag is always false.
4. Both admin paths use that function: the Refund form on `/admin/requests/[id]` and the `full_refund` and `partial_refund` outcomes in `app/admin/requests/dispute-actions.ts`.
5. The admin is not told about the limit. The form says "After capture, enter the amount to refund." A rejected amount shows only "The refund could not be completed." or "Could not refund the card".
6. If an admin works around this by refunding $50.00, the job stays `captured` because `refunded_cents` never reaches `captured_cents`.

### Related behavior that affects the decision

- **Driver deductions.** `apply_refund_to_job` subtracts the entire refund from the driver's untransferred earnings, down to zero, whatever the reason. A $20.00 refund takes $20.00 from the driver, although $3.00 of that $20.00 was commission.
- **Recovery after transfer.** If earnings were already transferred, the same function records a recovery obligation for the entire refund. A $52.50 refund would record $52.50 against a driver who received $42.50. Enabling fee refunds without fixing this would pass the fee on to the driver.
- **Refunds made in the Stripe dashboard.** The webhook in `lib/payments/platform-events.ts` records only refunds started by the app. The database function `record_stripe_refund` exists but the app does not call it. A dashboard refund would therefore leave Pickuply's records out of step and is not a safe workaround.
- **No split is stored.** `refund_requests` stores one amount. The `include_service_fee` flag appears only in `audit_log`.
- **Stripe's cost.** Pickuply absorbs Stripe's processing cost. Stripe generally does not return that cost on a refund, so Pickuply bears it. Confirm against the current Stripe agreement.

The earlier 5% work in commit `3cca7e0` added an "Also refund the service fee" checkbox and said a full refund for driver or Pickuply fault includes the fee. That screen and wording are not in the current code.

## Recommended policy

| Situation | Recommended treatment of the Service fee |
| --- | --- |
| Cancelled before capture | Nothing is charged. Keep current behavior. |
| Whole offer refunded because the driver did not perform, Pickuply made an error, or the charge was duplicated or wrong | Refund the whole fee. |
| Whole offer refunded for any other approved reason | Refund the whole fee. One rule for every full refund is simpler and avoids disputes over fault. |
| Several partial refunds that together reach the whole offer | Refund the remaining fee with the last one. |
| Partial refund of the offer | Refund the fee in proportion: 5% of the refunded offer amount, or the booking's stored rate. A $20.00 partial refund returns $21.00. |
| Goodwill credit unrelated to the service | No fee refund required, if the credit is clearly described that way. |
| The law requires a refund | Follow the law, including any refund of the fee. |

Proportional refunds cost little. On a $20.00 partial refund the difference is $1.00, and keeping a fee on money that was returned is harder to defend. A simpler fallback is to keep the fee on partial refunds and refund it only on full refunds.

### Who bears the cost

- Pickuply bears the refunded Service fee and its share of commission.
- The driver's share is at most the driver's portion of the refunded offer, and only when the driver is responsible. On a $20.00 refund that is at most $17.00.
- Pickuply bears the cost when Pickuply is at fault or when it gives goodwill.

### Suggested customer wording, once approved and built

> If we refund your full Offer, we also refund the full Service fee. If we refund part of the Offer, we refund the same proportion of the Service fee. Refunds go back to your original payment method.

## Questions for counsel and the owner

1. Do consumer-protection or fee-disclosure laws in any launch state require the fee to be refunded?
2. Must the refund treatment of the fee be shown at checkout?
3. May Pickuply deduct refunds from driver earnings, and what notice and review are required?
4. If taxes are collected later, how are they refunded?
5. Should the policy apply to refunds on bookings made before it takes effect?

## Work needed before adopting this

1. Let the admin refund form and dispute outcomes use `include_service_fee`, and show the refundable amount.
2. Store how much of each refund is offer, commission, and Service fee.
3. Change `apply_refund_to_job` so driver deductions and recovery follow the approved cost split.
4. Record refunds issued directly in Stripe.
5. Update section 14 of the Customer Terms draft, the earnings section of the Driver Agreement draft, and the help text.
