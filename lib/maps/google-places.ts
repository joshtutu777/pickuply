import "server-only";

import { addressFromComponents, type PlaceSuggestion } from "@/lib/maps/address";
import { googleQuotaExceeded } from "@/lib/maps/autocomplete";
import { googlePlacesPaused, pauseGooglePlaces } from "@/lib/maps/google-quota";
import { georgiaBox, type PlaceBox } from "@/lib/markets/rules";

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export async function googleSuggestions(
  query: string,
  session: string,
  key: string,
  box: PlaceBox = georgiaBox,
): Promise<{ suggestions: PlaceSuggestion[] | null; paused: boolean }> {
  if (googlePlacesPaused("autocomplete")) return { suggestions: null, paused: true };
  const response = await fetch("https://places.googleapis.com/v1/places:autocomplete", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
    },
    body: JSON.stringify({
      input: query,
      sessionToken: session,
      includedRegionCodes: ["us"],
      locationRestriction: { rectangle: box },
    }),
  });
  const body = await readJson(response);
  if (!response.ok) {
    if (googleQuotaExceeded(response.status, body)) {
      pauseGooglePlaces("autocomplete");
      return { suggestions: null, paused: true };
    }
    return { suggestions: null, paused: false };
  }
  const suggestions = ((body as { suggestions?: { placePrediction?: { placeId?: string; text?: { text?: string } } }[] })
    .suggestions ?? [])
    .map((item) => item.placePrediction)
    .filter((item): item is { placeId: string; text?: { text?: string } } => Boolean(item?.placeId))
    .map((item) => ({
      label: item.text?.text ?? (box.low.latitude === georgiaBox.low.latitude ? "Georgia address" : "Address"),
      line1: "",
      city: "",
      zip: "",
      lat: null,
      lng: null,
      placeId: item.placeId,
    }));
  return { suggestions, paused: false };
}

export async function googlePlaceDetails(placeId: string, session: string) {
  const key = process.env.GOOGLE_PLACES_API_KEY;
  if (!key) return { place: null, paused: false };
  if (googlePlacesPaused("details")) return { place: null, paused: true };
  const response = await fetch(
    `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?sessionToken=${encodeURIComponent(session)}`,
    {
      headers: {
        "X-Goog-Api-Key": key,
        "X-Goog-FieldMask": "addressComponents,location",
      },
    },
  );
  const body = await readJson(response);
  if (!response.ok) {
    if (googleQuotaExceeded(response.status, body)) {
      pauseGooglePlaces("details");
      return { place: null, paused: true };
    }
    return { place: null, paused: false };
  }
  const parsed = body as {
    addressComponents?: { types?: string[]; longText?: string; shortText?: string }[];
    location?: { latitude?: number; longitude?: number };
  };
  return {
    place: addressFromComponents(parsed.addressComponents ?? [], parsed.location),
    paused: false,
  };
}
