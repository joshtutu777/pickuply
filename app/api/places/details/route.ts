import { connection } from "next/server";
import { NextResponse } from "next/server";
import { isAutocompleteSession } from "@/lib/maps/autocomplete";
import { googlePlaceDetails } from "@/lib/maps/google-places";
import { allowPlacesSearch } from "@/lib/maps/places-limit";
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
  const place = details.place;
  if (!place) return NextResponse.json({ place: null, googlePaused: details.paused });
  const known = await supabase.from("ga_zip_centroids").select("zip, city").eq("zip", place.zip).maybeSingle();
  if (!known.data) {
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
