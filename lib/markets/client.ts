"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { hasOtherMarket, marketColumns, searchableMarkets, type Market, type PlacePurpose } from "./rules";

/** Markets an address search may use. Empty until loaded, which keeps the Georgia wording. */
export function useSearchableMarkets(purpose: PlacePurpose): Market[] {
  const [markets, setMarkets] = useState<Market[]>([]);
  useEffect(() => {
    let cancelled = false;
    void createClient()
      .from("markets")
      .select(marketColumns)
      .then(({ data }) => {
        if (!cancelled) setMarkets(searchableMarkets((data ?? []) as Market[], purpose));
      });
    return () => {
      cancelled = true;
    };
  }, [purpose]);
  return markets;
}

/** The market for a ZIP. Only looked up when more than Georgia is available. */
export function useZipMarket(zip: string, markets: Market[]): Market | null {
  const [found, setFound] = useState<{ zip: string; marketId: string } | null>(null);
  const code = zip.trim();
  const wanted = hasOtherMarket(markets) && /^\d{5}$/.test(code);
  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    void createClient()
      .from("market_zips")
      .select("market_id")
      .eq("zip", code)
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled) setFound(data ? { zip: code, marketId: data.market_id } : null);
      });
    return () => {
      cancelled = true;
    };
  }, [code, wanted]);
  if (!wanted || found?.zip !== code) return null;
  return markets.find((market) => market.id === found.marketId) ?? null;
}

/** City names for the markets a driver covers. */
export async function coverageCities(homeZip?: string): Promise<{ cities: string[]; multiMarket: boolean } | null> {
  const supabase = createClient();
  let markets: Market[] = [];
  if (homeZip !== undefined) {
    if (/^\d{5}$/.test(homeZip)) {
      const { data } = await supabase
        .from("market_zips")
        .select(`markets!inner(${marketColumns})`)
        .eq("zip", homeZip)
        .eq("markets.recruitment_open", true)
        .maybeSingle();
      if (data) markets = [data.markets as unknown as Market];
    }
  } else {
    const { data } = await supabase
      .from("driver_markets")
      .select(`markets!inner(${marketColumns})`)
      .neq("status", "removed");
    markets = (data ?? []).map((row) => row.markets as unknown as Market);
  }
  const multiMarket = hasOtherMarket(markets);
  // One request per market stays under the 1000 row limit.
  const results = await Promise.all(
    multiMarket
      ? markets.map((market) => supabase.from("market_zips").select("city").eq("market_id", market.id).limit(1000))
      : [supabase.from("ga_zip_centroids").select("city").limit(2000)],
  );
  if (results.some((result) => result.error)) return null;
  const names = results.flatMap((result) => (result.data ?? []).map((row) => row.city as string));
  return { cities: [...new Set(names)].sort((a, b) => a.localeCompare(b)), multiMarket };
}
