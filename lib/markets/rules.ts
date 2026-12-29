export type Market = {
  id: string;
  slug: string;
  name: string;
  state_code: string;
  timezone: string;
  timezone_label: string;
  recruitment_open: boolean;
  requests_open: boolean;
  paid_bookings_open: boolean;
  legacy_operating: boolean;
  places_south: number;
  places_west: number;
  places_north: number;
  places_east: number;
};

export const marketColumns =
  "id, slug, name, state_code, timezone, timezone_label, recruitment_open, requests_open, paid_bookings_open, legacy_operating, places_south, places_west, places_north, places_east";

export type PlacePurpose = "requests" | "recruitment";

export type PlaceBox = {
  low: { latitude: number; longitude: number };
  high: { latitude: number; longitude: number };
};

export const georgiaBox: PlaceBox = {
  low: { latitude: 30.3556, longitude: -85.6052 },
  high: { latitude: 35.0008, longitude: -80.8408 },
};

export function placePurpose(value: string | null): PlacePurpose {
  return value === "recruitment" ? "recruitment" : "requests";
}

/** Markets an address search may offer. Georgia stays searchable, as it was before markets. */
export function searchableMarkets(markets: Market[], purpose: PlacePurpose): Market[] {
  return markets.filter(
    (market) => market.legacy_operating || (purpose === "recruitment" ? market.recruitment_open : market.requests_open),
  );
}

export function hasOtherMarket(markets: Market[]): boolean {
  return markets.some((market) => !market.legacy_operating);
}

/** One box per market, so a search never spans the states in between. */
export function placeBoxes(markets: Market[]): PlaceBox[] {
  if (markets.length === 0) return [georgiaBox];
  return markets.map((market) => ({
    low: { latitude: market.places_south, longitude: market.places_west },
    high: { latitude: market.places_north, longitude: market.places_east },
  }));
}

/** Takes turns between markets so one market cannot fill the whole list. */
export function interleave<T>(lists: T[][], limit = 8): T[] {
  const merged: T[] = [];
  const longest = Math.max(0, ...lists.map((list) => list.length));
  for (let index = 0; index < longest && merged.length < limit; index += 1) {
    for (const list of lists) {
      if (index < list.length && merged.length < limit) merged.push(list[index]);
    }
  }
  return merged;
}

/** Only states with a searchable market are accepted. A missing state is treated as Georgia, as before. */
export function acceptedState(state: string, markets: Market[]): string | null {
  const code = state || "GA";
  if (code === "GA") return code;
  return markets.some((market) => market.state_code === code) ? code : null;
}

export function unsupportedPlaceMessage(purpose: PlacePurpose): string {
  return purpose === "recruitment"
    ? "Pickuply is not recruiting drivers in that area yet."
    : "Pickuply does not serve that ZIP code.";
}

const stateNames: Record<string, string> = { GA: "Georgia", TX: "Texas" };

export function stateName(code: string): string {
  return stateNames[code] ?? code;
}

export function areaZip(area: unknown): string | null {
  return typeof area === "string" ? (area.match(/(\d{5})\s*$/)?.[1] ?? null) : null;
}

export const MARKET_BOOKINGS_PAUSED = "New bookings are paused in this area.";

const requestMessages = [
  "Enter a pickup ZIP code so we can find your service area.",
  "Enter a drop-off ZIP code so we can check your service area.",
  "Pickuply does not serve that ZIP code.",
  "Pickuply is not taking requests in that area yet.",
  "Pickup and drop-off must be in the same service area.",
];

/** The customer-facing text for a market refusal from the database. */
export function marketRequestError(message: string): string | null {
  if (message.includes("the market does not match the pickup ZIP")) {
    return "The pickup address and pickup ZIP are in different areas. Check both and try again.";
  }
  return requestMessages.find((known) => message.includes(known)) ?? null;
}

export type ZipMarket = { id: string; legacy_operating: boolean; requests_open: boolean };

/** Same rules the database enforces when a job is created. */
export function requestMarketProblem(input: {
  pickupZip: string | null;
  pickup: ZipMarket | null;
  needsDropoff: boolean;
  dropoffZip: string | null;
  dropoff: ZipMarket | null;
  onlyGeorgia: boolean;
}): string | null {
  const unsupported = input.onlyGeorgia ? "Pickuply currently serves Georgia ZIP codes only." : requestMessages[2];
  if (!input.pickupZip) return requestMessages[0];
  if (!input.pickup) return unsupported;
  if (!input.pickup.requests_open) return requestMessages[3];
  if (!input.needsDropoff) return null;
  if (!input.dropoffZip) return requestMessages[1];
  if (!input.dropoff) return unsupported;
  if (input.dropoff.id !== input.pickup.id) return requestMessages[4];
  return null;
}

export function membershipLabel(status: string): string {
  const labels: Record<string, string> = {
    follows_account: "Follows account status",
    pending: "Waiting for review",
    approved: "Approved",
    paused: "Paused",
    removed: "Removed",
  };
  return labels[status] ?? status;
}
