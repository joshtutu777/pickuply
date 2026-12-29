export type CoverageDraft = {
  cities: string[];
  zips: string[];
  radius: number | null;
  radiusZip: string;
  /** Every pickup in this area matches. The other choices are kept for when it is turned off. */
  wholeArea?: boolean;
  /** The area these choices belong to. The database checks it. */
  areaId?: string;
  /** During signup, the home ZIP these choices were loaded for. */
  forZip?: string;
  /** Ready-made summary for whole-area or multi-area coverage. */
  summary?: string;
};

export function coverageSummary(input: {
  cities: string[];
  zips: string[];
  radiusMiles: number | null;
  summary?: string;
}): string {
  if (input.summary) return input.summary;
  const places = [...input.cities, ...input.zips].map((place) => place.trim()).filter(Boolean);
  if (input.radiusMiles && places.length === 0) return `Within ${input.radiusMiles} mi`;
  if (input.radiusMiles) return `${places.join(", ")} +${input.radiusMiles} mi`;
  return places.join(", ");
}

export const defaultCoverage: CoverageDraft = {
  cities: [],
  zips: [],
  radius: 25,
  radiusZip: "",
};

export function hasCoverage(draft: CoverageDraft): boolean {
  return Boolean(draft.wholeArea) || draft.cities.length > 0 || draft.zips.length > 0 || draft.radius != null;
}

/** Coverage as sent with an application. */
export function coveragePayload(draft: CoverageDraft) {
  return {
    ...(draft.areaId ? { market_id: draft.areaId } : {}),
    whole_market: Boolean(draft.wholeArea),
    cities: draft.cities,
    zips: draft.zips,
    radius: draft.radius,
    radius_zip: draft.radius && draft.radiusZip ? draft.radiusZip : null,
  };
}

// ---------------------------------------------------------------- areas

export type CoveragePlace = { zip: string; city: string };

/** One service area a driver can set coverage for. */
export type CoverageArea = {
  id: string;
  name: string;
  stateCode: string;
  isHome: boolean;
  status: string;
  accountStatus: string;
  homeZip: string;
  saved: boolean;
  coverage: CoverageDraft;
  places: CoveragePlace[];
};

export type CoverageAreaRow = {
  market_id: string;
  name: string;
  state_code: string;
  places: [string, string][];
  is_home?: boolean;
  status?: string;
  account_status?: string;
  home_zip?: string | null;
  saved?: boolean;
  whole_market?: boolean;
  cities?: string[];
  zips?: string[];
  radius_miles?: number | null;
  radius_zip?: string | null;
};

export function coverageArea(row: CoverageAreaRow): CoverageArea {
  return {
    id: row.market_id,
    name: row.name,
    stateCode: row.state_code,
    isHome: row.is_home ?? true,
    status: row.status ?? "",
    accountStatus: row.account_status ?? "",
    homeZip: row.home_zip ?? "",
    saved: row.saved ?? false,
    coverage: {
      cities: row.cities ?? [],
      zips: row.zips ?? [],
      radius: row.radius_miles ?? null,
      radiusZip: row.radius_zip ?? "",
      wholeArea: row.whole_market ?? false,
      areaId: row.market_id,
    },
    places: (row.places ?? []).map(([zip, city]) => ({ zip, city })),
  };
}

export function areaCities(places: CoveragePlace[]): string[] {
  return [...new Set(places.map((place) => place.city))].sort((a, b) => a.localeCompare(b));
}

export function areaHasZip(area: CoverageArea, zip: string): boolean {
  return area.places.some((place) => place.zip === zip);
}

/** Whether "from my home" can be used. Older home areas without a ZIP measure from a zone center. */
export function canMeasureFromHome(area: CoverageArea): boolean {
  return area.isHome || areaHasZip(area, area.homeZip);
}

/** Drops choices that belong to a different area, for when an applicant changes their home ZIP. */
export function coverageForArea(draft: CoverageDraft, area: CoverageArea): CoverageDraft {
  const loadedFor = { areaId: area.id, forZip: area.homeZip };
  if (draft.areaId && draft.areaId !== area.id) return { ...defaultCoverage, ...loadedFor };
  const cities = new Set(area.places.map((place) => place.city));
  const zips = new Set(area.places.map((place) => place.zip));
  return {
    ...draft,
    ...loadedFor,
    cities: draft.cities.filter((city) => cities.has(city)),
    zips: draft.zips.filter((zip) => zips.has(zip)),
    radiusZip: zips.has(draft.radiusZip) ? draft.radiusZip : "",
  };
}

/** Explains what coverage means while the driver is waiting. */
export function coverageNote(area: CoverageArea): string | null {
  if (area.status === "paused") return `Driving in ${area.name} is paused. Your choices here are kept.`;
  if (area.status === "pending" || area.accountStatus === "pending_review" || area.accountStatus === "applied") {
    return "These are your preferred areas. Saving them doesn't give you access to take jobs.";
  }
  return null;
}

function areaSummary(area: CoverageArea): string {
  if (area.coverage.wholeArea) return `All of ${area.name}`;
  const sorted = (list: string[]) => [...list].sort((a, b) => a.localeCompare(b));
  return coverageSummary({
    cities: sorted(area.coverage.cities),
    zips: sorted(area.coverage.zips),
    radiusMiles: area.coverage.radius,
  });
}

/** Same wording as the database summary. Undefined when the plain summary is enough. */
export function areasSummary(areas: CoverageArea[]): string | undefined {
  const shown = areas.filter((area) => hasCoverage(area.coverage));
  const several = shown.some((area) => !area.isHome);
  if (!several && !shown.some((area) => area.coverage.wholeArea)) return undefined;
  return shown
    .map((area) => (several && !area.coverage.wholeArea ? `${area.name}: ${areaSummary(area)}` : areaSummary(area)))
    .join("; ");
}

// ---------------------------------------------------------------- search

export const SEARCH_LIMIT = 8;

/** Exact matches first, then names that start with the text, then names that contain it. */
export function searchCities(cities: string[], query: string, chosen: string[] = []): string[] {
  const text = query.trim().toLowerCase();
  if (!text) return [];
  const rank = (city: string) => {
    const name = city.toLowerCase();
    return name === text ? 0 : name.startsWith(text) ? 1 : name.includes(text) ? 2 : 3;
  };
  return cities
    .filter((city) => !chosen.includes(city) && rank(city) < 3)
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** Finds ZIPs by their first digits or by city name. */
export function searchZips(places: CoveragePlace[], query: string, chosen: string[] = []): CoveragePlace[] {
  const text = query.trim().toLowerCase();
  if (!text) return [];
  const open = places.filter((place) => !chosen.includes(place.zip));
  if (/^\d+$/.test(text)) return open.filter((place) => place.zip.startsWith(text));
  const order = new Map(searchCities(areaCities(open), text).map((city, index) => [city, index]));
  return open
    .filter((place) => order.has(place.city))
    .sort((a, b) => (order.get(a.city) ?? 0) - (order.get(b.city) ?? 0) || a.zip.localeCompare(b.zip));
}
