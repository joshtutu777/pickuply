/**
 * Screen polls only. Payment deadlines, captures, transfers, payouts, and the
 * text scheduler do not use this. A failed screen waits longer. Server jobs
 * keep their own idempotent retries.
 */
export function nextPollDelay(baseMs: number, consecutiveFailures: number): number {
  const base = Number.isFinite(baseMs) && baseMs > 0 ? baseMs : 30_000;
  if (consecutiveFailures <= 0) return base;
  if (consecutiveFailures === 1) return Math.max(base, 15_000);
  return Math.max(base, 30_000);
}

/** Backup poll while Realtime is connected. The shorter interval is the fallback when it is not. */
export function pollInterval(realtimeReady: boolean, connectedMs: number, fallbackMs: number): number {
  const connected = Number.isFinite(connectedMs) && connectedMs > 0 ? connectedMs : fallbackMs;
  const fallback = Number.isFinite(fallbackMs) && fallbackMs > 0 ? fallbackMs : connected;
  return realtimeReady ? connected : fallback;
}

const realtimeUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const realtimeColumn = /^[a-z_]+$/;

/** A Realtime filter for the signed-in user. Anything that is not that user's id is rejected. */
export function realtimeEqualityFilter(column: string, userId: string): string | null {
  if (!realtimeColumn.test(column) || !realtimeUuid.test(userId)) return null;
  return `${column}=eq.${userId}`;
}
