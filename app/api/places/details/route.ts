import { connection } from "next/server";
import { NextResponse } from "next/server";
import { isAutocompleteSession } from "@/lib/maps/autocomplete";
import { googlePlaceDetails } from "@/lib/maps/google-places";
import { allowPlacesSearch } from "@/lib/maps/places-limit";
import { loadMarkets } from "@/lib/markets";
import { acceptedState, hasOtherMarket, placePurpose, searchableMarkets } from "@/lib/markets/rules";
import { createClient } from "@/lib/supabase/server";

export async function GET(request: Request) {
  await connection();
  const supabase = await createClient();
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim() ?? "";
  const session = url.searchParams.get("session")?.trim() ?? "";
  if (!id || !isAutocompleteSession(session)) return NextResponse.json({ place: null, googlePaused: false });
  if (!(await allowPlacesSearch(request, "details"))) {
    return NextResponse.json({ place: null, googlePaused: true });
  }
  const details = await googlePlaceDetails(id, session);
  const markets = searchableMarkets((await loadMarkets()) ?? [], placePurpose(url.searchParams.get("for")));
  const state = details.place ? acceptedState(details.place.state, markets) : null;
  if (!details.place || !state) return NextResponse.json({ place: null, googlePaused: details.paused });
  const place = { ...details.place, state };
  const source = hasOtherMarket(markets)
    ? supabase.from("market_zips").select("zip, city").in("market_id", markets.map((market) => market.id))
    : supabase.from("ga_zip_centroids").select("zip, city");
  const known = await source.eq("zip", place.zip).maybeSingle();
  if (!known.data) {
    // The database would refuse this ZIP, so say so now.
    if (state !== "GA" && !known.error) return NextResponse.json({ place: null, unsupported: true, googlePaused: false });
    return NextResponse.json({
      place: { ...place, city: place.city, lat: null, lng: null, verified: false },
      googlePaused: false,
    });
  }
  return NextResponse.json({
    place: { ...place, city: known.data.city || place.city, verified: Boolean(place.line1 && place.lat != null) },
    googlePaused: false,
  });
}
