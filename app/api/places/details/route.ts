import { connection } from "next/server";
import { NextResponse } from "next/server";
import { isAutocompleteSession } from "@/lib/maps/autocomplete";
import { googlePlaceDetails } from "@/lib/maps/google-places";
import { resolvePlaceDetails } from "@/lib/maps/place-details";
import { allowPlacesSearch } from "@/lib/maps/places-limit";
import { loadMarkets } from "@/lib/markets";
import { placePurpose, searchableMarkets } from "@/lib/markets/rules";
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
  const resolved = await resolvePlaceDetails(details, markets, (zip, marketIds) =>
    marketIds
      ? supabase.from("market_zips").select("zip, city, market_id").in("market_id", marketIds).eq("zip", zip).maybeSingle()
      : supabase.from("ga_zip_centroids").select("zip, city").eq("zip", zip).maybeSingle(),
  );
  return NextResponse.json(resolved);
}
