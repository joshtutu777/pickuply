"use client";

import { driverStatusChoices, outsideEastern, type SmsMarket } from "@/lib/sms/market-audience";

/** Market and status choices for a driver text. Nothing starts selected. */
export function SmsMarketFields({
  markets,
  onlineOnly,
  marketIds,
  status,
  onMarkets,
  onStatus,
}: {
  markets: SmsMarket[] | null;
  onlineOnly: boolean;
  marketIds: string[];
  status: string;
  onMarkets: (ids: string[]) => void;
  onStatus: (status: string) => void;
}) {
  if (markets === null) {
    return <p role="alert" className="text-base text-danger">Markets could not be loaded. Reload the page to text a group of drivers.</p>;
  }
  if (markets.length === 0) {
    return <p className="text-base text-muted">No markets are set up, so a group of drivers cannot be texted.</p>;
  }
  const otherZones = outsideEastern(marketIds, markets);

  return (
    <div className="grid gap-4">
      <fieldset className="grid gap-1">
        <legend className="font-semibold text-ink">Markets</legend>
        <p className="text-sm text-muted">Choose one or more. A driver in several chosen markets gets one text.</p>
        {markets.map((market) => (
          <label key={market.id} className="flex min-h-12 items-center gap-3">
            <input
              type="checkbox"
              name="marketIds"
              value={market.id}
              checked={marketIds.includes(market.id)}
              onChange={(event) =>
                onMarkets(event.target.checked ? [...marketIds, market.id] : marketIds.filter((id) => id !== market.id))
              }
            />
            <span>
              {market.name}
              {market.closed ? <span className="text-sm text-muted"> · Closed</span> : null}
            </span>
          </label>
        ))}
      </fieldset>

      {onlineOnly ? (
        <p className="text-base text-ink">Approved drivers only. Online is checked when the text is sent.</p>
      ) : (
        <fieldset className="grid gap-1">
          <legend className="font-semibold text-ink">Driver status</legend>
          {driverStatusChoices.map((choice) => (
            <label key={choice.value} className="flex min-h-12 items-center gap-3">
              <input
                type="radio"
                name="driverStatus"
                value={choice.value}
                required
                checked={status === choice.value}
                onChange={() => onStatus(choice.value)}
              />
              {choice.label}
            </label>
          ))}
          <p className="text-sm text-muted">Pending applicants include approved drivers waiting to join a chosen market.</p>
        </fieldset>
      )}

      <p className="text-sm text-muted">
        Suspended, paused, and removed drivers and anyone who opted out are left out. Recipients are checked again when the text is sent.
      </p>
      {otherZones.length > 0 ? (
        <p className="text-base text-ink">
          {otherZones.join(", ")} {otherZones.length === 1 ? "is" : "are"} outside Eastern time. Send times and the 8:00 AM to 9:00 PM promotional window still use Eastern time.
        </p>
      ) : null}
    </div>
  );
}
