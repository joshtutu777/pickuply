import { connection } from "next/server";
import { NextResponse } from "next/server";
import type { PlaceSuggestion } from "@/lib/maps/address";
import { isAutocompleteSession, normalizeAutocompleteQuery, shouldSearchAutocomplete } from "@/lib/maps/autocomplete";
import { googleSuggestions } from "@/lib/maps/google-places";
import { allowPlacesSearch } from "@/lib/maps/places-limit";
import { createClient } from "@/lib/supabase/server";

async function cityZipSuggestions(query: string): Promise<PlaceSuggestion[]> {
  const supabase = await createClient();
  const safe = query.replace(/[^a-zA-Z0-9 ]/g, "").slice(0, 40);
  const zip = safe.match(/\d{5}/)?.[0];
  const { data } = zip
    ? await supabase.from("ga_zip_centroids").select("city, zip").eq("zip", zip).limit(8)
    : await supabase.from("ga_zip_centroids").select("city, zip").ilike("city", `${safe.split(" ").pop()}%`).limit(8);
  return (data ?? []).map((row) => ({
    label: `${row.city}, ${row.zip}`,
    line1: "",
    city: row.city,
    zip: row.zip,
    lat: null,
    lng: null,
  }));
}

export async function GET(request: Request) {
  await connection();
  const url = new URL(request.url);
  const query = normalizeAutocompleteQuery(url.searchParams.get("q") ?? "");
  const session = url.searchParams.get("session")?.trim() ?? "";
  if (!shouldSearchAutocomplete(query)) return NextResponse.json({ suggestions: [], googlePaused: false });

  const key = process.env.GOOGLE_PLACES_API_KEY;
  let googlePaused = false;
  if (key && isAutocompleteSession(session) && (await allowPlacesSearch(request, "suggest"))) {
    try {
      const google = await googleSuggestions(query, session, key);
      googlePaused = google.paused;
      if (google.suggestions && google.suggestions.length > 0) {
        return NextResponse.json({ suggestions: google.suggestions, googlePaused: false });
      }
    } catch {
      // City and ZIP matches still work without Google.
    }
  } else if (key && isAutocompleteSession(session)) {
    googlePaused = true;
  }

  return NextResponse.json({
    suggestions: await cityZipSuggestions(query),
    googlePaused,
  });
}
