"use client";

import { useEffect, useRef, useState } from "react";
import type { PlaceSuggestion } from "@/lib/maps/address";
import { useSearchableMarkets, useZipMarket } from "@/lib/markets/client";
import { hasOtherMarket, stateName, unsupportedPlaceMessage, type PlacePurpose } from "@/lib/markets/rules";
import {
  AUTOCOMPLETE_DEBOUNCE_MS,
  hintParam,
  isAutocompleteSession,
  normalizeAutocompleteQuery,
  shouldSearchAutocomplete,
} from "@/lib/maps/autocomplete";

export type PlaceValue = {
  line1: string;
  unit: string;
  city: string;
  zip: string;
  lat: number | null;
  lng: number | null;
  verified: boolean;
  notes: string;
};

export function emptyPlace(): PlaceValue {
  return { line1: "", unit: "", city: "", zip: "", lat: null, lng: null, verified: false, notes: "" };
}

function purposeParam(purpose: PlacePurpose): string {
  return purpose === "recruitment" ? "&for=recruitment" : "";
}

function useAddressSearch(purpose: PlacePurpose = "requests", hintZip?: string) {
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [session, setSession] = useState(() => crypto.randomUUID());
  const requestId = useRef(0);
  const lastQuery = useRef("");
  const skipSearch = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const googlePaused = useRef(false);
  // Read when a search runs, so a changed hint never starts a search by itself.
  const hintRef = useRef("");
  useEffect(() => {
    hintRef.current = hintParam(hintZip);
  }, [hintZip]);

  useEffect(() => {
    if (skipSearch.current) {
      skipSearch.current = false;
      return;
    }
    const next = normalizeAutocompleteQuery(query);
    if (!shouldSearchAutocomplete(next)) {
      abortRef.current?.abort();
      lastQuery.current = "";
      setSuggestions([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void runSearch(next);
    }, AUTOCOMPLETE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  async function runSearch(next: string) {
    if (next === lastQuery.current) return;
    lastQuery.current = next;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const id = ++requestId.current;
    try {
      const response = await fetch(
        `/api/places/suggest?q=${encodeURIComponent(next)}&session=${session}${purposeParam(purpose)}${hintRef.current}`,
        { signal: controller.signal },
      );
      if (id !== requestId.current) return;
      if (!response.ok) {
        setSuggestions([]);
        setNote("Street search is unavailable. Type the street, city, and ZIP.");
        return;
      }
      const body = (await response.json()) as { suggestions?: PlaceSuggestion[]; googlePaused?: boolean };
      if (id !== requestId.current) return;
      setSuggestions(body.suggestions ?? []);
      if (body.googlePaused) {
        googlePaused.current = true;
        setNote("Street suggestions are unavailable. Type the street, city, and ZIP.");
      } else if (!googlePaused.current) {
        setNote(null);
      }
    } catch {
      if (controller.signal.aborted || id !== requestId.current) return;
      setSuggestions([]);
      setNote("Street search is unavailable. Type the street, city, and ZIP.");
    }
  }

  function chooseLabel(label: string) {
    skipSearch.current = true;
    abortRef.current?.abort();
    lastQuery.current = "";
    setQuery(label);
    setSuggestions([]);
  }

  function rotateSession() {
    lastQuery.current = "";
    setSession(crypto.randomUUID());
  }

  return {
    query,
    setQuery,
    suggestions,
    note,
    setNote,
    session,
    chooseLabel,
    rotateSession,
  };
}

async function loadPlaceDetails(placeId: string, session: string, purpose: PlacePurpose = "requests") {
  if (!isAutocompleteSession(session)) return { place: null, googlePaused: false };
  try {
    const response = await fetch(`/api/places/details?id=${encodeURIComponent(placeId)}&session=${session}${purposeParam(purpose)}`);
    return (await response.json()) as {
      place?: (PlaceSuggestion & { verified?: boolean }) | null;
      unsupported?: boolean;
      googlePaused?: boolean;
    };
  } catch {
    // The caller still starts a new session and falls back to manual entry.
    return { place: null, googlePaused: false };
  }
}

export function AddressLookup({
  label,
  onPick,
  hintZip,
}: {
  label: string;
  onPick: (suggestion: PlaceSuggestion) => void;
  /** Optional ZIP already chosen elsewhere, such as the pickup ZIP. Narrows a multi-market search. */
  hintZip?: string;
}) {
  const search = useAddressSearch("requests", hintZip);

  return (
    <div>
      <label className="block text-base font-semibold text-ink">
        {label}
        <input
          value={search.query}
          onChange={(event) => search.setQuery(event.target.value)}
          className="mt-2 min-h-12 w-full rounded-2xl border border-line px-4"
          autoComplete="off"
        />
      </label>
      {search.suggestions.length > 0 ? (
        <ul className="mt-2 overflow-hidden rounded-2xl ring-1 ring-line">
          {search.suggestions.map((suggestion) => (
            <li key={suggestion.placeId ?? `${suggestion.label}-${suggestion.zip}`}>
              <button
                type="button"
                className="min-h-12 w-full px-4 text-left text-base hover:bg-brand-soft"
                onClick={() => {
                  void (async () => {
                    if (!suggestion.placeId) {
                      onPick({ ...suggestion, lat: null, lng: null });
                    } else {
                      const body = await loadPlaceDetails(suggestion.placeId, search.session);
                      const place = body.place;
                      if (body.unsupported) {
                        search.rotateSession();
                        search.chooseLabel(suggestion.label);
                        search.setNote(unsupportedPlaceMessage("requests"));
                        return;
                      }
                      onPick(
                        place
                          ? {
                              label: suggestion.label,
                              line1: place.line1,
                              city: place.city,
                              zip: place.zip,
                              lat: place.verified ? place.lat : null,
                              lng: place.verified ? place.lng : null,
                            }
                          : { ...suggestion, lat: null, lng: null },
                      );
                      search.rotateSession();
                    }
                    search.chooseLabel(suggestion.label);
                  })();
                }}
              >
                {suggestion.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {search.note ? <p className="mt-2 text-sm text-muted">{search.note}</p> : null}
    </div>
  );
}

export function PlaceField({
  label,
  value,
  onChange,
  purpose = "requests",
  hintZip,
}: {
  label: string;
  value: PlaceValue;
  onChange: (next: PlaceValue) => void;
  purpose?: PlacePurpose;
  /** Optional ZIP the person already chose. Narrows a multi-market search to that ZIP's market. */
  hintZip?: string;
}) {
  const markets = useSearchableMarkets(purpose);
  const multiMarket = hasOtherMarket(markets);
  const search = useAddressSearch(purpose, multiMarket ? hintZip : undefined);
  const market = useZipMarket(value.zip, markets);

  async function choose(suggestion: PlaceSuggestion) {
    search.chooseLabel(suggestion.label);
    if (suggestion.placeId) {
      const body = await loadPlaceDetails(suggestion.placeId, search.session, purpose);
      search.rotateSession();
      if (body.unsupported) {
        onChange({ ...value, line1: "", city: "", zip: "", lat: null, lng: null, verified: false });
        search.setNote(unsupportedPlaceMessage(purpose));
        return;
      }
      if (body.googlePaused) {
        search.setNote("Street suggestions are unavailable. Type the street, city, and ZIP.");
      }
      if (body.place?.line1 && body.place.zip) {
        onChange({
          ...value,
          line1: body.place.line1,
          city: body.place.city,
          zip: body.place.zip,
          lat: body.place.verified ? body.place.lat : null,
          lng: body.place.verified ? body.place.lng : null,
          verified: Boolean(body.place.verified),
        });
        search.setNote(body.place.verified ? null : "This match has no confirmed house location. You can still use it.");
        return;
      }
    }
    onChange({
      ...value,
      city: suggestion.city || value.city,
      zip: suggestion.zip || value.zip,
      lat: null,
      lng: null,
      verified: false,
    });
    search.setNote("Pick a street, or type the address below and use it anyway.");
  }

  return (
    <fieldset className="space-y-3">
      <legend className="text-base font-semibold text-ink">{label}</legend>
      <label className="block text-base font-semibold text-ink">
        {multiMarket ? "Search for an address" : "Search a Georgia address"}
        <input
          value={search.query}
          onChange={(event) => search.setQuery(event.target.value)}
          className="mt-2 min-h-12 w-full rounded-2xl border border-line px-4"
          autoComplete="off"
        />
      </label>
      {search.suggestions.length > 0 ? (
        <ul className="overflow-hidden rounded-2xl ring-1 ring-line">
          {search.suggestions.map((suggestion) => (
            <li key={suggestion.placeId ?? `${suggestion.label}-${suggestion.zip}`}>
              <button
                type="button"
                className="min-h-12 w-full px-4 text-left text-base hover:bg-brand-soft"
                onClick={() => choose(suggestion)}
              >
                {suggestion.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <label className="block text-base font-semibold text-ink">
        Street
        <input
          value={value.line1}
          onChange={(event) => onChange({ ...value, line1: event.target.value, verified: false, lat: null, lng: null })}
          className="mt-2 min-h-12 w-full rounded-2xl border border-line px-4"
          autoComplete="street-address"
        />
      </label>
      <label className="block text-base font-semibold text-ink">
        Apt or unit
        <input
          value={value.unit}
          onChange={(event) => onChange({ ...value, unit: event.target.value })}
          className="mt-2 min-h-12 w-full rounded-2xl border border-line px-4"
        />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block text-base font-semibold text-ink">
          City
          <input
            value={value.city}
            onChange={(event) => onChange({ ...value, city: event.target.value, verified: false })}
            className="mt-2 min-h-12 w-full rounded-2xl border border-line px-4"
          />
        </label>
        <label className="block text-base font-semibold text-ink">
          State
          <input value={!multiMarket ? "Georgia" : market ? stateName(market.state_code) : "Set by ZIP"} readOnly className="mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4" />
        </label>
        <label className="block text-base font-semibold text-ink">
          ZIP
          <input
            value={value.zip}
            inputMode="numeric"
            onChange={(event) => onChange({ ...value, zip: event.target.value, verified: false, lat: null, lng: null })}
            className="mt-2 min-h-12 w-full rounded-2xl border border-line px-4"
          />
        </label>
      </div>
      <label className="block text-base font-semibold text-ink">
        Notes
        <input
          value={value.notes}
          onChange={(event) => onChange({ ...value, notes: event.target.value })}
          className="mt-2 min-h-12 w-full rounded-2xl border border-line px-4"
        />
      </label>
      <button
        type="button"
        className="min-h-12 text-base font-semibold text-brand"
        onClick={() => {
          onChange({ ...value, verified: false, lat: null, lng: null });
          search.setNote("We'll use the street, city, and ZIP you typed. An admin will see that it was not verified.");
        }}
      >
        Use this address anyway
      </button>
      {search.note ? <p className="text-sm text-muted">{search.note}</p> : null}
      {value.verified ? <p className="text-sm text-muted">Address matched.</p> : null}
    </fieldset>
  );
}
