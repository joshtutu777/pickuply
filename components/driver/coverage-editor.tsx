"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  areaCities,
  areaHasZip,
  areasSummary,
  canMeasureFromHome,
  coverageForArea,
  coverageNote,
  hasCoverage,
  SEARCH_LIMIT,
  searchCities,
  searchZips,
  type CoverageArea,
  type CoverageDraft,
} from "@/lib/driver/coverage";
import { loadMyAreas, loadSignupArea, saveAreaCoverage } from "@/lib/driver/coverage-client";
import { coverageAnchor, coveragePrompts, needsCoverageSetup } from "@/lib/driver/coverage-prompt";
import { CoveragePromptList } from "@/components/driver/coverage-prompt";

const controlClass =
  "mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper-raised px-4 text-base text-ink";
const chipClass = "inline-flex min-h-12 items-center rounded-full bg-paper px-4 ring-1 ring-line";

type EditorProps = {
  value: CoverageDraft;
  onChange: (next: CoverageDraft) => void;
  persist?: boolean;
  /** Set during signup. Choices come from the area this ZIP belongs to. */
  homeZip?: string;
  /** Set on /driver/areas to prompt for missing coverage. Lists areas that have not launched. */
  promptAwaitingLaunch?: string[];
};

export function CoverageEditor({ value, onChange, persist = false, homeZip, promptAwaitingLaunch }: EditorProps) {
  return persist ? (
    <SavedCoverage fallback={value} onChange={onChange} promptAwaitingLaunch={promptAwaitingLaunch} />
  ) : (
    <SignupCoverage value={value} onChange={onChange} homeZip={(homeZip ?? "").trim()} />
  );
}

function LoadProblem({ onRetry }: { onRetry: () => void }) {
  return (
    <div>
      <p role="alert" className="text-base text-danger">
        Your area choices could not be loaded.
      </p>
      <button type="button" onClick={onRetry} className="inline-flex min-h-12 items-center font-semibold text-brand">
        Try again
      </button>
    </div>
  );
}

function SignupCoverage({ value, onChange, homeZip }: { value: CoverageDraft; onChange: (next: CoverageDraft) => void; homeZip: string }) {
  const zip = /^\d{5}$/.test(homeZip) ? homeZip : "";
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; area: CoverageArea | null; failed: boolean } | null>(null);
  const key = `${zip}:${attempt}`;
  const latest = useRef({ value, onChange });
  useEffect(() => {
    latest.current = { value, onChange };
  });

  useEffect(() => {
    if (!zip) return;
    let cancelled = false;
    void loadSignupArea(zip).then((result) => {
      if (cancelled) return;
      const area = result?.area ?? null;
      setLoaded({ key: `${zip}:${attempt}`, area, failed: !result });
      if (area) latest.current.onChange(coverageForArea(latest.current.value, area));
    });
    return () => {
      cancelled = true;
    };
  }, [zip, attempt]);

  const current = zip && loaded?.key === key ? loaded : null;
  if (current?.failed) return <LoadProblem onRetry={() => setAttempt((count) => count + 1)} />;
  if (zip && !current) return <p className="text-base text-muted">Loading areas…</p>;
  if (!current?.area) return <p className="text-base text-muted">Enter your home ZIP code to choose the areas you cover.</p>;
  return (
    <AreaEditor
      key={zip}
      area={current.area}
      value={value}
      onSave={async (next) => {
        onChange(next);
        return null;
      }}
    />
  );
}

function SavedCoverage({
  fallback,
  onChange,
  promptAwaitingLaunch,
}: {
  fallback: CoverageDraft;
  onChange: (next: CoverageDraft) => void;
  promptAwaitingLaunch?: string[];
}) {
  const [areas, setAreas] = useState<CoverageArea[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef<CoverageArea[]>([]);
  const [suggestion] = useState(fallback);

  useEffect(() => {
    let cancelled = false;
    void loadMyAreas().then((loaded) => {
      if (cancelled) return;
      setFailed(!loaded);
      if (!loaded) return;
      // A driver with nothing saved starts from the caller's suggestion, as before.
      latest.current = loaded.map((area) =>
        area.isHome && !area.saved ? { ...area, coverage: { ...suggestion, wholeArea: false, areaId: area.id } } : area,
      );
      setAreas(latest.current);
    });
    return () => {
      cancelled = true;
    };
  }, [attempt, suggestion]);

  // The sections appear after the page loads, so follow a link to one of them now.
  const ready = areas !== null;
  const followLink = promptAwaitingLaunch !== undefined;
  useEffect(() => {
    if (!ready || !followLink) return;
    const hash = window.location.hash.slice(1);
    if (hash.startsWith("coverage-")) document.getElementById(hash)?.scrollIntoView();
  }, [ready, followLink]);

  if (failed) {
    return (
      <LoadProblem
        onRetry={() => {
          setFailed(false);
          setAttempt((count) => count + 1);
        }}
      />
    );
  }
  if (!areas) return <p className="text-base text-muted">Loading areas…</p>;
  if (areas.length === 0) return <p className="text-base text-muted">There are no areas you can change right now.</p>;

  async function save(areaId: string, next: CoverageDraft): Promise<string | null> {
    const problem = await saveAreaCoverage(areaId, next);
    if (problem) return problem;
    latest.current = latest.current.map((area) => (area.id === areaId ? { ...area, saved: true, coverage: next } : area));
    setAreas(latest.current);
    const home = latest.current.find((area) => area.isHome)?.coverage ?? fallback;
    onChange({ ...home, summary: areasSummary(latest.current) });
    return null;
  }

  const several = areas.length > 1 || !areas[0].isHome;
  return (
    <div className="space-y-8">
      {promptAwaitingLaunch ? <CoveragePromptList prompts={coveragePrompts(areas, promptAwaitingLaunch)} onSamePage /> : null}
      {areas.map((area, index) => {
        const editor = (
          <AreaEditor
            area={area}
            value={area.coverage}
            suffix={index === 0 ? "" : `-${index + 1}`}
            announce
            onSave={(next) => save(area.id, next)}
          />
        );
        if (!several) return <div key={area.id}>{editor}</div>;
        return (
          <section key={area.id} id={coverageAnchor(area.id)} aria-labelledby={`coverage-area-${index}`} className="scroll-mt-24 space-y-3">
            <h2 id={`coverage-area-${index}`} className="font-display text-2xl font-semibold text-ink">
              {area.name}
            </h2>
            {promptAwaitingLaunch && needsCoverageSetup(area) ? (
              <p className="text-base text-muted">
                Choose where you want to drive in {area.name} to get matched jobs and job alerts here. Your other areas stay the same.
              </p>
            ) : !area.saved ? (
              <p className="text-base text-muted">Choose where you want to drive in {area.name}.</p>
            ) : null}
            {editor}
          </section>
        );
      })}
    </div>
  );
}

function AreaEditor({
  area,
  value,
  onSave,
  suffix = "",
  announce = false,
}: {
  area: CoverageArea;
  value: CoverageDraft;
  onSave: (next: CoverageDraft) => Promise<string | null>;
  suffix?: string;
  announce?: boolean;
}) {
  const [draft, setDraft] = useState<CoverageDraft>({ ...value, areaId: area.id });
  const fromHome = canMeasureFromHome(area);
  const [fromZip, setFromZip] = useState(Boolean(value.radiusZip) || !fromHome);
  const [originZip, setOriginZip] = useState(value.radiusZip);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const busy = useRef(false);
  // The last choices the database accepted.
  const confirmed = useRef(draft);
  const cities = useMemo(() => areaCities(area.places), [area.places]);
  const note = coverageNote(area);

  async function commit(next: CoverageDraft) {
    if (busy.current) return;
    setError(null);
    setSaved(null);
    if (!hasCoverage(next)) {
      setError("Choose at least one area you cover.");
      return;
    }
    if (next.radius && !next.radiusZip && !fromHome) {
      // Wait for a starting ZIP before saving.
      setDraft(next);
      setError(`Choose a ZIP code in ${area.name} to measure the radius from.`);
      return;
    }
    busy.current = true;
    setDraft(next);
    const problem = await onSave(next);
    busy.current = false;
    if (problem) {
      setDraft(confirmed.current);
      setOriginZip(confirmed.current.radiusZip);
      setError(problem);
      return;
    }
    confirmed.current = next;
    if (announce) setSaved("Saved");
  }

  function commitOrigin(code: string) {
    const next = code.trim();
    if (next === draft.radiusZip) return;
    if (!next && fromHome) {
      void commit({ ...draft, radiusZip: "" });
      return;
    }
    if (!areaHasZip(area, next)) {
      setSaved(null);
      setError(`Choose a ZIP code in ${area.name}.`);
      return;
    }
    setOriginZip(next);
    void commit({ ...draft, radiusZip: next });
  }

  return (
    <div className="space-y-4">
      {note ? <p className="text-base text-muted">{note}</p> : null}
      <div>
        <label className="flex min-h-12 items-center gap-3 text-base font-semibold text-ink">
          <input
            id={`coverage-whole${suffix}`}
            type="checkbox"
            className="size-5"
            checked={Boolean(draft.wholeArea)}
            onChange={(event) => {
              const wholeArea = event.target.checked;
              // Turning this off with nothing else chosen goes back to the usual starting radius.
              const base = !wholeArea && !hasCoverage({ ...draft, wholeArea: false }) && fromHome ? { ...draft, radius: 25 } : draft;
              if (!wholeArea && !hasCoverage({ ...base, wholeArea: false })) {
                setSaved(null);
                setDraft({ ...base, wholeArea: false });
                setError(`Pick a city, ZIP code, or radius to replace all of ${area.name}.`);
                return;
              }
              void commit({ ...base, wholeArea });
            }}
          />
          All of {area.name}
        </label>
        {draft.wholeArea ? (
          <p className="text-base text-ink">Every job in the {area.name} area Pickuply serves will match you.</p>
        ) : null}
      </div>

      {draft.wholeArea ? null : (
        <>
          <p className="text-base text-ink">Or choose a radius, cities, or ZIP codes. A job matches if the pickup is in any of them.</p>

          <div className="space-y-2">
            <label className="block text-base font-semibold text-ink" htmlFor={`coverage-radius${suffix}`}>
              Radius
            </label>
            <select
              id={`coverage-radius${suffix}`}
              value={draft.radius ?? ""}
              onChange={(event) => {
                const next = event.target.value ? Number(event.target.value) : null;
                if (!next) setOriginZip("");
                void commit({ ...draft, radius: next, radiusZip: next ? draft.radiusZip : "" });
              }}
              className={controlClass}
            >
              <option value="">No radius</option>
              <option value="10">10 miles</option>
              <option value="25">25 miles</option>
              <option value="50">50 miles</option>
              <option value="100">100 miles</option>
            </select>
            {draft.radius ? (
              <div className="space-y-2">
                {fromHome ? (
                  <>
                    <label className="flex min-h-12 items-center gap-3 text-base">
                      <input
                        type="radio"
                        name={`radius-from${suffix}`}
                        checked={!fromZip}
                        onChange={() => {
                          setFromZip(false);
                          setOriginZip("");
                          if (draft.radiusZip) void commit({ ...draft, radiusZip: "" });
                        }}
                      />
                      From my home{area.homeZip ? ` (${area.homeZip})` : ""}
                    </label>
                    <label className="flex min-h-12 items-center gap-3 text-base">
                      <input type="radio" name={`radius-from${suffix}`} checked={fromZip} onChange={() => setFromZip(true)} />
                      From another ZIP
                    </label>
                  </>
                ) : null}
                {fromZip ? (
                  <SearchPicker
                    id={`radius-zip${suffix}`}
                    label={fromHome ? "Radius ZIP" : "Measure from ZIP"}
                    hint="Type a ZIP code or city."
                    query={originZip}
                    onQuery={setOriginZip}
                    search={(text) => (text === draft.radiusZip ? [] : searchZips(area.places, text).map(zipOption))}
                    onPick={(code) => commitOrigin(code)}
                    onLeave={() => {
                      if (originZip.trim() || draft.radiusZip) commitOrigin(originZip);
                    }}
                    emptyText={`No ZIP codes found in ${area.name}.`}
                  />
                ) : null}
              </div>
            ) : null}
          </div>

          <AddPicker
            id={`coverage-city${suffix}`}
            label="Add a city"
            hint="Start typing a city name."
            search={(text) => searchCities(cities, text, draft.cities).map((city) => ({ value: city, label: city }))}
            onPick={(city) => void commit({ ...draft, cities: [...draft.cities, city] })}
            emptyText={`No cities found in ${area.name}.`}
          />
          <Chips items={draft.cities} onRemove={(name) => void commit({ ...draft, cities: draft.cities.filter((item) => item !== name) })} />

          <AddPicker
            id={`coverage-zip${suffix}`}
            label="Add a ZIP code"
            hint="Type a ZIP code or city."
            search={(text) => searchZips(area.places, text, draft.zips).map(zipOption)}
            onPick={(code) => void commit({ ...draft, zips: [...draft.zips, code] })}
            emptyText={`No ZIP codes found in ${area.name}.`}
          />
          <Chips items={draft.zips} onRemove={(code) => void commit({ ...draft, zips: draft.zips.filter((item) => item !== code) })} />
        </>
      )}

      {error ? (
        <p role="alert" className="text-base text-danger">
          {error}
        </p>
      ) : null}
      {saved ? (
        <p role="status" className="text-base text-ink">
          {saved}
        </p>
      ) : null}
    </div>
  );
}

function Chips({ items, onRemove }: { items: string[]; onRemove: (item: string) => void }) {
  if (items.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2">
      {items.map((item) => (
        <li key={item}>
          <button type="button" onClick={() => onRemove(item)} className={chipClass}>
            {item} · Remove
          </button>
        </li>
      ))}
    </ul>
  );
}

type Option = { value: string; label: string };

const zipOption = (place: { zip: string; city: string }): Option => ({ value: place.zip, label: `${place.zip} · ${place.city}` });

type PickerProps = {
  id: string;
  label: string;
  hint: string;
  emptyText: string;
  search: (text: string) => Option[];
  onPick: (value: string) => void;
};

function AddPicker(props: PickerProps) {
  const [query, setQuery] = useState("");
  return (
    <SearchPicker
      {...props}
      query={query}
      onQuery={setQuery}
      onPick={(value) => {
        setQuery("");
        props.onPick(value);
      }}
    />
  );
}

/** A search box with a short list of results. Enter picks the first result and never submits the form. */
function SearchPicker({
  id,
  label,
  hint,
  emptyText,
  search,
  onPick,
  query,
  onQuery,
  onLeave,
}: PickerProps & { query: string; onQuery: (text: string) => void; onLeave?: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const results = search(query);
  const shown = results.slice(0, SEARCH_LIMIT);
  const searching = query.trim() !== "";
  const settled = Boolean(onLeave) && results.length === 0;

  function pick(value: string) {
    onPick(value);
    input.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape" && !onLeave) onQuery("");
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (shown[0]) pick(shown[0].value);
    else onLeave?.();
  }

  return (
    <div
      onBlur={(event) => {
        if (onLeave && !event.currentTarget.contains(event.relatedTarget)) onLeave();
      }}
    >
      <label className="block text-base font-semibold text-ink" htmlFor={id}>
        {label}
      </label>
      <p id={`${id}-hint`} className="mt-1 text-sm text-muted">
        {hint}
      </p>
      <input
        ref={input}
        id={id}
        type="search"
        value={query}
        autoComplete="off"
        aria-describedby={`${id}-hint`}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={onKeyDown}
        className={controlClass}
      />
      <p aria-live="polite" className={searching && results.length === 0 && !settled ? "mt-2 text-sm text-muted" : "sr-only"}>
        {!searching || settled ? "" : results.length === 0 ? emptyText : `${results.length} found`}
      </p>
      {shown.length > 0 ? (
        <ul id={`${id}-results`} aria-label={`${label} results`} className="mt-2 overflow-hidden rounded-2xl bg-paper ring-1 ring-line">
          {shown.map((option) => (
            <li key={option.value}>
              <button
                type="button"
                className="min-h-12 w-full px-4 text-left text-base hover:bg-brand-soft"
                // Keeps focus in the box so leaving it doesn't run before the pick.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(option.value)}
              >
                {option.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {results.length > SEARCH_LIMIT ? (
        <p className="mt-2 text-sm text-muted">
          Showing {SEARCH_LIMIT} of {results.length}. Keep typing to narrow the list.
        </p>
      ) : null}
    </div>
  );
}
