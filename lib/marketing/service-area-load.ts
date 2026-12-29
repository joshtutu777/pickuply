import "server-only";

import { createClient } from "@supabase/supabase-js";
import { cacheLife } from "next/cache";
import { supabaseProjectUrl } from "@/lib/supabase/project-url";
import type { ServiceAreaMarket } from "./service-area";

const columns = "slug, name, legacy_operating, recruitment_open, requests_open, paid_bookings_open, campaign_tag";

/** Reads public market rows with the anon key and no cookies, so the result can be cached. */
async function readMarkets(): Promise<ServiceAreaMarket[] | null> {
  const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!rawUrl || !anonKey) return null;
  try {
    const supabase = createClient(supabaseProjectUrl(rawUrl), anonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const signal = AbortSignal.timeout(5000);
    const read = (selected: string) =>
      supabase
        .from("markets")
        .select(selected)
        .order("legacy_operating", { ascending: false })
        .order("name")
        .abortSignal(signal);

    let { data, error } = await read(`${columns}, public_name`);
    // 42703 is an unknown column: the database does not have migration 0193 yet.
    if (error?.code === "42703") ({ data, error } = await read(columns));
    if (error || !data || data.length === 0) return null;
    return data as unknown as ServiceAreaMarket[];
  } catch {
    return null;
  }
}

/** Markets for the prerendered homepage. A failed read returns null and is retried sooner. */
export async function loadServiceAreaMarkets(): Promise<ServiceAreaMarket[] | null> {
  "use cache";
  const markets = await readMarkets();
  // Local development and browser tests see market changes within seconds.
  if (markets && process.env.NODE_ENV === "development") cacheLife({ stale: 300, revalidate: 1, expire: 600 });
  else if (markets) cacheLife({ stale: 300, revalidate: 300, expire: 86400 });
  else {
    console.warn("service_area_markets_unavailable");
    cacheLife("minutes");
  }
  return markets;
}
