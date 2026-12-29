import type { Metadata } from "next";
import { Suspense } from "react";
import { cancelSmsCampaign, updateSmsCampaign } from "@/app/admin/sms/actions";
import { SmsSectionNav } from "@/components/admin/sms-section";
import { LoadingMain } from "@/components/loading-main";
import { requireAdmin } from "@/lib/auth/session";
import { loadMarkets } from "@/lib/markets";
import { savedAudienceRule, smsMarket } from "@/lib/sms/market-audience";
import { easternOnly, entryZone, scheduleHint, zoneList, zoneName, zonedLabel } from "@/lib/sms/send-window";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: { absolute: "Scheduled texts · Pickuply Admin" } };
const field = "mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4";

export default function ScheduledPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <Suspense fallback={<LoadingMain />}>
      <Scheduled searchParams={searchParams} />
    </Suspense>
  );
}

async function Scheduled({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdmin("/admin/sms/scheduled");
  const query = await searchParams;
  const error = typeof query.error === "string" ? query.error : "";
  const supabase = await createClient();
  const { data, error: loadError } = await supabase
    .from("sms_campaigns")
    .select("id, body, purpose, audience, status, scheduled_for, estimated_count")
    .in("status", ["scheduled", "sending"])
    .order("scheduled_for", { ascending: true })
    .limit(30);
  const rows = data ?? [];
  const markets = ((await loadMarkets()) ?? []).map(smsMarket);
  const zonesById = new Map<string, string[] | null>(
    await Promise.all(
      rows.map(async (row) => {
        const { data: zones, error: zoneError } = await supabase.rpc("admin_sms_time_zones", { purpose: row.purpose, audience: row.audience });
        // A database before 0197 uses Eastern.
        return [row.id as string, zoneError && zoneError.code !== "PGRST202" ? null : zoneList(zones)] as const;
      }),
    ),
  );

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8">
      <p className="text-sm font-semibold tracking-wide text-brand uppercase">Admin</p>
      <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-ink">Scheduled</h1>
      <p className="mt-3 text-base text-ink">Each time is shown in the local time zone of its audience. Promotional texts wait until it is between 8:00 AM and 9:00 PM for every recipient. Driver audiences are counted again at send time. Cancel a text before that time to stop it.</p>
      <SmsSectionNav current="scheduled" />
      {error ? <p role="alert" className="mt-4 text-base text-danger">{error}</p> : null}
      {query.saved === "morning" ? (
        <p className="mt-4 text-base font-semibold text-ink">This text is scheduled. It waits until the time you confirmed.</p>
      ) : query.saved ? (
        <p className="mt-4 text-base font-semibold text-ink">Saved.</p>
      ) : null}
      {loadError ? <p role="alert" className="mt-4 text-base text-danger">Scheduled texts could not be loaded.</p> : null}
      {!loadError && rows.length === 0 ? <p className="mt-6 text-base text-muted">Nothing is waiting.</p> : null}
      <ul className="mt-4 grid gap-4">
        {rows.map((row) => {
          const zones = zonesById.get(row.id) ?? null;
          const zone = entryZone(zones ?? []);
          const name = zoneName(zone);
          return (
          <li key={row.id} className="rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
            <p className="font-semibold text-ink">{row.status === "sending" ? "Sending" : zonedLabel(new Date(row.scheduled_for), zones ?? [])}</p>
            <p className="mt-1 text-sm text-muted">{savedAudienceRule(row.audience, markets, true)} · about {row.estimated_count ?? 0} when it was saved · {row.purpose}</p>
            <p className="mt-2 text-base text-ink">{row.body}</p>
            {row.status === "scheduled" ? (
              <div className="mt-3 grid gap-3">
                {zones ? (
                <form action={updateSmsCampaign} className="grid gap-2">
                  <input type="hidden" name="id" value={row.id} />
                  <input type="hidden" name="purpose" value={row.purpose} />
                  <input type="hidden" name="delivery" value="later" />
                  <input type="hidden" name="timeZone" value={zone} />
                  <label className="font-semibold text-ink">Message<textarea name="body" required defaultValue={row.body} className={`${field} min-h-24 py-3`} /></label>
                  <label className="font-semibold text-ink">{name} date<input name="date" type="date" required className={field} /></label>
                  <label className="font-semibold text-ink">{name} time<input name="time" type="time" required className={field} /></label>
                  {row.purpose === "promotional" && !easternOnly(zones) ? <p className="text-sm text-muted">{scheduleHint(zones, true)}</p> : null}
                  <button type="submit" className="inline-flex min-h-12 items-center font-semibold text-brand">Save changes</button>
                </form>
                ) : (
                  <p role="alert" className="text-base text-danger">The time zone for this text could not be checked, so it is shown in Eastern time. Reload the page to edit it.</p>
                )}
                <form action={cancelSmsCampaign}>
                  <input type="hidden" name="id" value={row.id} />
                  <button type="submit" className="inline-flex min-h-12 items-center font-semibold text-danger">Cancel</button>
                </form>
              </div>
            ) : null}
          </li>
          );
        })}
      </ul>
    </main>
  );
}
