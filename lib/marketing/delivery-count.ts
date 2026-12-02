/**
 * The public total starts at deliveries already finished outside Pickuply,
 * plus the genuine platform deliveries that were complete when this count
 * was set. Those platform deliveries are not added a second time.
 * A later genuine completion raises the number. Test bookings, cancelled
 * requests, and anything that is not a captured completion stay out.
 */
export const verifiedDeliveryBaseline = 120;

/**
 * Captures at or before this instant are already inside the baseline.
 * The stored capture time includes microseconds, so the cutoff keeps them.
 */
export const deliveriesCountedThrough = "2026-12-02T01:39:07.398996Z";

/** One database read is reused for this long. The homepage does not query on every visit. */
export const deliveryCountCacheSeconds = 15 * 60;

export type DeliveryCountRow = {
  status: string;
  isTest: boolean;
  paymentStatus: string;
  capturedAt: string | null;
};

export function countsAsNewDelivery(
  row: DeliveryCountRow,
  countedThrough = deliveriesCountedThrough,
): boolean {
  if (row.isTest) return false;
  if (row.status !== "completed") return false;
  if (row.paymentStatus !== "captured") return false;
  if (!row.capturedAt) return false;
  const captured = Date.parse(row.capturedAt);
  const cutoff = Date.parse(countedThrough);
  return Number.isFinite(captured) && Number.isFinite(cutoff) && captured > cutoff;
}

export function deliveryTotal(newDeliveries: number, baseline = verifiedDeliveryBaseline): number {
  const extra = Number.isInteger(newDeliveries) && newDeliveries > 0 ? newDeliveries : 0;
  return baseline + extra;
}

export function deliveryCountLabel(total: number): string {
  return `${total}+`;
}
