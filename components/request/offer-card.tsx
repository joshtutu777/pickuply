import type { ReactNode } from "react";
import { PendingButton } from "@/components/pending-button";
import { DriverPortrait } from "@/components/request/driver-portrait";
import { formatCents } from "@/lib/money";
import { formatLocalWhen } from "@/lib/time/when";

export type OfferSummary = {
  offer_id: string;
  driver_first_name: string;
  vehicle_label: string;
  jobs_completed: number;
  reason: string | null;
  outside_range: boolean;
  customer_total_cents: number;
  driver_earnings_cents: number;
  platform_fee_cents: number;
  service_fee_cents: number;
  expires_at: string | null;
  viewed?: boolean;
  rating_avg?: number | null;
  review_count?: number | null;
  photoUrl?: string | null;
};

export function OfferCard({
  jobId,
  offer,
  action,
  timeZone,
}: {
  timeZone?: string;
  jobId: string;
  offer: OfferSummary;
  action: (formData: FormData) => void | Promise<void>;
}) {
  const isNew = !offer.viewed;
  return (
    <article
      data-offer-id={offer.offer_id}
      className={`rounded-3xl bg-paper-raised p-4 ring-1 ${isNew ? "ring-2 ring-brand" : "ring-line"}`}
    >
      <div className="flex items-center gap-3">
        <DriverPortrait name={offer.driver_first_name || "Driver"} photoUrl={offer.photoUrl} />
        <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
          <p className="min-w-0 text-lg font-semibold text-ink">
            {offer.driver_first_name} — {driverReputation(offer)}
          </p>
          {isNew ? <p className="shrink-0 text-sm font-semibold text-brand">New</p> : null}
        </div>
      </div>
      <p>{offer.vehicle_label || "Vehicle"}</p>
      <p className="font-semibold">Total {formatCents(offer.customer_total_cents)}</p>
      {offer.service_fee_cents > 0 ? <p>Includes {formatCents(offer.service_fee_cents)} card processing</p> : null}
      {offer.outside_range ? <p>Outside your range</p> : null}
      {offer.reason ? <p>Reason: {offer.reason}</p> : null}
      {offerExpires(offer.expires_at, timeZone)}
      <form action={action} className="mt-3">
        <input type="hidden" name="jobId" value={jobId} />
        <input type="hidden" name="offerId" value={offer.offer_id} />
        <PendingButton
          idle="Select & continue to payment"
          pendingLabel="Opening secure checkout"
          className="inline-flex min-h-12 w-full items-center justify-center rounded-full bg-brand px-6 text-center font-semibold text-white"
        />
      </form>
    </article>
  );
}

function offerExpires(value: string | null, timeZone?: string): ReactNode {
  if (!value) return null;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  return <p>Expires {formatLocalWhen(value, timeZone)}</p>;
}

function driverReputation(offer: OfferSummary): string {
  const trips = offer.jobs_completed ?? 0;
  const reviews = offer.review_count ?? 0;
  if (reviews > 0 && offer.rating_avg != null) {
    return `★ ${Number(offer.rating_avg).toFixed(1)} (${reviews} reviews) · ${trips} completed trips`;
  }
  if (trips === 0) return "New driver · No reviews yet";
  return `${trips} completed trips · No reviews yet`;
}
