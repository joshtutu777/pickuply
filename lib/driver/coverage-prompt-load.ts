import "server-only";

import { loadMemberships } from "@/lib/markets";
import { loadStatusMarkets } from "@/lib/markets/status-load";
import { createClient } from "@/lib/supabase/server";
import { coverageArea, type CoverageAreaRow } from "./coverage";
import { coveragePrompts, isApprovedExtraArea, type CoveragePrompt } from "./coverage-prompt";
import { marketAwaitingLaunch } from "./prelaunch";

/** Areas this driver still needs to set up. Null when that could not be read. */
export async function loadCoveragePrompts(driverId: string): Promise<CoveragePrompt[] | null> {
  const memberships = await loadMemberships(driverId);
  // Most drivers have only their home area, so stop early.
  if (!memberships.some((row) => isApprovedExtraArea(row.status, row.is_home))) return [];
  const supabase = await createClient();
  const [areas, markets] = await Promise.all([supabase.rpc("my_coverage_areas"), loadStatusMarkets()]);
  if (areas.error) return null;
  const waiting = (markets ?? []).filter(marketAwaitingLaunch).map((market) => market.id);
  return coveragePrompts(((areas.data ?? []) as CoverageAreaRow[]).map(coverageArea), waiting);
}

/** Ids of this driver's areas that have not launched, for the wording on /driver/areas. */
export async function loadAreasAwaitingLaunch(driverId: string): Promise<string[]> {
  const memberships = await loadMemberships(driverId);
  const extra = new Set(memberships.filter((row) => isApprovedExtraArea(row.status, row.is_home)).map((row) => row.market_id));
  if (extra.size === 0) return [];
  const markets = (await loadStatusMarkets()) ?? [];
  return markets.filter((market) => extra.has(market.id) && marketAwaitingLaunch(market)).map((market) => market.id);
}
