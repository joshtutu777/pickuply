"use client";

import { useEffect, useRef, useState } from "react";
import { recordPaymentView, startCheckout } from "@/app/jobs/pay/actions";
import { pushConversion } from "@/components/analytics/analytics-root";
import { PaymentProtection } from "@/components/payments/payment-protection";
import { checkoutConversion } from "@/lib/analytics/tracking";
import { formatCents } from "@/lib/money";

const confirmed = new Set(["authorized", "paid", "captured"]);

export function PayPanel({
  jobId,
  driverPayCents,
  platformFeeCents,
  serviceFeeCents,
  totalCents,
  paymentStatus,
  minutesLeft,
  windowOpen,
  returning,
  needsEmail = false,
  isTest = false,
}: {
  jobId: string;
  driverPayCents: number;
  platformFeeCents: number;
  serviceFeeCents: number;
  totalCents: number;
  paymentStatus: string | null;
  minutesLeft: number;
  windowOpen: boolean;
  returning: boolean;
  needsEmail?: boolean;
  isTest?: boolean;
}) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const started = useRef(false);
  useEffect(() => {
    if (!windowOpen) return;
    void recordPaymentView(jobId);
  }, [jobId, windowOpen]);
  const offerCents = driverPayCents + platformFeeCents;
  const additionalCents = totalCents - offerCents - serviceFeeCents;
  const balanced = additionalCents >= 0 && offerCents + serviceFeeCents + additionalCents === totalCents;
  return (
    <section className="mt-3 w-full">
      <div className="grid gap-2 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
        <h2 className="text-lg font-semibold text-ink">Confirm Your Booking</h2>
        {balanced ? (
          <>
            <p>{"Selected driver's offer "}{formatCents(offerCents)}</p>
            <p>Card processing fee {formatCents(serviceFeeCents)}</p>
            <p className="text-muted">This processing fee is added to the offer. Pickuply does not add another service fee.</p>
            <p>{additionalCents === 0 ? "No additional charges" : `Additional charges ${formatCents(additionalCents)}`}</p>
          </>
        ) : null}
        <p className="font-semibold">Total {formatCents(totalCents)}</p>
        {confirmed.has(paymentStatus ?? "") ? (
          <p>Booking confirmed. {formatCents(totalCents)} is held on your card and charged only after delivery.</p>
        ) : windowOpen ? (
          <>
            <p>{minutesLeft} minutes left to pay. Your card is not held until checkout finishes.</p>
            {paymentStatus === "failed" ? <p>The card was declined. You can try again.</p> : null}
            {returning ? <p>Stripe is confirming the card. This page updates when the hold is approved.</p> : null}
            <p>Your card is authorized when Stripe confirms checkout, and charged after delivery.</p>
            <form
              className="grid gap-3"
              action={async (formData) => {
                if (started.current) return;
                started.current = true;
                setStarting(true);
                setError("");
                try {
                  const result = await startCheckout(formData);
                  if (!result?.ok || !result.url.startsWith("https://")) {
                    started.current = false;
                    setStarting(false);
                    setError(result && !result.ok ? result.message : "The card checkout could not be started. You can try again.");
                    return;
                  }
                  try {
                    const checkout = await checkoutConversion({
                      jobId,
                      attempt: result.attempt,
                      service: result.service,
                      totalCents: result.totalCents,
                      live: result.live,
                      isTest,
                      created: true,
                    });
                    if (checkout) pushConversion(checkout, checkout.eventId);
                  } finally {
                    window.location.assign(result.url);
                  }
                } catch (error) {
                  started.current = false;
                  setStarting(false);
                  throw error;
                }
              }}
            >
              <input type="hidden" name="jobId" value={jobId} />
              {needsEmail ? (
                <label className="block text-base font-semibold text-ink" htmlFor="bookingEmail">
                  Email address
                  <span className="mt-1 block text-sm font-normal text-muted">
                    Required to confirm this booking. You can skip it when you sign up.
                  </span>
                  <input
                    id="bookingEmail"
                    name="bookingEmail"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    required
                    maxLength={200}
                    className="mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4 text-base font-normal text-ink"
                  />
                </label>
              ) : null}
              <PaymentProtection place="checkout" />
              <button
                type="submit"
                disabled={starting}
                aria-busy={starting}
                className="inline-flex min-h-12 w-full items-center justify-center rounded-full bg-brand px-6 text-center font-semibold text-white disabled:opacity-70 sm:w-auto"
              >
                {starting ? "Opening secure checkout..." : "Continue to payment"}
              </button>
              {error ? <p role="alert" className="text-base text-danger">{error}</p> : null}
              <p className="mt-2 text-base text-muted">You won&apos;t be charged until your item is delivered</p>
            </form>
          </>
        ) : (
          <p>The payment window has closed.</p>
        )}
      </div>
    </section>
  );
}
