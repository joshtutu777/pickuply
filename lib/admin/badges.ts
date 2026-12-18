import { needsAction, type AdminDriver, type AdminJob } from "@/lib/admin/ops";

/** The navigation counts. These use the same rules as the needs list. */
export function adminNavBadges(jobs: AdminJob[], drivers: AdminDriver[], now: number) {
  const needs = needsAction(jobs, drivers, now);
  return {
    needsAction: needs.length,
    requests: needs.filter((item) => item.kind === "request" || item.kind === "quote").length,
    drivers: needs.filter((item) => item.kind === "driver").length,
  };
}
