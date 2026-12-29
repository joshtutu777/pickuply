import "server-only";

import { marketColumns, type Market } from "@/lib/markets/rules";
import { createClient } from "@/lib/supabase/server";

/** Every market, Georgia first. Returns null when markets cannot be read. */
export async function loadMarkets(): Promise<Market[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("markets")
    .select(marketColumns)
    .order("legacy_operating", { ascending: false })
    .order("name");
  return error ? null : ((data ?? []) as Market[]);
}

export type Membership = { market_id: string; status: string; is_home: boolean; review_note: string | null };

export async function loadMemberships(driverId: string): Promise<Membership[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("driver_markets")
    .select("market_id, status, is_home, review_note")
    .eq("driver_id", driverId);
  return (data ?? []) as Membership[];
}

/** Markets this driver belongs to, other than removed ones. */
export async function driverMarkets(driverId: string): Promise<Market[]> {
  const [markets, memberships] = await Promise.all([loadMarkets(), loadMemberships(driverId)]);
  const ids = new Set(memberships.filter((row) => row.status !== "removed").map((row) => row.market_id));
  return (markets ?? []).filter((market) => ids.has(market.id));
}
