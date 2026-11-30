import { PendingButton } from "@/components/pending-button";
import { DriverPortrait } from "@/components/request/driver-portrait";
import { formatCents } from "@/lib/money";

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
  expires_at: string;
  viewed?: boolean;
  rating_avg?: number | null;
  review_count?: number | null;
  photoUrl?: string | null;
};

export function OfferCard({
  jobId,
  offer,
  action,
}: {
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
      <p>Offer {formatCents(offer.driver_earnings_cents + offer.platform_fee_cents)}</p>
      <p>Card processing fee {formatCents(offer.service_fee_cents)}</p>
      <p className="font-semibold">Total {formatCents(offer.customer_total_cents)}</p>
      {offer.outside_range ? <p>Outside your range</p> : null}
      {offer.reason ? <p>Reason: {offer.reason}</p> : null}
      <p>Expires {new Date(offer.expires_at).toLocaleString()}</p>
      <form action={action} className="mt-3">
        <input type="hidden" name="jobId" value={jobId} />
        <input type="hidden" name="offerId" value={offer.offer_id} />
        <PendingButton
          idle={`Choose ${offer.driver_first_name || "this driver"}`}
          pendingLabel="Saving"
          className="inline-flex min-h-12 items-center justify-center rounded-full bg-brand px-6 font-semibold text-white"
        />
      </form>
    </article>
  );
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
