import { reviewDriverMarket, reviewMarketCredential } from "@/app/admin/markets/actions";
import { Check, Choice, Field, Fold, reviewChoices, Save } from "@/components/admin/market-fields";
import { stageAuthorized, stageBlockedMessage } from "@/lib/markets/launch-stages";
import { loadStatusMarkets } from "@/lib/markets/status-load";
import { credentialColumns, credentialLabel, reusesDriverDocument, type Credential, type Requirement } from "@/lib/markets/admin";
import { membershipLabel } from "@/lib/markets/rules";
import { createClient } from "@/lib/supabase/server";
import { formatUsWhen } from "@/lib/time/when";
import { zonedDateISO } from "@/lib/time/zone";

type Member = { market_id: string; status: string; is_home: boolean; review_note: string | null };

export async function DriverMarkets({
  driverId,
  accountStatus,
  locationReview,
  onFile,
}: {
  driverId: string;
  accountStatus: string;
  locationReview: boolean;
  onFile: Record<string, { present: boolean; expires: string | null }>;
}) {
  const supabase = await createClient();
  const [markets, members, readiness, requirements, credentials, history] = await Promise.all([
    loadStatusMarkets(),
    supabase.from("driver_markets").select("market_id, status, is_home, review_note").eq("driver_id", driverId),
    supabase.rpc("driver_market_readiness", { target_driver: driverId }),
    supabase.from("market_document_requirements").select("*").order("requirement"),
    supabase.from("driver_market_credentials").select(credentialColumns).eq("driver_id", driverId),
    supabase
      .from("driver_market_history")
      .select("id, market_id, requirement, decision, expires_on, note, created_at")
      .eq("driver_id", driverId)
      .order("seq", { ascending: false })
      .limit(30),
  ]);
  if (!markets || [members, readiness, requirements, credentials, history].some((result) => result.error)) {
    return <p role="alert" className="mt-8 text-base text-danger">Markets for this driver could not be loaded. Refresh to try again.</p>;
  }
  const accountApproved = accountStatus === "active" || accountStatus === "approved_new";
  const ready = (readiness.data ?? []) as { market_id: string; credentials_ok: boolean }[];
  const needs = (requirements.data ?? []) as Requirement[];
  const reviewed = (credentials.data ?? []) as Credential[];

  return (
    <section id="markets" aria-label="Markets" className="mt-8 space-y-4">
      <h2 className="font-display text-2xl font-semibold text-ink">Markets</h2>
      {locationReview ? (
        <p className="rounded-2xl bg-brand-soft p-4 text-base text-ink">
          This driver&apos;s home ZIP is missing or does not match their home market. Existing access continues.
        </p>
      ) : null}
      {markets.map((market) => {
        const member = ((members.data ?? []) as Member[]).find((row) => row.market_id === market.id);
        const ok = ready.find((row) => row.market_id === market.id)?.credentials_ok ?? false;
        const today = zonedDateISO(new Date(), market.timezone);
        const ids = (
          <>
            <input type="hidden" name="driverId" value={driverId} />
            <input type="hidden" name="marketId" value={market.id} />
          </>
        );
        const choices: [string, string][] = [
          ...(accountApproved && member?.status !== "approved" && member?.status !== "follows_account"
            ? ([["approved", "Approve for this market"]] as [string, string][])
            : []),
          ...(member
            ? ([["paused", "Pause in this market"], ["removed", "Remove from this market"]] as [string, string][])
            : []),
        ];
        const body = (
          <div className="space-y-3">
            {member?.review_note ? <p className="text-base text-ink">Note: {member.review_note}</p> : null}
            {market.legacy_operating ? (
              <p className="text-base text-muted">Existing account and document rules decide what this driver can do here.</p>
            ) : (
              <>
                <p className="text-base text-ink">
                  {ok
                    ? "All required credentials are current."
                    : "New work here is blocked until every required credential is approved and current."}
                </p>
                {stageAuthorized(market, "driver_approval") ? null : (
                  <p className="rounded-2xl bg-brand-soft p-4 text-base text-ink">
                    {stageBlockedMessage.driver_approval} You can still review credentials.
                  </p>
                )}
                {member?.is_home && !accountApproved && stageAuthorized(market, "driver_approval") ? (
                  <p className="text-base text-ink">
                  Review these credentials, then use Approve driver below. Approving the account also approves this market.
                  The applicant can add missing documents from their driver home.
                </p>
                ) : null}
                {needs
                  .filter((need) => need.market_id === market.id)
                  .map((need) => {
                    const credential = reviewed.find((row) => row.market_id === market.id && row.requirement === need.requirement);
                    const file = onFile[need.requirement];
                    return (
                      <Fold
                        key={need.requirement}
                        title={`${need.label}${need.required ? "" : " (optional)"}: ${credentialLabel(credential, today)}`}
                      >
                        <form action={reviewMarketCredential} className="space-y-3">
                          {ids}
                          <input type="hidden" name="requirement" value={need.requirement} />
                          {reusesDriverDocument(need.requirement) ? (
                            <p className="text-base text-ink">
                              {file?.present
                                ? "Uses the document already on this driver's account. Check that it is valid for this work in this market."
                                : "Nothing is on file. Request it from the driver."}
                            </p>
                          ) : (
                            <Field label="Document reference" name="documentRef" value={credential?.document_ref} />
                          )}
                          <Choice label="Decision" name="decision" options={reviewChoices} value={credential?.status} />
                          {need.requirement === "license" ? (
                            <Field
                              label="Issuing state"
                              name="issued"
                              value={credential?.issuing_state}
                              hint="Two letters. Decide from the rules that apply to this driver."
                            />
                          ) : null}
                          {need.requirement === "insurance" ? (
                            <>
                              <Check label="Covers commercial delivery" name="commercial" on={credential?.covers_commercial_delivery} />
                              <Check label={`Covers work in ${market.name}`} name="area" on={credential?.covers_market_area} />
                            </>
                          ) : null}
                          <Field
                            label={need.needs_expiration ? "Expires" : "Expires (optional)"}
                            name="expires"
                            type="date"
                            value={credential?.expires_on ?? file?.expires}
                          />
                          <Field label="What you verified" name="notes" value={credential?.notes} />
                          <Save label={`Save ${need.label.toLowerCase()}`} />
                        </form>
                      </Fold>
                    );
                  })}
              </>
            )}
            {choices.length > 0 ? (
              <form action={reviewDriverMarket} className="space-y-3">
                {ids}
                <Choice label="Membership" name="decision" options={choices} />
                <Field label="Note" name="note" hint="The driver can see this note." />
                <Save label="Save membership" />
              </form>
            ) : null}
          </div>
        );
        return member ? (
          <div key={market.id} role="group" aria-label={market.name} className="space-y-3 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
            <div>
              <h3 className="text-lg font-semibold text-ink">{market.name}{member.is_home ? " (home)" : ""}</h3>
              <p className="text-base text-ink">{membershipLabel(member.status)}</p>
            </div>
            {body}
          </div>
        ) : accountApproved ? (
          <Fold key={market.id} title={`Add to ${market.name}`}>{body}</Fold>
        ) : null;
      })}
      {(history.data ?? []).length > 0 ? (
        <Fold title="Market history">
          <ul className="space-y-2 text-base text-ink">
            {(history.data ?? []).map((row) => {
              const market = markets.find((item) => item.id === row.market_id);
              const need = needs.find((item) => item.market_id === row.market_id && item.requirement === row.requirement);
              return (
                <li key={row.id}>
                  {formatUsWhen(row.created_at, market?.timezone)} · {market?.name} · {need ? `${need.label}: ` : ""}
                  {row.decision}
                  {row.expires_on ? ` · expires ${row.expires_on}` : ""}
                  {row.note ? ` · ${row.note}` : ""}
                </li>
              );
            })}
          </ul>
        </Fold>
      ) : null}
    </section>
  );
}
