import { nextPollDelay } from "@/lib/ui/poll-backoff";

function pageIsVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

/**
 * Repeats a screen read while the tab is visible. A hidden tab waits, then
 * reads once when it is opened. Failures wait 15 seconds, then 30.
 * The callback returns false when the read did not succeed.
 */
export function startVisiblePoll(
  baseMs: number | (() => number),
  task: () => Promise<boolean>,
  initialDelay?: number,
): () => void {
  let stopped = false;
  let timer = 0;
  let failures = 0;
  const currentBase = () => {
    const value = typeof baseMs === "function" ? baseMs() : baseMs;
    return Number.isFinite(value) && value > 0 ? value : 30_000;
  };

  const schedule = (delay: number) => {
    timer = window.setTimeout(() => {
      void run();
    }, delay);
  };

  const run = async () => {
    if (stopped) return;
    if (!pageIsVisible()) {
      schedule(currentBase());
      return;
    }
    try {
      const ok = await task();
      failures = ok ? 0 : failures + 1;
    } catch {
      failures += 1;
    }
    if (!stopped) schedule(nextPollDelay(currentBase(), failures));
  };

  const onVisible = () => {
    if (!pageIsVisible()) return;
    window.clearTimeout(timer);
    failures = 0;
    void run();
  };

  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onVisible);
  schedule(initialDelay ?? currentBase());

  return () => {
    stopped = true;
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("focus", onVisible);
  };
}
