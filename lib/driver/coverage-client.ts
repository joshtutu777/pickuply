import { createClient } from "@/lib/supabase/client";
import { coverageArea, type CoverageArea, type CoverageAreaRow, type CoverageDraft } from "./coverage";
import { HOME_ZIP_MESSAGES, homeZipResult, type HomeZipResult } from "./home-zip";

/** Looks up one ZIP in Pickuply's own table. Google is not involved. */
export async function lookUpHomeZip(zip: string): Promise<HomeZipResult> {
  const { data, error } = await createClient()
    .from("market_zips")
    .select("zip, city, markets!inner(state_code, recruitment_open)")
    .eq("zip", zip)
    .maybeSingle();
  if (error) return { kind: "failed", message: HOME_ZIP_MESSAGES.failed };
  if (!data) return homeZipResult(null);
  const market = data.markets as unknown as { state_code: string; recruitment_open: boolean };
  return homeZipResult({ zip: data.zip, city: data.city, stateCode: market.state_code, recruiting: market.recruitment_open });
}

/** The area for an applicant's ZIP. `area` is null when that ZIP is not recruiting. */
export async function loadSignupArea(zip: string): Promise<{ area: CoverageArea | null } | null> {
  const { data, error } = await createClient().rpc("signup_coverage_area", { home_zip: zip });
  if (error) return null;
  return { area: data ? { ...coverageArea(data as CoverageAreaRow), homeZip: zip } : null };
}

export async function loadMyAreas(): Promise<CoverageArea[] | null> {
  const { data, error } = await createClient().rpc("my_coverage_areas");
  if (error) return null;
  return ((data ?? []) as CoverageAreaRow[]).map(coverageArea);
}

/** Returns an error message, or null when saved. */
export async function saveAreaCoverage(areaId: string, draft: CoverageDraft): Promise<string | null> {
  const { error } = await createClient().rpc("save_market_coverage", {
    target_market: areaId,
    whole: Boolean(draft.wholeArea),
    cities: draft.cities,
    zips: draft.zips,
    radius: draft.radius,
    radius_from_zip: draft.radius && draft.radiusZip ? draft.radiusZip : null,
  });
  return error?.message ?? null;
}
