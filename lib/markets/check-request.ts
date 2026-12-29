"use server";

import { createClient } from "@/lib/supabase/server";
import { areaZip, requestMarketProblem, type ZipMarket } from "./rules";

/**
 * Server check before a new request is saved. The database enforces the same
 * rules, so a failed lookup here leaves the decision to the database.
 */
export async function checkRequestMarket(
  requestId: string,
  pickupArea: string,
  dropoffArea: string | null,
): Promise<string | null> {
  const supabase = await createClient();
  const pickupZip = areaZip(pickupArea);
  const dropoffZip = areaZip(dropoffArea);
  const zips = [pickupZip, dropoffZip].filter((zip): zip is string => zip !== null);
  const [found, others, saved] = await Promise.all([
    supabase.from("market_zips").select("zip, markets!inner(id, legacy_operating, requests_open)").in("zip", zips),
    supabase.from("markets").select("id").eq("legacy_operating", false).or("recruitment_open.eq.true,requests_open.eq.true").limit(1),
    supabase.from("jobs").select("id").eq("id", requestId).maybeSingle(),
  ]);
  if (found.error || others.error || saved.error || saved.data) return null;
  const marketOf = (zip: string | null) =>
    (found.data.find((row) => row.zip === zip)?.markets as unknown as ZipMarket | undefined) ?? null;
  return requestMarketProblem({
    pickupZip,
    pickup: marketOf(pickupZip),
    needsDropoff: dropoffArea !== null,
    dropoffZip,
    dropoff: marketOf(dropoffZip),
    onlyGeorgia: others.data.length === 0,
  });
}
