"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import { composeSms, searchSmsPeople, smsTimeZones, type ComposeState, type SmsPerson } from "@/app/admin/sms/actions";
import { PersonLink } from "@/components/admin/person-link";
import { SmsMarketFields } from "@/components/admin/sms-market-fields";
import { applyMarketChoice, audienceChoiceKey, composeAudienceFromForm, describeMarketAudience, isDriverAudience, marketAudience, marketTimeZones, type SmsMarket } from "@/lib/sms/market-audience";
import { applyComposeChoice, formatEstimate, optionalSmsBody, smsEstimateCents } from "@/lib/sms/center";
import { audienceZoneKey, closedWindowError, entryZone, resolveEntryTime, scheduleHint, sendWindow, zoneList, zoneName, zoneNotice, zonedLabel } from "@/lib/sms/send-window";
import { smsSegments } from "@/lib/communications/sms";
import { normalizeUsPhone, formatUsPhone } from "@/lib/phone";

const field = "mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4";

function roleLabel(role: string): string {
  if (role === "driver") return "Driver";
  if (role === "customer") return "Customer";
  return "Person";
}

function scheduleLabel(date: string, time: string, zones: string[], promotional: boolean): string | null {
  const resolved = resolveEntryTime(date, time, entryZone(zones));
  if ("error" in resolved) return null;
  const label = `Scheduled for ${zonedLabel(resolved.utc, zones)}.`;
  // Eastern-only audiences keep their earlier wording; the server still refuses a closed time.
  if (promotional && zoneNotice(zones) && !sendWindow(resolved.utc, zones).allowed) return closedWindowError(zones);
  return label;
}

function audienceForm(choice: { audience: string; purpose: string; ids: string[]; phone: string; marketIds: string[]; status: string }): FormData {
  const form = new FormData();
  form.set("audience", choice.audience);
  form.set("purpose", choice.purpose);
  for (const id of choice.ids) form.append("ids", id);
  form.set("phone", choice.phone);
  for (const id of choice.marketIds) form.append("marketIds", id);
  form.set("driverStatus", choice.status);
  return form;
}

export function SmsComposeForm({ initialPeople, markets }: { initialPeople: SmsPerson[]; markets: SmsMarket[] | null }) {
  const [state, action, pending] = useActionState<ComposeState, FormData>(composeSms, null);
  const [body, setBody] = useState("");
  const [audience, setAudience] = useState("people");
  const [purpose, setPurpose] = useState("operational");
  const [delivery, setDelivery] = useState<"now" | "later">("now");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SmsPerson[]>([]);
  const [searchError, setSearchError] = useState("");
  const [selected, setSelected] = useState<SmsPerson[]>(initialPeople);
  const [phone, setPhone] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [searching, startSearch] = useTransition();
  const [, startSubmit] = useTransition();
  const [marketIds, setMarketIds] = useState<string[]>([]);
  const [driverStatus, setDriverStatus] = useState("");
  // The preview the admin confirmed. A new preview clears the confirmation.
  const [confirmedReview, setConfirmedReview] = useState<ComposeState>(null);
  const segments = body.trim().length > 1 ? smsSegments(optionalSmsBody(body)) : 0;
  const normalized = normalizeUsPhone(phone);
  const [lookedUp, setLookedUp] = useState<{ key: string; zones: string[] | null } | null>(null);
  const knownCount = audience === "phone" ? (normalized ? 1 : 0) : audience === "people" ? selected.length : null;
  const driverGroup = isDriverAudience(audience);
  const status = audience === "online_drivers" ? "approved" : driverStatus;
  const promotional = purpose === "promotional";
  const lookup = JSON.stringify({ audience, purpose, ids: selected.map((person) => person.id), phone: normalized ?? "", marketIds, status });
  const parsedAudience = composeAudienceFromForm(audienceForm(JSON.parse(lookup)));
  const zoneKey = "audience" in parsedAudience ? audienceZoneKey(purpose, parsedAudience.audience) : null;
  // With only Eastern markets there is nothing to look up.
  const needZones = zoneKey !== null && (promotional || delivery === "later") && (markets ?? []).some((market) => market.timezone !== "America/New_York");
  useEffect(() => {
    if (!needZones || !zoneKey) return;
    let current = true;
    smsTimeZones(audienceForm(JSON.parse(lookup)))
      .catch(() => null)
      .then((found) => {
        if (current) setLookedUp({ key: zoneKey, zones: found?.key === zoneKey ? found.zones : null });
      });
    return () => {
      current = false;
    };
  }, [needZones, zoneKey, lookup]);
  const found = needZones && lookedUp?.key === zoneKey ? lookedUp : null;
  const zones = zoneList(
    (zoneKey && state?.zoneKey === zoneKey ? state.timeZones : null) ?? found?.zones ?? (driverGroup ? marketTimeZones(marketIds, markets ?? []) : []),
  );
  const checkingZones = needZones && !found && state?.zoneKey !== zoneKey;
  const zone = entryZone(zones);
  const notice = zoneNotice(zones);
  const quiet = sendWindow(new Date(), zones);
  const waiting = promotional && delivery === "now" && !quiet.allowed && quiet.sendAt !== null;
  const planned = scheduleLabel(date, time, zones, promotional);
  const choice = driverGroup ? marketAudience(audience, marketIds, status) : null;
  const chosen = choice && "audience" in choice ? choice.audience : null;
  const choiceKey = chosen ? audienceChoiceKey(purpose === "promotional" ? "promotional" : "operational", chosen) : null;
  // A preview for another audience is hidden.
  const sameAudience = state?.choiceKey ? state.choiceKey === choiceKey : !(driverGroup && state?.count != null);
  const shown = sameAudience ? state : null;
  if (confirmedReview && confirmedReview !== shown) setConfirmedReview(null);
  const reviewed = driverGroup && shown?.reviewKey && (shown.count ?? 0) > 0 ? shown : null;
  const confirmed = reviewed !== null && confirmedReview === reviewed;


  function toggle(person: SmsPerson) {
    setSelected((current) =>
      current.some((item) => item.id === person.id) ? current.filter((item) => item.id !== person.id) : [...current, person],
    );
  }

  function runSearch() {
    if (query.trim().length < 2) {
      setResults([]);
      setSearchError("Enter at least two characters.");
      return;
    }
    startSearch(async () => {
      const found = await searchSmsPeople(query);
      setResults(found.people);
      setSearchError(found.error ?? (found.people.length === 0 ? "No matching people." : ""));
    });
  }

  return (
    <form
      action={(formData) => {
        applyComposeChoice(formData, { audience, delivery, purpose });
        return action(formData);
      }}
      onSubmit={(event) => {
        if (!driverGroup) return;
        // Submitting here skips React's form reset, so the choices stay visible after review.
        event.preventDefault();
        if (pending) return;
        const formData = new FormData(event.currentTarget);
        applyComposeChoice(formData, { audience, delivery, purpose });
        applyMarketChoice(formData, {
          marketIds,
          status,
          intent: reviewed ? "send" : "preview",
          reviewKey: reviewed?.reviewKey ?? "",
          confirmed,
        });
        startSubmit(() => action(formData));
      }}
      onReset={(event) => event.preventDefault()}
      className="mt-6 grid gap-5 rounded-3xl bg-paper-raised p-4 ring-1 ring-line"
    >
      <input type="hidden" name="audience" value={audience} />
      <input type="hidden" name="delivery" value={delivery} />
      <input type="hidden" name="purpose" value={purpose} />
      <input type="hidden" name="timeZone" value={zone} />
      <fieldset className="grid gap-2">
        <legend className="font-semibold text-ink">Purpose</legend>
        {[
          ["operational", "Operational"],
          ["promotional", "Promotional"],
        ].map(([value, label]) => (
          <label key={value} className="flex min-h-12 items-center gap-3">
            <input
              type="radio"
              name="purposeChoice"
              value={value}
              checked={purpose === value}
              onChange={() => setPurpose(value)}
            />
            {label}
          </label>
        ))}
      </fieldset>

      <fieldset className="grid gap-2">
        <legend className="font-semibold text-ink">Who receives it</legend>
        {[
          ["people", "Selected people"],
          ["phone", "Enter phone number"],
          ["drivers", "Drivers by market"],
          ["customers", "All eligible customers"],
          ["online_drivers", "Online drivers by market"],
        ].map(([value, label]) => (
          <label key={value} className="flex min-h-12 items-center gap-3">
            <input
              type="radio"
              name="audienceChoice"
              value={value}
              checked={audience === value}
              onChange={() => setAudience(value)}
            />
            {label}
          </label>
        ))}
      </fieldset>

      {audience === "people" ? (
        <div className="grid gap-3">
          <div className="flex gap-2">
            <label className="sr-only" htmlFor="recipient-query">Search by name or phone</label>
            <input
              id="recipient-query"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  runSearch();
                }
              }}
              placeholder="Name or phone"
              autoComplete="off"
              className="min-h-12 flex-1 rounded-2xl border border-line bg-paper px-4"
            />
            <button type="button" onClick={runSearch} disabled={searching} className="inline-flex min-h-12 items-center rounded-full bg-brand px-4 font-semibold text-white">
              {searching ? "Searching…" : "Search"}
            </button>
          </div>
          {searchError ? <p className="text-base text-muted">{searchError}</p> : null}
          {results.length > 0 ? (
            <ul className="grid gap-2">
              {results.map((person) => (
                <li key={person.id}>
                  <div className="flex min-h-12 items-start gap-3 rounded-2xl bg-paper px-3 py-2 ring-1 ring-line">
                    <label className="flex min-h-12 items-start gap-3">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={selected.some((item) => item.id === person.id)}
                        onChange={() => toggle(person)}
                      />
                      <span className="sr-only">Select {person.name}</span>
                    </label>
                    <span>
                      <PersonLink id={person.id} role={person.role} name={person.name} />
                      <span className="mt-1 block text-sm text-muted">{roleLabel(person.role)} · {person.phone} · {person.note}</span>
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
          <p className="font-semibold text-ink">{selected.length} selected</p>
          {selected.length > 0 ? (
            <ul className="flex flex-wrap gap-2">
              {selected.map((person) => (
                <li key={person.id}>
                  <button type="button" onClick={() => toggle(person)} className="inline-flex min-h-11 items-center gap-2 rounded-full bg-paper px-3 text-sm font-semibold text-ink ring-1 ring-line">
                    {person.name} · {roleLabel(person.role)}
                    <span className="text-muted">Remove</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {selected.map((person) => (
            <input key={person.id} type="hidden" name="ids" value={person.id} />
          ))}
          {selected.length > 1 ? (
            <label className="flex min-h-12 items-center gap-3 font-semibold text-ink">
              <input type="checkbox" name="confirm" value="yes" required /> I confirm this text goes to {selected.length} people.
            </label>
          ) : null}
        </div>
      ) : null}

      {audience === "phone" ? (
        <div className="grid gap-2">
          <label className="font-semibold text-ink" htmlFor="manual-phone">
            US phone number
            <input
              id="manual-phone"
              name="phone"
              inputMode="tel"
              autoComplete="off"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              className={field}
            />
          </label>
          <p className="text-base text-ink">{normalized ? `Sends to ${formatUsPhone(normalized)}` : "Enter a 10-digit US number."}</p>
        </div>
      ) : null}

      {audience === "customers" ? (
        <p className="text-base text-ink">Everyone eligible is included. You do not pick people one by one.</p>
      ) : null}

      {driverGroup ? (
        <SmsMarketFields
          markets={markets}
          onlineOnly={audience === "online_drivers"}
          marketIds={marketIds}
          status={driverStatus}
          onMarkets={setMarketIds}
          onStatus={setDriverStatus}
        />
      ) : null}

      <label className="font-semibold text-ink" htmlFor="sms-body">
        Message
        <textarea
          id="sms-body"
          name="body"
          required
          maxLength={500}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          className={`${field} min-h-28 py-3`}
        />
      </label>
      <p className="text-sm text-muted">{segments === 0 ? "Character count starts as you type." : `${optionalSmsBody(body).length} characters · ${segments} SMS segment${segments === 1 ? "" : "s"}`}</p>

      <fieldset className="grid gap-2">
        <legend className="font-semibold text-ink">When to send</legend>
        <label className="flex min-h-12 items-center gap-3">
          <input type="radio" name="deliveryChoice" value="now" checked={delivery === "now"} onChange={() => setDelivery("now")} /> Send Now
        </label>
        <label className="flex min-h-12 items-center gap-3">
          <input type="radio" name="deliveryChoice" value="later" checked={delivery === "later"} onChange={() => setDelivery("later")} /> Schedule for Later
        </label>
      </fieldset>

      {checkingZones ? (
        <p className="text-sm text-muted">Checking the time zone for this audience…</p>
      ) : found && !found.zones && state?.zoneKey !== zoneKey ? (
        <p className="text-sm text-muted">The time zone could not be checked yet. It is checked again when you submit.</p>
      ) : null}
      {notice && (promotional || delivery === "later") ? <p className="text-base text-ink">{notice}</p> : null}

      {delivery === "now" && waiting && quiet.sendAt ? (
        <div className="rounded-2xl bg-paper p-4 ring-1 ring-line">
          <input type="hidden" name="quietAt" value={quiet.sendAt.toISOString()} />
          <p className="text-base text-ink">Texts are closed. Send Now waits until {zonedLabel(quiet.sendAt, zones)}.</p>
          <label className="mt-3 flex min-h-12 items-center gap-3 font-semibold text-ink">
            <input type="checkbox" name="acceptQuiet" value="yes" required /> Send at that time
          </label>
        </div>
      ) : null}

      {delivery === "later" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="font-semibold text-ink">
            Date
            <input name="date" type="date" required value={date} onChange={(event) => setDate(event.target.value)} className={field} />
          </label>
          <label className="font-semibold text-ink">
            Time, {zoneName(zone)}
            <input name="time" type="time" required value={time} onChange={(event) => setTime(event.target.value)} className={field} />
          </label>
          <p className="text-base text-ink sm:col-span-2">{planned ?? scheduleHint(zones, promotional)}</p>
        </div>
      ) : null}

      {driverGroup ? (
        reviewed ? null : (
          <div className="rounded-2xl bg-paper p-4 ring-1 ring-line">
            <p className="font-semibold text-ink">
              {chosen ? describeMarketAudience(chosen, markets ?? []) : choice && "error" in choice ? choice.error : ""}
            </p>
            <p className="mt-1 text-base text-ink">Review the audience to see how many people would receive this text.</p>
          </div>
        )
      ) : (
        <div className="rounded-2xl bg-paper p-4 ring-1 ring-line">
          <p className="font-semibold text-ink">
            {knownCount == null ? "Eligible people are counted when you send." : `${knownCount} ${knownCount === 1 ? "recipient" : "recipients"}`}
          </p>
          <p className="mt-1 text-base text-ink">
            {knownCount != null && segments > 0 ? `About ${formatEstimate(smsEstimateCents(segments, knownCount))}` : "The estimate appears with the recipient count."}
          </p>
        </div>
      )}

      {shown?.error ? <p role="alert" className="text-base text-danger">{shown.error}</p> : null}
      {reviewed ? (
        <div className="rounded-2xl bg-paper p-4 ring-1 ring-line">
          <div role="status">
            <p className="text-sm font-semibold text-muted">Audience</p>
            <p className="font-semibold text-ink">{reviewed.rule}</p>
            <p className="mt-2 font-semibold text-ink">{reviewed.count} {reviewed.count === 1 ? "person would receive it" : "people would receive it"}</p>
          </div>
          {segments > 0 ? (
            <p className="mt-1 text-base text-ink">{segments} segment{segments === 1 ? "" : "s"} each · about {formatEstimate(smsEstimateCents(segments, reviewed.count ?? 0))}</p>
          ) : null}
          {reviewed.names && reviewed.names.length > 0 ? <p className="mt-2 text-sm text-muted">{reviewed.names.join(", ")}{(reviewed.count ?? 0) > reviewed.names.length ? "…" : ""}</p> : null}
          {delivery === "later" || waiting ? <p className="mt-2 text-sm text-muted">Recipients are checked again at send time, so the final count can change.</p> : null}
          <label className="mt-3 flex min-h-12 items-center gap-3 font-semibold text-ink">
            <input type="checkbox" name="confirm" value="yes" required checked={confirmed} onChange={(event) => setConfirmedReview(event.target.checked ? reviewed : null)} />
            I confirm this text goes to {reviewed.count} {reviewed.count === 1 ? "person" : "people"}: {reviewed.rule}.
          </label>
        </div>
      ) : shown && shown.count != null && !driverGroup ? (
        <div className="rounded-2xl bg-paper p-4 ring-1 ring-line">
          <p className="font-semibold text-ink">{shown.count} {shown.count === 1 ? "person would receive it" : "people would receive it"}</p>
          <p className="mt-1 text-base text-ink">{shown.segments} segment{shown.segments === 1 ? "" : "s"} each · about {formatEstimate(shown.cents ?? 0)}</p>
          {shown.names && shown.names.length > 0 ? <p className="mt-2 text-sm text-muted">{shown.names.join(", ")}{shown.count > shown.names.length ? "…" : ""}</p> : null}
          {shown.needsConfirm && audience !== "people" ? (
            <label className="mt-3 flex min-h-12 items-center gap-3 font-semibold text-ink">
              <input type="checkbox" name="confirm" value="yes" /> I confirm this text goes to {shown.count} people.
            </label>
          ) : null}
        </div>
      ) : null}

      <button type="submit" name="intent" value={driverGroup && !reviewed ? "preview" : "send"} disabled={pending || (driverGroup && !markets?.length)} className="inline-flex min-h-12 items-center justify-center rounded-full bg-brand px-6 font-semibold text-white">
        {driverGroup && !reviewed ? (pending ? "Checking…" : "Review Audience") : pending ? "Saving…" : delivery === "later" || waiting ? "Schedule Message" : "Send Message"}
      </button>
    </form>
  );
}
