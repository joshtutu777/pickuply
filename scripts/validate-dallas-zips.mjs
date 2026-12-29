// Builds the initial Dallas-Fort Worth ZIP list from Census 2020 ZCTA geography
// and GeoNames postal place names. A ZIP is selected from its Census county
// overlap and its Census internal point. City names and ZIP prefixes alone never select a ZIP.
//
// PICKUPLY_GEO_DIR must contain:
//   US/US.txt                     https://download.geonames.org/export/zip/US.zip
//   zcta_county.txt               Census 2020 ZCTA-to-county relationship file
//   gaz/2020_Gaz_zcta_national.txt Census 2020 ZCTA gazetteer

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const geoDir = process.env.PICKUPLY_GEO_DIR;
if (!geoDir) {
  console.error("Set PICKUPLY_GEO_DIR to the folder with US/US.txt, zcta_county.txt, and gaz/2020_Gaz_zcta_national.txt");
  process.exit(1);
}

const dallasCounty = "48113";
// Counties that touch Dallas County: Collin, Denton, Ellis, Kaufman, Rockwall, Tarrant.
const ringCounties = new Set(["48085", "48121", "48139", "48257", "48397", "48439"]);
const downtown = { lat: 32.7767, lng: -96.797 };
const maxRingMiles = 30;
const excludedPlaces = new Set(["fort worth", "arlington", "plano", "frisco"]);
const closeInPlaces = new Set([
  "dallas",
  "irving",
  "garland",
  "richardson",
  "mesquite",
  "grand prairie",
  "carrollton",
  "farmers branch",
  "addison",
  "university park",
  "highland park",
]);
const excludedZips = new Map([["75261", "DFW International Airport, entirely in Tarrant County"]]);

const read = (name) => readFileSync(resolve(geoDir, name), "utf8").split(/\r?\n/).filter((line) => line.trim());

const geonames = read("US/US.txt")
  .map((line) => {
    const cols = line.split("\t");
    return { zip: cols[1], city: cols[2], state: cols[4], county: cols[5] };
  })
  .filter((row) => row.state === "TX" && /^\d{5}$/.test(row.zip));

const countyByZip = new Map();
for (const line of read("zcta_county.txt").slice(1)) {
  const cols = line.split("|");
  const zip = cols[1];
  const county = cols[9];
  if (!/^\d{5}$/.test(zip) || !/^\d{5}$/.test(county)) continue;
  const parts = countyByZip.get(zip) ?? [];
  parts.push({ county, name: cols[10], land: Number(cols[16] || 0), total: Number(cols[3] || 0) });
  countyByZip.set(zip, parts);
}

const points = new Map();
for (const line of read("gaz/2020_Gaz_zcta_national.txt").slice(1)) {
  const cols = line.split("\t").map((col) => col.trim());
  points.set(cols[0], { lat: Number(cols[5]), lng: Number(cols[6]) });
}

function miles(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

const round = (value, digits) => Number(value.toFixed(digits));
const selected = new Map();
const rejected = new Map();

for (const row of geonames) {
  if (selected.has(row.zip) || rejected.has(row.zip)) continue;
  const place = row.city.trim().toLowerCase();
  const parts = [...(countyByZip.get(row.zip) ?? [])].sort((a, b) => b.land - a.land);
  const primary = parts[0];
  const point = points.get(row.zip);
  const candidate = row.county === "Dallas" || closeInPlaces.has(place) || parts.some((part) => part.county === dallasCounty);
  const reject = (reason) => rejected.set(row.zip, { zip: row.zip, city: row.city, reason });

  if (excludedPlaces.has(place)) {
    reject("later-boundary city");
    continue;
  }
  if (!candidate) continue;
  if (excludedZips.has(row.zip)) {
    reject(excludedZips.get(row.zip));
    continue;
  }
  if (!primary || !point) {
    reject("no Census ZCTA (PO box or single-organization ZIP)");
    continue;
  }
  const distance = miles(downtown, point);
  const inCounty = primary.county === dallasCounty;
  const inRing = closeInPlaces.has(place) && ringCounties.has(primary.county) && distance <= maxRingMiles;
  if (!inCounty && !inRing) {
    reject(`mostly in ${primary.name} and outside the named close-in cities`);
    continue;
  }
  const dallasLand = parts.find((part) => part.county === dallasCounty)?.land ?? 0;
  selected.set(row.zip, {
    zip: row.zip,
    city: row.city,
    lat: round(point.lat, 4),
    lng: round(point.lng, 4),
    primaryCounty: primary.county,
    primaryCountyName: primary.name,
    dallasCountyLandShare: primary.total > 0 ? round(dallasLand / primary.total, 3) : 0,
    milesFromDowntown: round(distance, 1),
    basis: inCounty ? "dallas-county" : "close-in-city",
  });
}

const byZip = (a, b) => a.zip.localeCompare(b.zip);
const rows = [...selected.values()].sort(byZip);
const out = {
  source: {
    geonames: "https://download.geonames.org/export/zip/US.zip",
    censusCounties: "https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_county20_natl.txt",
    censusPoints: "https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2020_Gazetteer/2020_Gaz_zcta_national.zip",
    dallasCountyFips: dallasCounty,
  },
  rule: "Census ZCTA whose largest land share is in Dallas County, or a named close-in city in a neighboring county within 30 miles of downtown Dallas. Fort Worth, Arlington, Plano, and Frisco wait for a later boundary change.",
  selectedCount: rows.length,
  selected: rows,
  rejected: [...rejected.values()].sort(byZip),
};

const dest = resolve(process.cwd(), "docs", "dallas-zip-validation.json");
writeFileSync(dest, `${JSON.stringify(out, null, 2)}\n`);
console.log(`selected ${rows.length} Dallas-Fort Worth ZIPs`);
