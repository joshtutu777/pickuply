import { bookingFunnel, type FunnelSnapshot } from "@/lib/jobs/booking-funnel";
import { formatUsWhen } from "@/lib/time/when";

export function BookingFunnel({ snapshot }: { snapshot: FunnelSnapshot | null }) {
  const steps = bookingFunnel(snapshot);
  return (
    <section className="mt-6" aria-label="Booking steps">
      <h2 className="text-lg font-semibold text-ink">Booking steps</h2>
      <ol className="mt-2 grid gap-1">
        {steps.map((step) => (
          <li key={step.id} className="text-base text-ink">
            {step.done ? "Done" : "Not yet"} · {step.label}
            {step.at ? ` · ${formatUsWhen(step.at)}` : ""}
          </li>
        ))}
      </ol>
    </section>
  );
}
