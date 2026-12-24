import { parseDollarsToCents } from "@/lib/money";

export const tipMinimumCents = 100;
export const tipMaximumCents = 20000;
export const suggestedTipCents = [500, 1000, 2000, 2500] as const;
export const tipWindowDays = 7;

export function tipAmountCents(value: string | number | null | undefined): number | null {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= tipMinimumCents && value <= tipMaximumCents ? value : null;
  }
  const cents = parseDollarsToCents(String(value ?? ""));
  if (cents == null || cents < tipMinimumCents || cents > tipMaximumCents) return null;
  return cents;
}

export function tipWindowOpen(confirmedAt: string | null | undefined, nowMs = Date.now()): boolean {
  if (!confirmedAt) return false;
  const confirmed = new Date(confirmedAt).getTime();
  if (!Number.isFinite(confirmed)) return false;
  return confirmed >= nowMs - tipWindowDays * 24 * 60 * 60 * 1000;
}
