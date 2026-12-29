import "server-only";

import { marketColumns, type Market } from "@/lib/markets/rules";
import { createClient } from "@/lib/supabase/server";

export type StatusMarket = Market & {
  campaign_tag: string | null;
  public_name?: string | null;
  driver_approval_authorized?: boolean;
};

/**
 * Every market, Georgia first, with the fields lib/markets/status.ts uses.
 * Returns null when markets cannot be read. Reads cookies, so call it inside
 * a Suspense boundary on public pages.
 */
export async function loadStatusMarkets(): Promise<StatusMarket[] | null> {
  const supabase = await createClient();
  const read = (columns: string) =>
    supabase.from("markets").select(columns).order("legacy_operating", { ascending: false }).order("name");

  const base = `${marketColumns}, campaign_tag`;
  let { data, error } = await read(`${base}, public_name, driver_approval_authorized`);
  // 42703 is an unknown column: the database does not have migration 0193 yet.
  if (error?.code === "42703") ({ data, error } = await read(base));
  return error ? null : ((data ?? []) as unknown as StatusMarket[]);
}
