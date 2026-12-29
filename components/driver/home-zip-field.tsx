"use client";

import { useEffect, useRef, useState } from "react";
import type { PlaceValue } from "@/components/maps/place-field";
import { lookUpHomeZip } from "@/lib/driver/coverage-client";
import { cleanZip, zipShapeProblem, type HomeZipResult } from "@/lib/driver/home-zip";
import type { PlaceSuggestion } from "@/lib/maps/address";
import { AUTOCOMPLETE_DEBOUNCE_MS, normalizeAutocompleteQuery, shouldSearchAutocomplete } from "@/lib/maps/autocomplete";
import { stateName, unsupportedPlaceMessage } from "@/lib/markets/rules";

const controlClass = "mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper-raised px-4 text-base text-ink";
const filledClass = "mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4 text-base text-ink";

/** Checks the home ZIP whenever it changes. */
export function useHomeZip(value: string): { result: HomeZipResult; retry: () => void } {
  const zip = cleanZip(value);
  const problem = zipShapeProblem(zip);
  const wanted = problem ? "" : zip;
  const [attempt, setAttempt] = useState(0);
  const [found, setFound] = useState<{ key: string; result: HomeZipResult } | null>(null);
  const key = `${wanted}:${attempt}`;

  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    void lookUpHomeZip(wanted).then((result) => {
      if (!cancelled) setFound({ key: `${wanted}:${attempt}`, result });
    });
    return () => {
      cancelled = true;
    };
  }, [wanted, attempt]);

  const result: HomeZipResult = problem ?? (found?.key === key ? found.result : { kind: "checking" });
  return { result, retry: () => setAttempt((count) => count + 1) };
}

export function HomeZipField({
  value,
  onChange,
  result,
  onRetry,
  multiMarket = false,
}: {
  value: PlaceValue;
  onChange: (next: PlaceValue) => void;
  result: HomeZipResult;
  onRetry: () => void;
  multiMarket?: boolean;
}) {
  const [left, setLeft] = useState(false);
  const known = result.kind === "ok" ? result : null;
  // An unfinished ZIP is only pointed out after the driver leaves the field.
  const message = "message" in result && (result.kind !== "incomplete" || left) ? result.message : null;
  const unverified = { lat: null, lng: null, verified: false };

  return (
    <fieldset className="space-y-3">
      <legend className="sr-only">Home address</legend>
      <div>
        <label className="block text-base font-semibold text-ink" htmlFor="home-zip">
          Home ZIP code
        </label>
        <p id="home-zip-hint" className="mt-1 text-sm text-muted">
          Enter 5 digits and we&apos;ll fill in your city and state.
        </p>
        <input
          id="home-zip"
          value={value.zip}
          inputMode="numeric"
          autoComplete="postal-code"
          maxLength={10}
          aria-invalid={message ? true : undefined}
          aria-describedby="home-zip-hint home-zip-status"
          onChange={(event) => {
            setLeft(false);
            onChange({ ...value, ...unverified, zip: event.target.value, city: "" });
          }}
          onBlur={() => setLeft(true)}
          className={controlClass}
        />
        <div id="home-zip-status" aria-live="polite">
          {result.kind === "checking" ? <p className="mt-2 text-sm text-muted">Checking ZIP code…</p> : null}
          {known ? (
            <p className="sr-only">
              {known.city}, {stateName(known.stateCode)}
            </p>
          ) : null}
          {message ? <p className="mt-2 text-base text-danger">{message}</p> : null}
        </div>
        {result.kind === "failed" ? (
          <button type="button" onClick={onRetry} className="inline-flex min-h-12 items-center font-semibold text-brand">
            Try again
          </button>
        ) : null}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="block text-base font-semibold text-ink" htmlFor="home-city">
          City
          <input id="home-city" value={known?.city ?? ""} readOnly placeholder="From ZIP" className={filledClass} />
        </label>
        <label className="block text-base font-semibold text-ink" htmlFor="home-state">
          State
          <input id="home-state" value={known ? stateName(known.stateCode) : ""} readOnly placeholder="From ZIP" className={filledClass} />
        </label>
      </div>
      <label className="block text-base font-semibold text-ink" htmlFor="home-street">
        Street
        <input
          id="home-street"
          value={value.line1}
          autoComplete="address-line1"
          maxLength={200}
          onChange={(event) => onChange({ ...value, ...unverified, line1: event.target.value })}
          className={controlClass}
        />
      </label>
      <label className="block text-base font-semibold text-ink" htmlFor="home-unit">
        Apt or unit
        <input id="home-unit" value={value.unit} autoComplete="address-line2" onChange={(event) => onChange({ ...value, unit: event.target.value })} className={controlClass} />
      </label>
      <label className="block text-base font-semibold text-ink" htmlFor="home-notes">
        Notes
        <input id="home-notes" value={value.notes} onChange={(event) => onChange({ ...value, notes: event.target.value })} className={controlClass} />
      </label>
      <HomeAddressSearch
        label={multiMarket ? "Search for an address" : "Search a Georgia address"}
        nearZip={multiMarket && known ? known.zip : ""}
        onPick={(picked) => onChange({ ...value, ...picked, line1: picked.line1 || value.line1, city: "" })}
        onRefuse={() => onChange({ ...value, ...unverified, line1: "", city: "", zip: "" })}
      />
      {value.verified ? <p className="text-sm text-muted">Address matched.</p> : null}
    </fieldset>
  );
}

type Picked = Pick<PlaceValue, "line1" | "zip" | "lat" | "lng" | "verified">;

const unavailable = "Address search isn't available right now. Type your ZIP code and street above.";

/** Optional lookup. The form works without it. */
function HomeAddressSearch({
  label,
  nearZip,
  onPick,
  onRefuse,
}: {
  label: string;
  nearZip: string;
  onPick: (picked: Picked) => void;
  onRefuse: () => void;
}) {
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const session = useRef("");
  const chosen = useRef("");
  const near = useRef(nearZip);
  useEffect(() => {
    near.current = nearZip;
  }, [nearZip]);

  useEffect(() => {
    const text = normalizeAutocompleteQuery(query);
    if (!shouldSearchAutocomplete(text) || query === chosen.current) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      session.current ||= crypto.randomUUID();
      const hint = near.current ? `&near=${near.current}` : "";
      try {
        const response = await fetch(
          `/api/places/suggest?q=${encodeURIComponent(text)}&session=${session.current}&for=recruitment${hint}`,
          { signal: controller.signal },
        );
        if (!response.ok) throw new Error("search failed");
        const body = (await response.json()) as { suggestions?: PlaceSuggestion[]; googlePaused?: boolean };
        if (controller.signal.aborted) return;
        setSuggestions(body.suggestions ?? []);
        setNote(body.googlePaused ? unavailable : null);
      } catch {
        if (controller.signal.aborted) return;
        setSuggestions([]);
        setNote(unavailable);
      }
    }, AUTOCOMPLETE_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  async function choose(suggestion: PlaceSuggestion) {
    chosen.current = suggestion.label;
    setQuery(suggestion.label);
    setSuggestions([]);
    setNote(null);
    let picked: Picked = { line1: "", zip: suggestion.zip, lat: null, lng: null, verified: false };
    if (suggestion.placeId) {
      try {
        const response = await fetch(
          `/api/places/details?id=${encodeURIComponent(suggestion.placeId)}&session=${session.current}&for=recruitment`,
        );
        const body = (await response.json()) as {
          place?: (PlaceSuggestion & { verified?: boolean }) | null;
          unsupported?: boolean;
        };
        session.current = "";
        if (body.unsupported) {
          onRefuse();
          setNote(unsupportedPlaceMessage("recruitment"));
          return;
        }
        if (body.place?.zip) {
          const verified = Boolean(body.place.verified);
          picked = {
            line1: body.place.line1,
            zip: body.place.zip,
            lat: verified ? body.place.lat : null,
            lng: verified ? body.place.lng : null,
            verified,
          };
        }
      } catch {
        session.current = "";
      }
    }
    if (!picked.zip) {
      setNote(unavailable);
      return;
    }
    onPick(picked);
  }

  return (
    <div>
      <label className="block text-base font-semibold text-ink" htmlFor="home-search">
        {label}
      </label>
      <p id="home-search-hint" className="mt-1 text-sm text-muted">
        Optional. Pick a result to fill in the fields above.
      </p>
      <input
        id="home-search"
        value={query}
        autoComplete="off"
        aria-describedby="home-search-hint"
        onChange={(event) => {
          chosen.current = "";
          setQuery(event.target.value);
          setSuggestions([]);
          setNote(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
        className={controlClass}
      />
      {suggestions.length > 0 ? (
        <ul className="mt-2 overflow-hidden rounded-2xl ring-1 ring-line">
          {suggestions.map((suggestion) => (
            <li key={suggestion.placeId ?? `${suggestion.label}-${suggestion.zip}`}>
              <button type="button" className="min-h-12 w-full px-4 text-left text-base hover:bg-brand-soft" onClick={() => void choose(suggestion)}>
                {suggestion.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {note ? (
        <p role="status" className="mt-2 text-sm text-muted">
          {note}
        </p>
      ) : null}
    </div>
  );
}
