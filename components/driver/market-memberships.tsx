import Link from "next/link";
import { requestMarket } from "@/app/driver/markets/actions";
import { PendingButton } from "@/components/pending-button";
import { marketAwaitingLaunch, noGuaranteeLine, prelaunchHeadline, prelaunchMembershipNote } from "@/lib/driver/prelaunch";
import { coverageHref, coveragePromptCopy } from "@/lib/driver/coverage-prompt";
import { loadCoveragePrompts } from "@/lib/driver/coverage-prompt-load";
import { marketPublicName } from "@/lib/markets/status";
import { loadStatusMarkets } from "@/lib/markets/status-load";
import { credentialColumns, credentialLabel, type Credential, type Requirement } from "@/lib/markets/admin";
import { membershipLabel } from "@/lib/markets/rules";
import { createClient } from "@/lib/supabase/server";
import { zonedDateISO } from "@/lib/time/zone";

/** Hidden while Georgia is the only market this driver can see. */
export async function MarketMemberships({
  driverId,
  approved,
  saved,
  error,
}: {
  driverId: string;
  approved: boolean;
  saved: boolean;
  error: string | null;
}) {
  const supabase = await createClient();
  const [markets, members] = await Promise.all([
    loadStatusMarkets(),
    supabase.from("driver_markets").select("market_id, status, review_note").eq("driver_id", driverId),
  ]);
  if (!markets || members.error) {
    return <p role="alert" className="mt-6 text-base text-danger">Your service areas could not be loaded. Refresh to try again.</p>;
  }
  const rows = members.data ?? [];
  const mine = markets.filter((market) => rows.some((row) => row.market_id === market.id));
  const open = approved
    ? markets.filter((market) => market.recruitment_open && !rows.some((row) => row.market_id === market.id))
    : [];
  if ([...mine, ...open].every((market) => market.legacy_operating)) return null;

  const [readiness, requirements, credentials, coverageNeeded] = await Promise.all([
    supabase.rpc("driver_market_readiness", { target_driver: driverId }),
    supabase.from("market_document_requirements").select("*").eq("required", true).order("requirement"),
    supabase.from("driver_market_credentials").select(credentialColumns).eq("driver_id", driverId),
    approved ? loadCoveragePrompts(driverId) : [],
  ]);
  if (readiness.error || requirements.error || credentials.error) {
    return <p role="alert" className="mt-6 text-base text-danger">Your service areas could not be loaded. Refresh to try again.</p>;
  }
  const ready = (readiness.data ?? []) as { market_id: string; credentials_ok: boolean }[];

  return (
    <section id="markets" aria-label="Where I can drive" className="mt-6 space-y-4 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
      <h2 className="font-display text-2xl font-semibold text-ink">Where I can drive</h2>
      {saved ? <p role="status" className="text-base text-ink">Request sent. Pickuply will review your documents for that area.</p> : null}
      {error ? <p role="alert" className="text-base text-danger">{error}</p> : null}
      <ul className="space-y-4">
        {mine.map((market) => {
          const row = rows.find((item) => item.market_id === market.id);
          const status = String(row?.status ?? "");
          const blocked = status === "approved" && !ready.find((item) => item.market_id === market.id)?.credentials_ok;
          const today = zonedDateISO(new Date(), market.timezone);
          const launchNote = marketAwaitingLaunch(market) ? prelaunchMembershipNote(marketPublicName(market), status) : null;
          const needed = blocked ? undefined : coverageNeeded?.find((prompt) => prompt.id === market.id);
          return (
            <li key={market.id} className="text-base text-ink">
              <p className="font-semibold">{market.name}</p>
              <p>{status === "follows_account" ? (approved ? "Approved" : "Follows your account status") : membershipLabel(status)}</p>
              {launchNote ? <p>{launchNote}</p> : null}
              {row?.review_note ? <p className="text-muted">{row.review_note}</p> : null}
              {needed ? (
                <>
                  <p className="mt-1">{coveragePromptCopy(needed).body}</p>
                  <Link href={coverageHref(needed.id)} className="inline-flex min-h-12 items-center font-semibold text-brand">
                    {coveragePromptCopy(needed).link}
                  </Link>
                </>
              ) : null}
              {blocked ? (
                <p className="font-semibold text-danger">
                  You cannot take new jobs here until your documents are current and reviewed again.
                </p>
              ) : null}
              {status === "pending" || blocked ? (
                <ul className="mt-1 text-muted">
                  {((requirements.data ?? []) as Requirement[])
                    .filter((need) => need.market_id === market.id)
                    .map((need) => (
                      <li key={need.requirement}>
                        {need.label}:{" "}
                        {credentialLabel(
                          ((credentials.data ?? []) as Credential[]).find(
                            (item) => item.market_id === market.id && item.requirement === need.requirement,
                          ),
                          today,
                        )}
                      </li>
                    ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
      {open.map((market) => (
        <form key={market.id} action={requestMarket}>
          <input type="hidden" name="marketId" value={market.id} />
          {marketAwaitingLaunch(market) ? (
            <p className="mb-2 text-base text-ink">
              {prelaunchHeadline(marketPublicName(market))} You can ask to join ahead of our launch. {noGuaranteeLine}
            </p>
          ) : null}
          <PendingButton
            idle={`Ask to drive in ${market.name}`}
            pendingLabel="Sending"
            className="inline-flex min-h-12 w-full items-center justify-center rounded-full bg-brand px-6 text-base font-semibold text-white"
          />
        </form>
      ))}
    </section>
  );
}
