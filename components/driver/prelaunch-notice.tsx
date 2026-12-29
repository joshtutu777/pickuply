"use client";

import { useEffect, useState } from "react";
import { marketAwaitingLaunch, noGuaranteeLine, prelaunchMessage } from "@/lib/driver/prelaunch";
import { marketPublicName, type MarketNameInput, type MarketStageInput } from "@/lib/markets/status";
import { createClient } from "@/lib/supabase/client";

/** Shown on the application when the chosen home area has not launched. */
export function PrelaunchNotice({ marketName, className = "" }: { marketName: string; className?: string }) {
  return (
    <div role="status" className={`rounded-2xl bg-brand-soft p-4 text-base leading-relaxed text-ink ${className}`.trim()}>
      <p className="font-semibold">{prelaunchMessage(marketName)}</p>
      <p className="mt-1">{noGuaranteeLine}</p>
    </div>
  );
}

type ZipMarket = MarketStageInput & MarketNameInput & { driver_approval_authorized?: boolean };

async function waitingMarket(zip: string): Promise<string | null> {
  const supabase = createClient();
  const read = (columns: string) =>
    supabase.from("market_zips").select(`markets!inner(${columns})`).eq("zip", zip).eq("markets.recruitment_open", true).maybeSingle();
  const base = "slug, name, legacy_operating, recruitment_open, requests_open";
  let { data, error } = await read(`${base}, public_name, driver_approval_authorized`);
  // 42703 is an unknown column: the database does not have migration 0193 yet.
  if (error?.code === "42703") ({ data, error } = await read(base));
  const market = (data as { markets?: ZipMarket } | null)?.markets;
  return market && marketAwaitingLaunch(market) ? marketPublicName(market) : null;
}

/** The same notice, chosen by the applicant's home ZIP. Renders nothing for Georgia. */
export function HomeZipPrelaunchNotice({ zip }: { zip: string }) {
  const [found, setFound] = useState<{ zip: string; name: string | null } | null>(null);
  useEffect(() => {
    if (!/^\d{5}$/.test(zip)) return;
    let cancelled = false;
    void waitingMarket(zip).then((name) => {
      if (!cancelled) setFound({ zip, name });
    });
    return () => {
      cancelled = true;
    };
  }, [zip]);
  return found?.zip === zip && found.name ? <PrelaunchNotice marketName={found.name} /> : null;
}
