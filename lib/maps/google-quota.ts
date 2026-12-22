import { nextLosAngelesMidnight } from "./autocomplete";

type PauseKind = "autocomplete" | "details";

const pausedUntil: Record<PauseKind, number> = {
  autocomplete: 0,
  details: 0,
};

export function googlePlacesPaused(kind: PauseKind, now = Date.now()): boolean {
  return now < pausedUntil[kind];
}

/** Stops more Google calls of this kind until the daily quota window resets. */
export function pauseGooglePlaces(kind: PauseKind, now = Date.now()): void {
  pausedUntil[kind] = nextLosAngelesMidnight(now);
}

export function resetGooglePlacesPause(): void {
  pausedUntil.autocomplete = 0;
  pausedUntil.details = 0;
}
