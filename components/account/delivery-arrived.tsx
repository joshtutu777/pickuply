import { confirmDelivery } from "@/app/jobs/actions";
import { PendingButton } from "@/components/pending-button";
import { ReportToggle } from "@/components/request/report-toggle";
import { formatUsWhen } from "@/lib/time/when";

export function DeliveryArrivedCard({
  jobId,
  serviceName,
  detail,
  deliveredAt,
  timeZone,
  driverFirstName,
  driverPhotoUrl,
  dropoffPhotoUrl,
}: {
  jobId: string;
  serviceName: string;
  detail: string;
  deliveredAt: string;
  timeZone?: string;
  driverFirstName: string | null;
  driverPhotoUrl: string | null;
  dropoffPhotoUrl: string | null;
}) {
  const driver = driverFirstName?.trim() || "Your driver";
  return (
    <article className="rounded-3xl bg-brand-soft p-4 ring-2 ring-brand" aria-label={`Confirm delivery for ${serviceName}`}>
      <p className="text-sm font-semibold tracking-wide text-brand uppercase">Action required</p>
      <h2 className="mt-1 font-display text-3xl font-semibold text-ink">Your delivery has arrived!</h2>
      <p className="mt-2 text-base text-ink">Your driver has completed your delivery. Please confirm that you received your items.</p>
      <div className="mt-3 flex items-center gap-3">
        {driverPhotoUrl ? (
          <img src={driverPhotoUrl} alt="" className="h-14 w-14 rounded-full object-cover" />
        ) : (
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-paper text-lg font-semibold text-ink" aria-hidden>
            {driver.slice(0, 1)}
          </span>
        )}
        <p className="text-lg font-semibold text-ink">{driver}</p>
      </div>
      <p className="mt-3 text-base font-semibold text-ink">{serviceName}</p>
      <p className="text-base text-ink">{detail}</p>
      <p className="mt-1 text-sm text-muted">Delivered {formatUsWhen(deliveredAt, timeZone)}</p>
      {dropoffPhotoUrl ? (
        <img src={dropoffPhotoUrl} alt="Drop-off photo" className="mt-3 w-full rounded-2xl object-cover" />
      ) : (
        <p className="mt-3 text-base text-ink">The drop-off photo is not available yet.</p>
      )}
      <form action={confirmDelivery} className="mt-4">
        <input type="hidden" name="jobId" value={jobId} />
        <PendingButton
          idle="Confirm Delivery"
          pendingLabel="Saving"
          className="inline-flex min-h-14 w-full items-center justify-center rounded-full bg-brand px-6 text-lg font-semibold text-white"
        />
      </form>
      <p className="mt-2 text-sm text-ink">Confirming delivery completes the booking and charges the previously authorized payment.</p>
      <div className="mt-3">
        <ReportToggle jobId={jobId} label="Report an Issue" />
      </div>
    </article>
  );
}
