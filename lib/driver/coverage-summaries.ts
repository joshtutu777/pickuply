import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Summaries for drivers with whole-area or multi-area coverage, by driver id.
 * Other drivers are absent and keep the summary built from their cities, ZIPs, and radius.
 */
export async function loadCoverageSummaries(supabase: SupabaseClient, driverId?: string): Promise<Map<string, string>> {
  const { data } = await supabase.rpc("coverage_summaries", { target: driverId ?? null });
  return new Map(((data ?? []) as { driver_id: string; summary: string }[]).map((row) => [row.driver_id, row.summary]));
}
