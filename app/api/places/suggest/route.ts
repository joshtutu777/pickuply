import { connection } from "next/server";
import { NextResponse } from "next/server";
import type { PlaceSuggestion } from "@/lib/maps/address";
import { isAutocompleteSession, normalizeAutocompleteQuery, shouldSearchAutocomplete } from "@/lib/maps/autocomplete";
import { googleSuggestions } from "@/lib/maps/google-places";
import { googlePlacesPaused } from "@/lib/maps/google-quota";
import { planMarketSearch, searchMarkets, zipsToLookUp, type ZipOwners } from "@/lib/maps/market-routing";
import { logPlacesFailure, placesFailure } from "@/lib/maps/places-diagnostics";
import { allowPlacesSearch } from "@/lib/maps/places-limit";
import { loadMarkets } from "@/lib/markets";
import { hasOtherMarket, interleave, placeBoxes, placePurpose, searchableMarkets, type Market } from "@/lib/markets/rules";
import { createClient } from "@/lib/supabase/server";

async function cityZipSuggestions(query: string, markets: Market[]): Promise<PlaceSuggestion[]> {
  const supabase = await createClient();
  const safe = query.replace(/[^a-zA-Z0-9 ]/g, "").slice(0, 40);
  const zip = safe.match(/\d{5}/)?.[0];
  const source = hasOtherMarket(markets)
    ? supabase.from("market_zips").select("city, zip").in("market_id", markets.map((market) => market.id))
    : supabase.from("ga_zip_centroids").select("city, zip");
  const { data } = zip
    ? await source.eq("zip", zip).limit(8)
    : await source.ilike("city", `${safe.split(" ").pop()}%`).limit(8);
  return (data ?? []).map((row) => ({
    label: `${row.city}, ${row.zip}`,
    line1: "",
    city: row.city,
    zip: row.zip,
    lat: null,
    lng: null,
  }));
}

/** Which searchable market owns each ZIP. A failed lookup leaves the search wide. */
async function zipOwners(zips: string[], markets: Market[]): Promise<ZipOwners> {
  if (zips.length === 0) return {};
  const supabase = await createClient();
  const { data } = await supabase
    .from("market_zips")
    .select("zip, market_id")
    .in("zip", zips)
    .in("market_id", markets.map((market) => market.id));
  return Object.fromEntries((data ?? []).map((row) => [row.zip, row.market_id]));
}

/**
 * Query parameters:
 * - q: the text to search.
 * - session: a UUID that ties searches to the chosen place.
 * - for: "recruitment" for driver signup. Anything else means customer requests.
 * - near (optional): a 5-digit ZIP the person already chose, such as a driver's home ZIP.
 *   Used only when more than one market is searchable. If that ZIP belongs to a searchable
 *   market, only that market is searched, and the others are tried when it finds nothing.
 *   A ZIP or state typed in `q` wins over `near`. An invalid or unserved ZIP is ignored.
 */
export async function GET(request: Request) {
  await connection();
  const url = new URL(request.url);
  const query = normalizeAutocompleteQuery(url.searchParams.get("q") ?? "");
  const session = url.searchParams.get("session")?.trim() ?? "";
  if (!shouldSearchAutocomplete(query)) return NextResponse.json({ suggestions: [], googlePaused: false });

  const markets = searchableMarkets((await loadMarkets()) ?? [], placePurpose(url.searchParams.get("for")));
  // Google reads a bare ZIP as a house number in other states.
  if (hasOtherMarket(markets) && /^\d{5}$/.test(query)) {
    return NextResponse.json({ suggestions: await cityZipSuggestions(query, markets), googlePaused: false });
  }
  const key = process.env.GOOGLE_PLACES_API_KEY;
  let googlePaused = false;
  if (!key && isAutocompleteSession(session)) logPlacesFailure(placesFailure("autocomplete", "missing_key"));
  if (key && isAutocompleteSession(session) && (await allowPlacesSearch(request, "suggest"))) {
    try {
      let suggestions: PlaceSuggestion[];
      if (hasOtherMarket(markets) && markets.length > 1) {
        const hint = url.searchParams.get("near");
        const owners = googlePlacesPaused("autocomplete") ? {} : await zipOwners(zipsToLookUp(query, hint), markets);
        const found = await searchMarkets(planMarketSearch(query, markets, owners, hint), markets, (box) =>
          googleSuggestions(query, session, key, box),
        );
        googlePaused = found.paused;
        suggestions = found.suggestions;
      } else {
        const results = await Promise.all(placeBoxes(markets).map((box) => googleSuggestions(query, session, key, box)));
        googlePaused = results.some((result) => result.paused);
        const lists = results.map((result) => result.suggestions ?? []);
        suggestions = lists.length === 1 ? lists[0] : interleave(lists);
      }
      if (suggestions.length > 0) {
        return NextResponse.json({ suggestions, googlePaused: false });
      }
    } catch {
      // City and ZIP matches still work without Google.
    }
  } else if (key && isAutocompleteSession(session)) {
    googlePaused = true;
  }

  return NextResponse.json({
    suggestions: await cityZipSuggestions(query, markets),
    googlePaused,
  });
}
