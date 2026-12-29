import { quietWindow, resolveNyWall } from "../communications/sms";
import { defaultTimeZone, resolveWallTime } from "../time/zone";

/**
 * Promotional texts go out from 8:00 AM up to 9:00 PM in every time zone of
 * the audience. The database works out the zones (migration 0197) and applies
 * the same rule. An empty list means Eastern, as before.
 */

const zoneNames: Record<string, string> = {
  "America/New_York": "Eastern",
  "America/Detroit": "Eastern",
  "America/Chicago": "Central",
  "America/Denver": "Mountain",
  "America/Boise": "Mountain",
  "America/Phoenix": "Arizona",
  "America/Los_Angeles": "Pacific",
  "America/Anchorage": "Alaska",
  "Pacific/Honolulu": "Hawaii",
};

export function zoneName(zone: string): string {
  return zoneNames[zone] ?? zone;
}

function knownZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Each zone once, Eastern first. The first zone is the clock the admin types in. */
export function zoneList(zones: unknown): string[] {
  const unique = [...new Set(Array.isArray(zones) ? zones.filter(knownZone) : [])];
  if (unique.length === 0) return [defaultTimeZone];
  return unique.sort((a, b) => (a === defaultTimeZone ? -1 : b === defaultTimeZone ? 1 : a < b ? -1 : 1));
}

export function entryZone(zones: string[]): string {
  return zoneList(zones)[0];
}

export function easternOnly(zones: string[]): boolean {
  const list = zoneList(zones);
  return list.length === 1 && list[0] === defaultTimeZone;
}

/** "Eastern", or "Eastern and Central". */
export function zoneNamesLabel(zones: string[]): string {
  const names = zoneList(zones).map(zoneName);
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The next moment every zone is open. sendAt is null when the zones share no open hours. */
export function sendWindow(at: Date, zones: string[]): { allowed: boolean; sendAt: Date | null } {
  const list = zoneList(zones);
  let candidate = at;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    let moved = false;
    for (const zone of list) {
      const window = quietWindow(candidate, zone);
      if (window.allowed) continue;
      candidate = window.sendAt;
      moved = true;
    }
    if (!moved) return { allowed: candidate === at, sendAt: candidate };
  }
  return { allowed: false, sendAt: null };
}

export function closedWindowError(zones: string[]): string {
  const list = zoneList(zones);
  if (list.length === 1) return `Choose a time between 8:00 AM and 9:00 PM ${zoneName(list[0])}.`;
  return `Choose a time between 8:00 AM and 9:00 PM in every recipient's time zone (${zoneNamesLabel(list)}).`;
}

/** Reads a date and clock time typed in one zone. */
export function resolveEntryTime(date: string, time: string, zone: string): { utc: Date } | { error: "invalid" | "ambiguous" | "missing" } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const clock = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match || !clock) return { error: "invalid" };
  const parts = [Number(match[1]), Number(match[2]), Number(match[3]), Number(clock[1]), Number(clock[2])] as const;
  if (zone === defaultTimeZone) return resolveNyWall(...parts);
  const resolved = resolveWallTime(...parts, zone);
  return "error" in resolved ? { error: resolved.error } : resolved;
}

function oneLabel(date: Date, zone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(date);
}

/** One moment on each audience clock, such as "Tue, Jan 12, 9:00 AM EST (8:00 AM CST)". */
export function zonedLabel(date: Date, zones: string[]): string {
  const [first, ...rest] = zoneList(zones);
  if (rest.length === 0) return oneLabel(date, first);
  const others = rest.map((zone) =>
    new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(date),
  );
  return `${oneLabel(date, first)} (${others.join(", ")})`;
}

/** The note under the schedule fields. */
export function scheduleHint(zones: string[], promotional: boolean): string {
  const list = zoneList(zones);
  const name = zoneName(list[0]);
  const article = /^[AEIOU]/.test(name) ? "an" : "a";
  if (!promotional) return `Choose a date and ${article} ${name} time.`;
  if (list.length === 1) return `Choose a date and ${article} ${name} time between 8:00 AM and 9:00 PM.`;
  return `Choose a date and ${article} ${name} time. It must be between 8:00 AM and 9:00 PM in every time zone: ${zoneNamesLabel(list)}.`;
}

/** Explains the hours when an audience is not Eastern only. Null for Eastern only. */
export function zoneNotice(zones: string[]): string | null {
  const list = zoneList(zones);
  if (easternOnly(list)) return null;
  if (list.length === 1) {
    const name = zoneName(list[0]);
    return `Send times use ${name} time, the local time for this audience. Promotional texts go out between 8:00 AM and 9:00 PM ${name}.`;
  }
  return `This audience spans ${zoneNamesLabel(list)} time. Enter the time in ${zoneName(list[0])}. Promotional texts go out only while it is between 8:00 AM and 9:00 PM in every one of those time zones.`;
}

/** Identifies the audience a set of zones was looked up for. */
export function audienceZoneKey(purpose: string, audience: { kind: string; ids?: string[]; phone?: string; market_ids?: string[]; driver_status?: string }): string {
  const ids = [...(audience.ids ?? audience.market_ids ?? [])].map((id) => id.toLowerCase()).sort();
  return [purpose, audience.kind, ids.join(","), audience.phone ?? "", audience.driver_status ?? ""].join("|");
}
