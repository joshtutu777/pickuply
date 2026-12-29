import "server-only";

import { loadMemberships } from "@/lib/markets";
import { marketPublicName } from "@/lib/markets/status";
import { loadStatusMarkets } from "@/lib/markets/status-load";
import { createClient } from "@/lib/supabase/server";
import { prelaunchMarketFor } from "./prelaunch";

/** The market this driver is waiting on, or null. Null keeps the usual wording. */
export async function loadPrelaunchMarket(driverId: string): Promise<string | null> {
  const [markets, memberships] = await Promise.all([loadStatusMarkets(), loadMemberships(driverId)]);
  return prelaunchMarketFor(markets ?? [], memberships);
}

/**
 * Names of this driver's markets that require commercial delivery insurance.
 * Any required market insurance credential needs that coverage (see 0185).
 */
export async function loadCommercialInsuranceMarkets(driverId: string): Promise<string[]> {
  const supabase = await createClient();
  const [markets, memberships, needs] = await Promise.all([
    loadStatusMarkets(),
    loadMemberships(driverId),
    supabase.from("market_document_requirements").select("market_id").eq("requirement", "insurance").eq("required", true),
  ]);
  const mine = new Set(memberships.filter((row) => row.status !== "removed").map((row) => row.market_id));
  const required = new Set((needs.data ?? []).map((row) => row.market_id as string));
  return (markets ?? [])
    .filter((market) => !market.legacy_operating && mine.has(market.id) && required.has(market.id))
    .map((market) => marketPublicName(market));
}
