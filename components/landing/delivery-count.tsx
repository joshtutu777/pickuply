import { deliveryCountLabel } from "@/lib/marketing/delivery-count";

export function DeliveryCount({ total }: { total: number }) {
  const label = deliveryCountLabel(total);
  return (
    <p className="flex min-w-0 items-center gap-2.5 text-left text-[22px] leading-snug font-bold text-[#17573E] sm:text-[24px]">
      <TruckMark />
      <span className="min-w-0">{label} Deliveries Completed</span>
    </p>
  );
}

function TruckMark() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden="true">
      <path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2" />
      <path d="M15 18H9" />
      <path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14" />
      <circle cx="17" cy="18" r="2" />
      <circle cx="7" cy="18" r="2" />
    </svg>
  );
}
