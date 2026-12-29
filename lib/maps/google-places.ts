import "server-only";

import { addressFromComponents, type PlaceSuggestion } from "@/lib/maps/address";
import { googleQuotaExceeded } from "@/lib/maps/autocomplete";
import { googlePlacesPaused, pauseGooglePlaces } from "@/lib/maps/google-quota";
import { classifyPlacesFailure, logPlacesFailure, placesFailure, type PlacesOperation } from "@/lib/maps/places-diagnostics";
import { georgiaBox, type PlaceBox } from "@/lib/markets/rules";

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** Calls Google and logs any failure. The error text is dropped because it can include the URL. */
async function callGoogle(operation: PlacesOperation, url: string, init: RequestInit) {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    logPlacesFailure(placesFailure(operation, "network"));
    throw error;
  }
  const body = await readJson(response);
  if (!response.ok) logPlacesFailure(classifyPlacesFailure(operation, response.status, body));
  else if (body == null) logPlacesFailure(placesFailure(operation, "server", response.status));
  return { response, body };
}

export async function googleSuggestions(
  query: string,
  session: string,
  key: string,
  box: PlaceBox = georgiaBox,
): Promise<{ suggestions: PlaceSuggestion[] | null; paused: boolean }> {
  if (googlePlacesPaused("autocomplete")) return { suggestions: null, paused: true };
  const { response, body } = await callGoogle("autocomplete", "https://places.googleapis.com/v1/places:autocomplete", {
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
  if (!key) {
    logPlacesFailure(placesFailure("details", "missing_key"));
    return { place: null, paused: false };
  }
  if (googlePlacesPaused("details")) return { place: null, paused: true };
  const { response, body } = await callGoogle(
    "details",
    `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?sessionToken=${encodeURIComponent(session)}`,
    {
      headers: {
        "X-Goog-Api-Key": key,
        "X-Goog-FieldMask": "addressComponents,location",
      },
    },
  );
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
