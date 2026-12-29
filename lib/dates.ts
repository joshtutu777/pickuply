import { zonedDateISO } from "./time/zone";

export const bookingWindowDays = 6;

/** The first bookable day. Without a market zone this stays the device's own day. */
export function bookingToday(timeZone?: string | null, now = new Date()): string {
  return timeZone ? zonedDateISO(now, timeZone) : localDateISO(now);
}

export function localDateISO(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function addDays(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() + days);
  return localDateISO(date);
}

export function isWithinBookingWindow(isoDate: string, today = localDateISO()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return false;
  const latest = addDays(today, bookingWindowDays);
  return isoDate >= today && isoDate <= latest;
}
