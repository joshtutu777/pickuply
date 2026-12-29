# Customer Terms draft (for review)

> **Unpublished draft. Not legal advice.** Prepared December 29, 2026 for review by the owner and counsel. The live terms remain `lib/legal/terms.ts`. Source for this copy: `lib/legal/customer-terms-draft.ts`.

## Provisions needing legal review

Counsel should review the whole document. Every section is listed below. "Open bracketed items" counts the `[...]` decisions still in that section. The effective date is also open.

| Section | Open bracketed items | What needs review |
| --- | --- | --- |
| 1. Agreement and eligibility | 2 | Legal entity; acceptance wording and timing; whether to record the accepted version; age of majority in states where it is above 18. |
| 2. What Pickuply does | 1 | Who contracts with whom; describing Drivers as independent; broker or carrier status; use of retailer names. |
| 3. Where the service is available | 0 | Nationwide scope; whether pausing or closing an area needs notice. |
| 4. Your requests | 1 | Firm item value limit and approval above $1,000; customer responsibility for access and release of items. |
| 5. Offers and booking | 1 | Manual admin assignment without the customer choosing; display of Driver ratings. |
| 6. Delivery and hauling charges | 0 | Minimum prices; estimates that exclude the fee; disposal included in the price; disclosure of commission. |
| 7. Platform service fee | 1 | What the fee pays for; whether fee-disclosure laws require it in the first price shown; notice for rate changes. |
| 8. Taxes | 1 | Taxability of each service and of the fee; marketplace-facilitator duties; who owes tax not collected; wording that allows future collection. |
| 9. Payment authorization | 1 | Payment collection agency; authorization and hold disclosures; future payment methods. |
| 10. When your card is charged | 1 | Automatic completion and charge after 24 hours; payment for a completed job after a hold expires. |
| 11. Pickup and delivery | 1 | Continuing after pickup without approval; undeliverable items, storage, and cost. |
| 12. Changes to a booking and replacement drivers | 1 | Consent for same-price or lower-price replacements; increasing an existing hold. |
| 13. Cancellations | 1 | Whether cancellation stays free after work starts; statutory cancellation rights; notice and disclosure before any future fee. |
| 14. Refunds | 1 | When the Service fee is refunded (see `SERVICE_FEE_REFUND_POLICY.md`); discretionary refunds under consumer law. |
| 15. Problem reports, damage, and payment disputes | 2 | 48-hour and 7-day windows; any damage program and whether it is insurance; sharing records in card disputes. |
| 16. Optional tips | 0 | Tip disclosures; refunding tips; limiting tips to confirmed jobs. |
| 17. Prohibited items | 0 | Completeness of the list; hazardous, regulated, and waste items. |
| 18. Conduct, messages, and reviews | 0 | What Drivers see before and after assignment; message monitoring; review moderation under consumer review law. |
| 19. Account and communications | 0 | Text message consent, opt-out methods, and sending hours. Whether marketing consent given before an opt-out may apply again after START. |
| 20. Suspension and closing your account | 0 | Grounds for suspension; deletion timing and record retention. |
| 21. Disclaimers and limitation of liability | 3 | Choose disclaimers, liability cap, and indemnity. |
| 22. Resolving disputes with Pickuply | 4 | Informal resolution; arbitration or courts; class waiver; governing law. |
| 23. Local law and jurisdiction supplements | 1 | Which location decides the applicable supplement; which states need one before launch. |
| 24. Changes and general terms | 2 | Notice and renewed acceptance for changes; the clause allowing disclosed future charges; boilerplate clauses. |
| 25. Contact us | 0 | Whether the mailing address and email satisfy notice requirements. |

## Publication block

This draft is not imported by any page, and there is no publishing mechanism for customer terms. Before wiring it in, resolve every bracketed item and reuse the same check that protects the Driver Agreement (`hasUnresolvedPlaceholders` in `lib/legal/driver-terms-version.ts`).

## Review notes

### Fix before publishing

- **Checkout shows the fee amount but not the rate.** The draft therefore relies on the amount shown at checkout. The app now calls the charge "Service fee" everywhere.
- **Stored rate.** `jobs.service_fee_bps` is copied only from a matching offer, so an admin quote can have no stored rate. The draft relies on the stored amount.
- **Full refunds.** `begin_refund` excludes the service fee unless `include_service_fee` is true, and `lib/payments/refunds.ts` never passes it. An admin therefore cannot refund the full total from the app. See `SERVICE_FEE_REFUND_POLICY.md`.
- **Future charges.** The draft allows future taxes and cancellation fees only when disclosed before confirmation. The app cannot collect either today, so build that disclosure before introducing one.

### Open questions

1. What is the operator's legal entity name, and how is acceptance recorded? The request form has a checkbox; no customer terms version is stored.
2. Is the service contract between customer and driver, and should Pickuply act as the driver's payment collection agent?
3. Must the mandatory 5% fee be included in the first advertised price under any state's fee-disclosure law? The estimate excludes it.
4. Tax: nothing is collected today. Junk removal is likely taxable in some states (one example is in `TEXAS_COMPLIANCE_CHECKLIST.md`). `prepare_checkout` requires the total to equal driver pay + commission + service fee, so adding tax needs code changes.
5. Should cancellation stay free after the driver starts? The database allows it through `in_transit`; the app shows the button only while `assigned`.
6. When is the service fee refunded? A proposal is in `SERVICE_FEE_REFUND_POLICY.md`.
7. Damage: `docs/SPEC.md` and `lib/constants.ts` mention $250, but no code enforces it and the live terms promise nothing. Adopt a program or drop it?
8. Are the 48-hour damage window and 7-day report window enforceable where carrier or consumer law gives longer?
9. Items over $1,000 are flagged and the form says approval is needed, but the flag does not block booking.
10. What happens to undeliverable items, and to a completed job whose card hold expired?
11. Does a same-price or lower-price driver replacement need prior consent?
12. Tips are available only if the customer confirmed delivery, so an auto-completed job cannot be tipped. Intended?
13. Rescheduling and driver no-show functions exist in the database and help text but are not wired into the app, so the draft points to support.
14. Migration `0190` closes driver access to customer phone numbers and email and ends address access 24 hours after completion. Migration `0196` applies the same limit to photos and conversations. Publish only after both are live.
15. Is the checkout heading "Your Payment Is Protected" (`components/payments/payment-protection.tsx`) acceptable?
16. Arbitration, class waiver, liability cap, indemnity, and governing law are left as bracketed options.

### Where each claim was checked

Database functions were read from the isolated schema at `0189`. Production settings were confirmed on December 29, 2026: 5% service fee, 15% commission, and $0 cancellation and trip fees. All 17 priced real bookings carry the 5% rate. Fee and refund functions were rechecked at `0195`.

| Claim | Checked against |
| --- | --- |
| Services offered | `lib/constants.ts` (`services`), enum `job_service` |
| Open service areas; same area for pickup and drop-off; paused bookings | `guard_job_market`, `guard_job_market_assignment`, `prepare_checkout` |
| Local time; six days ahead | `job_timezone`, `booking_date_allowed_in_zone` |
| Requests publish on submit; admin can pause or remove | `create_customer_request`, `ask_for_details`, `pause_request`, `admin_remove_from_marketplace` |
| $1,000 value flag | `create_customer_request`, `lib/constants.ts` |
| Pricing methods; customer chooses; offer details | `submit_offer`, `choose_offer`, `claim_job`, `accept_admin_quote`, `admin_assign_driver`, `offer_summaries`, `guard_active_offer_cap` |
| Minimums $35 / $50; estimates exclude the fee | `offer_minimum_cents`, `platform_settings`, `lib/pricing.ts`, `lib/estimate.ts` |
| 15% commission inside the offer; 5% service fee on top | `price_breakdown`, `platform_settings` |
| Rate fixed per offer; amount fixed per booking | `snapshot_offer_service_fee`, `snapshot_job_service_fee`, `guard_job_commission` |
| Disposal included in junk price | `docs/SPEC.md` §7.2, `prepare_checkout` |
| No tax currently collected | `prepare_checkout`, `lib/payments/checkout-session.ts`, `lib/payments/checkout-lines.ts`; no tax columns or functions in the schema |
| Hold only after assignment; deadline; release | `prepare_checkout`, `payment_due_at`, `release_overdue_job`, `lib/payments/checkout-session.ts` |
| Charge on confirmation or after 24 hours; expired hold | `confirm_delivery`, `capture_context`, `record_capture`, `jobs_ready_for_capture`, `note_capture_expired`, `lib/payments/capture.ts` |
| Driver continues after pickup; proof photos; 15-minute wait | `advance_job`, `proof_rules`, `mark_customer_no_show` |
| Replacement drivers and authorizations | `replace_assigned_driver`, `begin_higher_price_replacement`, `attach_higher_price_replacement`, `lib/payments/replacement-flow.ts` |
| Cancellation; currently no fees; hold released | `begin_customer_cancel`, `jobs_to_release_authorization`, `app/jobs/[id]/page.tsx`, `lib/payments/fee-split.ts` |
| Refunds by admin, capped at amount charged | `begin_refund`, `refund_cap_cents`, `apply_refund_to_job`, `lib/payments/refunds.ts` |
| Reports, windows, holds, outcomes | `file_job_report`, `guard_damage_window`, `guard_dispute_money`, `resolve_dispute`, `app/help/page.tsx` |
| Card disputes | `record_chargeback`, `note_dispute_closed` |
| Tips | `supabase/migrations/0180_post_delivery_tips.sql`, `tip_eligibility`, `begin_tip`, `begin_tip_refund`, `lib/payments/tip-checkout.ts` |
| Prohibited items | `lib/constants.ts`, `docs/SPEC.md` §3 |
| What drivers see; messaging | `driver_job_feed`, `app/driver/jobs/[id]/page.tsx`, `post_message`, `ensure_job_thread`, `redact_contact`, `reject_off_platform_payment` |
| Reviews | `submit_job_review`, `hide_job_review` |
| Texts and consent | `record_sms_consent`, `lib/legal/privacy.ts` |
| Suspension and deletion | `suspend_account`, `request_account_deletion`, `deletion_blockers` |

---

## Pickuply Customer Terms of Service

Version: `customer-terms-v2-draft`

Effective date: [Effective date to be set on publication]

### 1. Agreement and eligibility

These Customer Terms of Service ("Terms") are an agreement between you and [legal name of the operating entity], which does business as Pickuply ("Pickuply," "we," "us"). They apply when you use the Pickuply website and app (the "Platform") to request or book a pickup, delivery, or hauling service.

You accept these Terms when you check the box agreeing to them on the Platform [counsel to confirm the acceptance wording and whether acceptance should also be collected at sign-up]. The Pickuply Privacy Policy explains how we handle personal information.

You must be at least 18 years old and able to enter into a binding contract. If you use the Platform for a business or another person, you confirm that you have authority to bind them.

### 2. What Pickuply does

Pickuply operates an online marketplace where customers can arrange pickup and delivery, free-item pickups, store pickups (including deliveries from home improvement and construction suppliers), and junk removal and hauling. Independent drivers ("Drivers") perform those services.

Drivers are independent service providers. They choose whether to offer on a request and set or accept their own prices. [Counsel to confirm how to describe the relationship between you, the Driver, and Pickuply, including whether the contract for the service is between you and the Driver.]

Pickuply does not buy, sell, own, or inspect the items being moved, and is not a party to any purchase between you and a seller or store. Pickuply is not affiliated with any marketplace, retailer, or supplier mentioned on the Platform unless we say so.

We do not guarantee that a Driver will make an offer, that an item will still be available, or that a job will be completed at a particular time.

### 3. Where the service is available

These are Pickuply's general terms for customers throughout the United States. They apply in every state and locality where Pickuply makes the Platform available. Actual pickup, delivery, and hauling service is offered only in the service areas that Pickuply has opened. The Platform tells you whether an address is in an open service area.

Pickup and drop-off locations for one job must be in the same service area. Pickuply may open, pause, or close a service area, and may pause new bookings in an area. Some services may be unavailable in some areas.

Pickup times are shown in the local time of the service area. You can currently schedule a pickup up to six days ahead.

### 4. Your requests

Give accurate and complete information about the items, their size, quantity, and approximate value, the pickup and drop-off locations, stairs and other access conditions, whether someone will help load, and your timing. Tell us about anything that needs special handling before you book.

You must own the items or have the right to have them moved or removed. For a store pickup or a purchase from a seller, you are responsible for paying for the items and arranging for them to be released to the Driver. Drivers do not pay sellers or handle money for purchases.

A request that passes our checks is usually published to Drivers right away. Pickuply may ask for more details, pause a request, or remove a request that has no assigned Driver and no payment activity, for example an expired, duplicate, or prohibited request.

Provide safe and lawful access to each location, and make sure that you or someone you authorize is available to hand over or receive the items.

Items with a stated value above $1,000 are flagged for review. [Owner and counsel to decide whether there is a firm value limit and whether these requests need approval before booking.]

### 5. Offers and booking

You choose how to price a request: ask Drivers for quotes, name your own price, or set a budget range. Drivers may accept your price or propose a different one, including one outside your range. Pickuply may also send you a quote, which expires at the time shown.

An offer from a Driver is not a booking. A Driver is assigned when you choose that Driver's offer. Choosing an offer closes the other offers on that request. Pickuply does not choose a Driver for you automatically. [Counsel to review the case where a Pickuply administrator assigns a Driver manually. You still decide whether to confirm and pay.]

When you compare offers, the Platform may show the Driver's first name, photo, vehicle, rating, and number of completed jobs. Ratings and reviews come from other users.

A Driver offer generally stays open until you choose an offer, the offer is withdrawn or closed, or the request ends. A request can hold a limited number of active offers at one time.

### 6. Delivery and hauling charges

The delivery or hauling charge is the offer amount you accept (the "Offer"). If a Driver accepts the price you posted, that posted price is the Offer.

Pickuply sets minimum Offer amounts, which are shown on the Platform. They are currently $35 for pickup and delivery, free-item pickups, and store pickups, and $50 for junk removal. Any typical price range shown while you create a request is an estimate for guidance only. It is not a quote and does not include the Service fee.

The Offer is the price for the work described in your request. For junk removal, it currently includes ordinary disposal costs. Drivers may not ask you for more money or for payment outside the Platform. If the job turns out to be materially different from your request, contact Pickuply support before the work continues.

Pickuply keeps a commission out of the Offer and pays the rest to the Driver. The commission is currently 15% of the Offer. It is included in the Offer and is not added to your total.

### 7. Platform service fee

Pickuply charges a platform service fee on each booking (the "Service fee"). The Service fee is added to the Offer and is shown as its own line before you confirm. Your booking total is the Offer plus the Service fee, plus any taxes and other charges that are shown separately before you confirm.

The Service fee is currently 5% of the Offer, rounded to the nearest cent. At that rate, a $50.00 Offer has a $2.50 Service fee, for a total of $52.50 before any taxes, other disclosed charges, or tip. The Service fee is currently the same percentage whichever card you use.

The Service fee amount shown at checkout governs your booking. For a Driver's offer, the rate is fixed when the offer is created. Pickuply may change the rate for future offers. Any new amount will be shown before you confirm, and the change does not affect an offer or booking that already has its amount stored.

The Service fee is paid to Pickuply for providing the Platform. It is not a tip and does not go to the Driver. [Counsel to confirm the description of what the Service fee pays for and whether any local rule requires the fee to be included in the first price shown.]

### 8. Taxes

Pickuply does not currently calculate or collect sales tax or similar taxes on bookings. This describes our current practice only.

Some services, such as waste removal, and some fees may be taxable depending on where the service is performed. Where the law requires or permits Pickuply to collect a tax, governmental fee, or similar charge on a booking, Pickuply may collect it. Any such amount will be shown before you confirm your booking and included in the total you authorize.

If Pickuply begins collecting taxes or changes how they are collected, the change applies only to bookings confirmed afterward. A jurisdiction supplement may describe the taxes that apply in a particular place. [Counsel and tax adviser to confirm this section before publication, including who is responsible for tax on the Driver's services and on the Service fee.]

Pickuply does not currently collect taxes on items you buy from a seller or store. Except where the law provides otherwise, those taxes are between you and that seller or store.

### 9. Payment authorization

Payments are processed by Stripe. You currently pay by card. You must be authorized to use the card you provide. Pickuply does not store your full card number.

Nothing is held on your card until a Driver is assigned and you complete checkout. After a Driver is assigned, you have until the deadline shown on your request to confirm the booking. If you do not, the Driver is released, nothing is charged, and your request reopens with any offers that are still available.

When you confirm, you authorize a temporary hold on your card for the booking total. The hold reduces your available credit or funds but is not yet a charge. The Driver cannot start the job until the hold is in place.

[Counsel to confirm whether Pickuply should be appointed as the Driver's limited payment collection agent, so that your payment to Pickuply satisfies your obligation to the Driver.]

### 10. When your card is charged

After the Driver marks the job delivered, or the junk removed, you can review the proof photos and confirm completion or report a problem.

We charge the booking total when you confirm completion. If you neither confirm nor report a problem within the review period, currently 24 hours after the job is marked complete, the job is completed automatically and your card is charged.

Card holds expire after a limited time. If a hold expires before we charge it, we do not start a new charge automatically. [Counsel to decide whether and how Pickuply may ask for payment for a completed job after a hold expires.]

### 11. Pickup and delivery

The Driver takes a photo at pickup and then continues to the drop-off without waiting for your approval. If the item does not look right, message the Driver in the app or report a problem right away.

For deliveries, the Driver records arrival at the drop-off and takes a delivery photo. For junk removal, the Driver takes a photo when the work is done. Pickuply does not currently provide live tracking of the Driver's location.

If no one is available to receive a delivery, the Driver may report that to Pickuply after waiting for the required period, currently 15 minutes. Pickuply support will then help decide what happens next. [Owner and counsel to set the rule for items that cannot be delivered, including return, storage, and any cost.]

### 12. Changes to a booking and replacement drivers

To change the time or details of a confirmed booking, contact Pickuply support.

If your Driver cannot complete the job, Pickuply may arrange a replacement Driver before the job starts. If the new total is the same or lower, we may use your existing card hold and will charge only the new total. We will notify you of the replacement.

If the replacement costs more, we need your approval of the higher total first. With your approval, we may increase your existing hold or ask you to authorize a new hold through checkout. The replacement Driver is assigned only after the higher amount is authorized. If a new hold replaces the old one, we release the old hold, and both may appear on your statement for a short time. If the increase is not completed, your original hold stays in place.

[Counsel to confirm whether a same-price or lower-price replacement also needs the customer's prior consent.]

### 13. Cancellations

You can currently cancel in the app after a Driver is assigned and before the Driver starts the trip. To cancel at any other time before completion, contact Pickuply support.

Pickuply does not currently charge a cancellation fee, a no-show fee, or a fee when an item is rejected. Under this current practice, when a booking is cancelled before your card is charged, we release the hold. Your bank may take several days to remove the pending hold from your account.

Pickuply may introduce or change cancellation, waiting, no-show, or similar fees in the future, where the law allows. Any such fee, including its amount and when it applies, will be disclosed before you confirm the booking it applies to. A fee introduced later does not apply to a booking you already confirmed.

If a Driver cancels or does not arrive, contact Pickuply support. We may help arrange a replacement Driver or cancel the booking and release the hold.

A job that has been marked complete cannot be cancelled. Use the problem report process instead. [Owner and counsel to decide whether cancelling after the Driver has started, or while holding your items, should remain free, and what notice is required before any fee is introduced.]

### 14. Refunds

A charge that has been collected is not currently refunded automatically. Pickuply reviews each request and may issue a full or partial refund. Approved refunds go back to the original card and cannot exceed the amount charged. Your bank controls how long a refund takes to appear.

[Counsel and owner to state when the Service fee is refunded or kept on full and partial refunds, for example refunding it in full when the Driver or Pickuply is at fault. See the separate service fee refund proposal.]

Nothing in this section limits any refund or other right you have under applicable law.

### 15. Problem reports, damage, and payment disputes

You can currently report a problem in the app from the time a Driver is assigned until seven days after the job is completed. Reports of damage must currently be made in the app within 48 hours after delivery. Include photos and a description. If the in-app window has closed, you can still contact Pickuply support.

A report pauses the job and holds any charge that has not been collected. It does not reverse a charge that was already collected. Pickuply reviews the report and the available evidence, and may take no action, issue a refund, or act on the Driver's account.

These Terms do not currently promise payment for loss or damage, and Pickuply does not currently provide insurance for your items. [Counsel and owner to decide whether to offer a damage reimbursement program, its limit (the product plan mentions up to $250 per job), its exclusions, and whether such a program would be regulated as insurance.]

The in-app reporting windows do not shorten any longer period that applicable law gives you to make a claim. [Counsel to confirm.]

We ask that you contact us first so we can try to help. You keep any right you have to dispute a charge with your card issuer. While a card dispute is open, we may share booking records, photos, and messages with the payment processor and card issuer to respond.

### 16. Optional tips

Tips are optional. Currently, after you confirm completion and the booking payment is collected, you may leave one tip for your Driver within seven days of confirming, and a tip can be from $1 to $200.

A tip is a separate payment that is charged right away. It is not part of the booking total. The Driver receives 100% of the tip. Pickuply takes no commission and currently adds no Service fee to a tip.

If you made a mistake with a tip, contact Pickuply support. Pickuply may refund a tip in whole or in part.

### 17. Prohibited items

You may not use Pickuply to move or dispose of: hazardous materials; chemicals; propane tanks; paint or solvents for disposal; weapons; drugs; cash; live animals; people; phones or other small high-value electronics; jewelry; stolen property; or anything illegal to possess, transport, or dispose of.

A jurisdiction supplement may add restrictions. Pickuply or a Driver may decline items that are unsafe, unlawful, or unsuitable for the service.

### 18. Conduct, messages, and reviews

Treat Drivers and Pickuply staff with respect. Harassment, threats, discrimination, and unsafe behavior are not allowed. Do not arrange payment outside the Platform, misuse the Platform, or interfere with its operation.

Before a Driver is assigned, Drivers can see the general area, job details, your item description and instructions, and request photos. Keep personal and contact information out of those. After assignment, the assigned Driver receives your name, the addresses, and your access notes.

Use in-app messages to communicate with your Driver. The conversation closes when the job is completed or cancelled. Pickuply may hide contact details, block messages about outside payment, and review or remove messages for support, safety, and enforcement.

After a completed job, you and the Driver may each leave one review. Reviews must be honest. Pickuply may hide a review that breaks these Terms or the law, but will not penalize you for an honest review.

### 19. Account and communications

You sign in with a code sent to your mobile number. Keep that code private and tell us if you think someone else has used your account.

We send service notices in the app and, depending on your settings, by email or push notification. Optional text messages are sent only if you separately agree to them. Agreeing is not a condition of using Pickuply. Message frequency varies, and message and data rates may apply. Reply STOP to opt out of texts. Reply START or UNSTOP to opt back in. Reply HELP for help. Opting out stops texts in every market and does not affect in-app messages, email, or an active delivery.

### 20. Suspension and closing your account

Pickuply may suspend your account for a set period or indefinitely for fraud, a safety concern, a violation of these Terms or the law, or misuse of the Platform. While suspended, you cannot create or book new requests. You can still sign in and contact support.

You can ask to delete your account in the app. Deletion takes effect after a waiting period, currently 14 days, during which you can cancel it. Deletion waits while a job, payment, refund, or dispute is still open. We keep some records afterward as described in the Privacy Policy and as the law requires.

### 21. Disclaimers and limitation of liability

[Counsel option, disclaimers: (A) provide the Platform "as is" and "as available" to the extent the law allows; (B) a narrower disclaimer; or (C) no disclaimer.]

[Counsel option, limitation of liability: (A) cap Pickuply's liability at the greater of the amount paid for the booking or a fixed amount; (B) cap at amounts paid over a set period; or (C) no cap. Counsel to decide on excluded damages and on carve-outs for liability that cannot be limited.]

[Counsel option, indemnity: (A) customer indemnity for third-party claims caused by the customer's breach or items; or (B) no indemnity.]

### 22. Resolving disputes with Pickuply

Please contact us first at info@pickuplyapp.com so we can try to resolve the issue. [Counsel to decide whether to require a written notice and an informal resolution period.]

[Counsel option, forum: (A) binding individual arbitration, with the provider, rules, location, fees, small-claims exception, and opt-out to be set by counsel; (B) courts in a named venue; or (C) no forum clause.]

[Counsel option, class actions: (A) a class and representative action waiver; or (B) no waiver.]

[Counsel option, governing law: (A) the law of one named state; (B) the law of the state where the service was performed or where the customer lives; or (C) no governing-law clause.]

### 23. Local law and jurisdiction supplements

These Terms apply subject to the federal, state, and local laws where you live and where the service is performed. Nothing in these Terms takes away a right that cannot be waived under those laws.

Pickuply may publish a jurisdiction supplement for a particular state, city, or other area. A supplement identifies where it applies and when it takes effect, and may cover available services, required licenses or disclosures, pricing and taxes, claims procedures, cancellation rights, and other local requirements.

If a supplement applies to your booking and conflicts with these general Terms, the supplement controls for that booking. [Counsel to confirm whether the pickup location, the drop-off location, or the customer's residence decides which supplement applies.]

### 24. Changes and general terms

We may update these Terms. We will post the new version with its effective date. [Counsel to set the notice period and whether renewed acceptance is required for material changes.] Changes do not apply to a booking you confirmed before they took effect.

Where these Terms describe what Pickuply currently does, that describes our practice and may change for future bookings. Any new or changed charge will be disclosed before you commit to the booking it applies to.

[Counsel to add severability, entire agreement, assignment, waiver, and electronic-records clauses.]

### 25. Contact us

Email: info@pickuplyapp.com. You can also use Help in the app.

Mailing address: Pickuply, 1985 Chattahoochee Dr, Duluth, GA 30097.
