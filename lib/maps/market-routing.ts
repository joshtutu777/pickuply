import { interleave, placeBoxes, stateName, type Market, type PlaceBox } from "../markets/rules";
import type { PlaceSuggestion } from "./address";

/**
 * Chooses which market boxes to search when more than one market is open.
 * Every Google call keeps one market's hard rectangle. Hints only skip calls.
 */

export type SearchResult = { suggestions: PlaceSuggestion[] | null; paused: boolean };

export type RoutingReason = "zip" | "state" | "hint" | "city" | "ambiguous";

export type RoutingPlan = { markets: Market[]; reason: RoutingReason };

/** Maps a ZIP to the id of the searchable market that owns it. */
export type ZipOwners = Record<string, string>;

/**
 * Distinctive city names by market slug. The full city list is not used because many
 * names are also streets or towns elsewhere (Preston, Mansfield, Red Oak, Arlington).
 * A name listed for two markets, such as Dallas, stays ambiguous.
 */
const knownCities: Record<string, string[]> = {
  georgia: [
    "dallas", "carrollton",
    "atlanta", "duluth", "alpharetta", "marietta", "roswell", "kennesaw", "lawrenceville", "norcross",
    "peachtree city", "peachtree corners", "sandy springs", "johns creek", "brookhaven", "dunwoody",
    "stone mountain", "smyrna", "suwanee", "snellville", "conyers", "douglasville", "mcdonough",
    "stockbridge", "austell", "mableton", "acworth", "powder springs", "lilburn", "dacula",
    "savannah", "augusta", "macon", "warner robins", "valdosta",
  ],
  "dallas-fort-worth": [
    "dallas", "carrollton",
    "irving", "garland", "mesquite", "grand prairie", "richardson", "duncanville", "rowlett",
    "sachse", "coppell", "seagoville", "balch springs", "cedar hill",
  ],
};

/** Three-digit ZIP prefixes, used only for a ZIP that no searchable market owns. */
const zipPrefixes: Record<string, [number, number][]> = {
  GA: [[300, 319], [398, 399]],
  TX: [[750, 799], [885, 885]],
};

function citiesOf(market: Market): string[] | undefined {
  return Object.prototype.hasOwnProperty.call(knownCities, market.slug) ? knownCities[market.slug] : undefined;
}

function words(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function endsWithWords(value: string, ending: string): boolean {
  return value === ending || value.endsWith(` ${ending}`);
}

/** True when something other than a house number comes before the hint. */
function hasStreetBefore(before: string): boolean {
  return /[a-z]/.test(before);
}

export function parseHintZip(value: string | null | undefined): string | null {
  const zip = value?.trim() ?? "";
  return /^\d{5}$/.test(zip) ? zip : null;
}

function withoutCountry(query: string): string {
  return query.trim().replace(/[\s,]+(usa|us|united states)\.?$/i, "").replace(/[\s,.]+$/, "");
}

/** A ZIP at the end of an address. A leading number is a house number. */
export function queryZip(query: string): string | null {
  const match = withoutCountry(query).match(/^(.*[a-z].*?)[\s,]+(\d{5})(?:-\d{4})?$/i);
  return match ? match[2] : null;
}

function withoutZip(query: string): string {
  const trimmed = withoutCountry(query);
  return queryZip(query) ? trimmed.replace(/[\s,]+\d{5}(?:-\d{4})?$/, "") : trimmed;
}

/** The longest known city at the end of the text. */
function trailingCity(value: string, markets: Market[]): string | null {
  let best: string | null = null;
  for (const market of markets) {
    for (const city of citiesOf(market) ?? []) {
      if (endsWithWords(value, city) && city.length > (best?.length ?? 0)) best = city;
    }
  }
  return best;
}

function queryState(query: string, markets: Market[]): string | null {
  const address = withoutZip(query);
  const value = words(address);
  const settled = queryZip(query) != null;
  for (const code of new Set(markets.map((market) => market.state_code))) {
    const short = code.toLowerCase();
    const long = words(stateName(code));
    for (const name of new Set([short, long])) {
      if (!endsWithWords(value, name)) continue;
      const before = value.slice(0, value.length - name.length).trim();
      // "123 Georgia" is more likely the start of a street name.
      if (!hasStreetBefore(before)) continue;
      if (name === short && !settled && !new RegExp(`,\\s*${short}$`, "i").test(address)) {
        // "200 Main St ga" may be the start of "garland".
        const couldBeCity = markets.some(
          (market) => market.state_code !== code && (citiesOf(market) ?? []).some((city) => city.startsWith(short)),
        );
        const city = trailingCity(before, markets.filter((market) => market.state_code === code));
        if (couldBeCity && !city) continue;
      }
      return code;
    }
  }
  return null;
}

function marketsForZip(zip: string, markets: Market[], owners: ZipOwners): Market[] {
  const owned = markets.filter((market) => market.id === owners[zip]);
  if (owned.length > 0) return owned;
  const prefix = Number(zip.slice(0, 3));
  return markets.filter((market) =>
    (zipPrefixes[market.state_code] ?? []).some(([low, high]) => prefix >= low && prefix <= high),
  );
}

/** ZIPs the caller should look up in market_zips before planning. */
export function zipsToLookUp(query: string, hint: string | null | undefined): string[] {
  return [...new Set([queryZip(query), parseHintZip(hint)].filter((zip): zip is string => zip != null))];
}

/**
 * Order: a ZIP or state typed in the search, then the caller's hint ZIP, then a known city.
 * Only markets passed in can be chosen. Anything unclear searches every market.
 */
export function planMarketSearch(
  query: string,
  markets: Market[],
  owners: ZipOwners = {},
  hint?: string | null,
): RoutingPlan {
  const all: RoutingPlan = { markets, reason: "ambiguous" };
  if (markets.length < 2) return all;
  const narrow = (chosen: Market[], reason: RoutingReason): RoutingPlan =>
    chosen.length > 0 && chosen.length < markets.length ? { markets: chosen, reason } : all;

  const zip = queryZip(query);
  const state = queryState(query, markets);
  const byZip = zip ? marketsForZip(zip, markets, owners) : [];
  const byState = state ? markets.filter((market) => market.state_code === state) : [];
  if (byZip.length > 0 && byState.length > 0) {
    return narrow(byZip.filter((market) => byState.includes(market)), "zip");
  }
  if (byZip.length > 0) return narrow(byZip, "zip");
  if (byState.length > 0) return narrow(byState, "state");

  const hintZip = parseHintZip(hint);
  const hinted = hintZip ? markets.filter((market) => market.id === owners[hintZip]) : [];
  if (hinted.length > 0) return narrow(hinted, "hint");

  // Without a city list for every market, a shared name could go unnoticed.
  if (markets.some((market) => !citiesOf(market))) return all;
  const value = words(withoutZip(query));
  const city = trailingCity(value, markets);
  if (!city) return all;
  const before = value.slice(0, value.length - city.length).trim();
  if (before && !hasStreetBefore(before)) return all;
  return narrow(markets.filter((market) => citiesOf(market)?.includes(city)), "city");
}

/**
 * Searches the planned markets. When a hint or city guess finds nothing, the other
 * markets are searched too. A failed or paused call is not retried elsewhere.
 */
export async function searchMarkets(
  plan: RoutingPlan,
  markets: Market[],
  search: (box: PlaceBox) => Promise<SearchResult>,
): Promise<{ suggestions: PlaceSuggestion[]; paused: boolean }> {
  const run = (chosen: Market[]) => Promise.all(placeBoxes(chosen).map((box) => search(box)));
  let results = await run(plan.markets);
  const guessed = plan.reason === "hint" || plan.reason === "city";
  if (guessed && results.every((result) => !result.paused && result.suggestions?.length === 0)) {
    results = await run(markets.filter((market) => !plan.markets.includes(market)));
  }
  const lists = results.map((result) => result.suggestions ?? []);
  return {
    suggestions: lists.length === 1 ? lists[0] : interleave(lists),
    paused: results.some((result) => result.paused),
  };
}
