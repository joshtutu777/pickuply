import { itemSizes, services } from "@/lib/constants";
import { formatCents } from "@/lib/money";
import { listingDescription, redactListingText } from "@/lib/driver/listing-text";

export { listingDescription, redactListingText };

/** A quote collects offers. A payout stored on the request does not turn it into a claim. */
export function showsDirectClaim(pricingMethod: string, driverPayCents: number | null): boolean {
  if (pricingMethod === "quote") return false;
  return driverPayCents != null && pricingMethod === "claim";
}

export const detailsButtonLabel = "View Details & Send Offer";
export const sentOfferButtonLabel = "View Request Details";
export const unavailableJobTitle = "This request is no longer available";
export const offerFieldLabel = "Your Offer ($)";
export const offerButtonLabel = "Submit Offer";

/** Exact address and contact details stay hidden until the driver is assigned. */
export const contactAfterAssignment =
  "Exact addresses and customer contact details are available after assignment.";

const vehicles: Record<string, string> = {
  pickup: "Pickup",
  van: "Van",
  suv: "SUV",
  car: "Car",
  box_truck: "Box truck",
  trailer: "Trailer",
};

const windows: Record<string, string> = {
  morning: "Morning",
  afternoon: "Afternoon",
  evening: "Evening",
};

export function jobTypeLabel(service: string): string {
  return services.find((item) => item.id === service)?.name ?? "Request";
}

export function itemSummary(pieces: number | null, size: string | null): string {
  const count = pieces == null ? "Quantity not listed" : pieces === 1 ? "1 piece" : `${pieces} pieces`;
  const named = size?.trim().replaceAll("_", " ") ?? "";
  return named ? `${count} · ${named}` : count;
}

export function placeLabel(area: string | null, kind: "pickup" | "dropoff"): string {
  const named = area?.trim();
  if (named) return named;
  return kind === "dropoff" ? "No drop-off" : "Pickup area not listed";
}

export function tripDistanceLabel(miles: number | null): string {
  const value = miles == null ? null : Number(miles);
  if (value == null || !Number.isFinite(value) || value <= 0) return "Trip distance not listed";
  return `${value} mi trip`;
}

export function fromYouLabel(miles: number | null): string {
  const value = miles == null ? null : Number(miles);
  if (value == null || !Number.isFinite(value)) return "Distance from you not listed";
  return `About ${Math.round(value)} mi from you`;
}

export function vehicleNeedLabel(vehicle: string | null): string {
  if (!vehicle) return "Any vehicle";
  return vehicles[vehicle] ?? vehicle.replaceAll("_", " ");
}

export function peopleLabel(helpLoading: boolean): string {
  return helpLoading ? "2 people" : "1 person";
}

export function stairsLabel(stairsPickup: number, stairsDropoff: number | null): string {
  const drop = stairsDropoff ?? 0;
  if (stairsPickup === 0 && drop === 0) return "No stairs reported";
  if (stairsDropoff == null) return `${stairsPickup} flight${stairsPickup === 1 ? "" : "s"} at pickup`;
  return `${stairsPickup} at pickup, ${stairsDropoff} at drop-off`;
}

export function helperNeedLabel(helpLoading: boolean, stairsPickup: number, stairsDropoff: number | null): string {
  const people = helpLoading ? "Helper needed" : "No helper needed";
  return `${people} · ${stairsLabel(stairsPickup, stairsDropoff)}`;
}

export function routeLabel(pickup: string | null, dropoff: string | null): string {
  const from = placeLabel(pickup, "pickup");
  const to = dropoff ? placeLabel(dropoff, "dropoff") : "No drop-off";
  return `${from} to ${to}`;
}

export function pickupTimeLabel(date: string, window: string | null): string {
  const when = date === "asap" ? "As soon as possible" : date;
  if (!window) return when;
  return `${when} · ${windows[window] ?? window.replaceAll("_", " ")}`;
}

export function sizeLabel(size: string | null | undefined): string {
  const named = size?.trim() ?? "";
  if (!named) return "Size not listed";
  return itemSizes.find((item) => item.id === named)?.label ?? named.replaceAll("_", " ");
}

export type StructuredItem = {
  type: string;
  quantity: string;
  quantityListed: boolean;
  size: string;
  sizeListed: boolean;
  handling: string;
};

/** One line. A missing quantity or size is the whole line, so the label is not repeated. */
export function factText(label: string, value: string, listed: boolean): string {
  return listed ? `${label} ${value}` : value;
}

/** Structured item facts plus the sanitized description are safe before assignment. */
export function structuredItemFacts(input: {
  service: string;
  pieces: number | null;
  size: string | null;
  helpLoading: boolean;
  stairsPickup: number;
  stairsDropoff: number | null;
  elevator: boolean;
}): StructuredItem {
  const handling = [
    peopleLabel(input.helpLoading),
    stairsLabel(input.stairsPickup, input.stairsDropoff),
    input.elevator ? "Elevator available" : "No elevator reported",
  ].join(" · ");
  const quantityListed = input.pieces != null;
  const sizeListed = Boolean(input.size?.trim());
  return {
    type: jobTypeLabel(input.service),
    quantity: quantityListed ? (input.pieces === 1 ? "1 piece" : `${input.pieces} pieces`) : "Quantity not listed",
    quantityListed,
    size: sizeListed ? sizeLabel(input.size) : "Size not listed",
    sizeListed,
    handling,
  };
}

export function itemPhotoLabel(count: number): string | null {
  return count > 0 ? null : "No item photos";
}

export type StoredOffer = {
  jobId: string;
  status: string;
  driverAmountCents: number;
  platformFeeCents: number;
  createdAt: string;
};

export function offerAmountCents(driverAmountCents: number, platformFeeCents: number): number {
  return driverAmountCents + platformFeeCents;
}

export function latestOfferByJob(offers: StoredOffer[]): Map<string, StoredOffer> {
  const chosen = new Map<string, StoredOffer>();
  for (const offer of offers) {
    const current = chosen.get(offer.jobId);
    if (!current || offer.createdAt > current.createdAt) chosen.set(offer.jobId, offer);
  }
  return chosen;
}

export function offerStatusLabel(status: string): string | null {
  if (status === "active") return "Offer Sent";
  if (status === "chosen") return "Offer Chosen";
  if (status === "expired") return "Offer Expired";
  if (status === "withdrawn") return "Offer Withdrawn";
  if (status === "declined") return "Offer Declined";
  return null;
}

export function offerCardLine(status: string, amountCents: number): string | null {
  const label = offerStatusLabel(status);
  if (!label || !Number.isSafeInteger(amountCents)) return null;
  return `${label} — ${formatCents(amountCents)}`;
}

export function cardButtonLabel(hasOffer: boolean): string {
  return hasOffer ? sentOfferButtonLabel : detailsButtonLabel;
}

/** The form needs an amount before review. The database still enforces the service minimum. */
export function offerDraftReady(cents: number): boolean {
  return Number.isSafeInteger(cents) && cents > 0;
}

/** The alerts badge. Ten or more unread notifications show as 9+. Zero shows nothing. */
export function notificationBadge(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  const whole = Math.floor(count);
  return whole > 9 ? "9+" : String(whole);
}
