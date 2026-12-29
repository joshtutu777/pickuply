import { acceptedState, hasOtherMarket, type Market } from "../markets/rules";
import type { AddressParts } from "./address";

export type KnownZip = { zip: string; city: string | null; market_id?: string };

export type ZipLookup = (
  zip: string,
  marketIds: string[] | null,
) => PromiseLike<{ data: KnownZip | null; error: unknown }>;

/**
 * Decides whether a chosen place can be used. The ZIP decides the market, never the city name.
 * `lookup` gets null market ids for the Georgia-only table.
 */
export async function resolvePlaceDetails(
  details: { place: AddressParts | null; paused: boolean },
  markets: Market[],
  lookup: ZipLookup,
) {
  const state = details.place ? acceptedState(details.place.state, markets) : null;
  if (!details.place || !state) return { place: null, googlePaused: details.paused };
  const place = { ...details.place, state };
  const multiMarket = hasOtherMarket(markets);
  const known = await lookup(place.zip, multiMarket ? markets.map((market) => market.id) : null);
  if (multiMarket && known.data) {
    const owner = markets.find((market) => market.id === known.data?.market_id);
    if (owner && owner.state_code !== state) return { place: null, unsupported: true, googlePaused: false };
  }
  if (!known.data) {
    // The database would refuse this ZIP, so say so now.
    if (state !== "GA" && !known.error) return { place: null, unsupported: true, googlePaused: false };
    return {
      place: { ...place, city: place.city, lat: null, lng: null, verified: false },
      googlePaused: false,
    };
  }
  return {
    place: { ...place, city: known.data.city || place.city, verified: Boolean(place.line1 && place.lat != null) },
    googlePaused: false,
  };
}
