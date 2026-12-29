export const defaultTimeZone = "America/New_York";

type Wall = { year: number; month: number; day: number; hour: number; minute: number };

const formatters = new Map<string, Intl.DateTimeFormat>();

function wallAt(at: Date, timeZone: string): Wall {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timeZone, format);
  }
  const parts = format.formatToParts(at);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  return { year: read("year"), month: read("month"), day: read("day"), hour: read("hour"), minute: read("minute") };
}

function wallMs(wall: Wall): number {
  return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
}

/**
 * Converts a local clock time to UTC. A time skipped in spring is "missing".
 * A time repeated in fall is "ambiguous" and also carries the later occurrence.
 */
export function resolveWallTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): { utc: Date } | { error: "missing" } | { error: "ambiguous"; later: Date } {
  const wanted = wallMs({ year, month, day, hour, minute });
  const dayMs = 86_400_000;
  const offsets = new Set(
    [wanted - dayMs, wanted + dayMs].map((probe) => probe - wallMs(wallAt(new Date(probe), timeZone))),
  );
  const matches = [...offsets]
    .map((offset) => wanted + offset)
    .filter((candidate) => wallMs(wallAt(new Date(candidate), timeZone)) === wanted)
    .sort((a, b) => a - b);
  if (matches.length === 0) return { error: "missing" };
  if (matches.length > 1) return { error: "ambiguous", later: new Date(matches[matches.length - 1]) };
  return { utc: new Date(matches[0]) };
}

/** The calendar day in a time zone, such as 2027-03-14. */
export function zonedDateISO(at: Date, timeZone: string): string {
  const wall = wallAt(at, timeZone);
  return `${wall.year}-${String(wall.month).padStart(2, "0")}-${String(wall.day).padStart(2, "0")}`;
}

/** Same rule as the database: skipped times are refused and repeated times use the later one. */
export function pickupInstant(day: string, clock: string, timeZone: string): Date | null {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const time = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(clock);
  if (!date || !time) return null;
  const resolved = resolveWallTime(Number(date[1]), Number(date[2]), Number(date[3]), Number(time[1]), Number(time[2]), timeZone);
  if ("utc" in resolved) return resolved.utc;
  return resolved.error === "ambiguous" ? resolved.later : null;
}

/** Reads the zone from a row loaded with `markets(timezone)`. */
export function embeddedTimeZone(markets: unknown): string {
  const row = (Array.isArray(markets) ? markets[0] : markets) as { timezone?: unknown } | null | undefined;
  return typeof row?.timezone === "string" && row.timezone ? row.timezone : defaultTimeZone;
}
