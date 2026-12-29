import { audienceFromForm, audienceRule, type SmsAudience, type SmsDriverStatus, type SmsPurpose } from "@/lib/sms/center";

export type SmsMarket = {
  id: string;
  name: string;
  timezone: string;
  legacy_operating: boolean;
  closed: boolean;
};

export type MarketAudience = { kind: "drivers" | "online_drivers"; market_ids: string[]; driver_status: SmsDriverStatus };

export const driverStatusChoices: Array<{ value: SmsDriverStatus; label: string }> = [
  { value: "approved", label: "Approved drivers" },
  { value: "pending", label: "Pending applicants" },
  { value: "both", label: "Approved drivers and pending applicants" },
];

const marketIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function smsMarket(market: {
  id: string;
  name: string;
  timezone: string;
  legacy_operating: boolean;
  recruitment_open: boolean;
  requests_open: boolean;
  paid_bookings_open: boolean;
}): SmsMarket {
  return {
    id: market.id,
    name: market.name,
    timezone: market.timezone,
    legacy_operating: market.legacy_operating,
    closed: !market.recruitment_open && !market.requests_open && !market.paid_bookings_open,
  };
}

export function isDriverAudience(kind: string): kind is "drivers" | "online_drivers" {
  return kind === "drivers" || kind === "online_drivers";
}

function driverStatus(value: unknown): SmsDriverStatus | null {
  return driverStatusChoices.find((choice) => choice.value === value)?.value ?? null;
}

function uniqueIds(ids: string[]): string[] {
  return [...new Set(ids.map((id) => id.toLowerCase()))].sort();
}

/** Builds the audience for a driver campaign. Markets and a status are both required. */
export function marketAudience(kind: string, marketIds: string[], status: string): { audience: MarketAudience } | { error: string } {
  if (!isDriverAudience(kind)) return { error: "Choose who receives this text." };
  if (marketIds.length === 0) return { error: "Choose at least one market." };
  if (marketIds.some((id) => !marketIdPattern.test(id))) return { error: "A chosen market was not found." };
  const chosen = driverStatus(status);
  if (!chosen) return { error: "Choose approved drivers or pending applicants." };
  if (kind === "online_drivers" && chosen !== "approved") return { error: "Only approved drivers can be chosen for an online driver text." };
  return { audience: { kind, market_ids: uniqueIds(marketIds), driver_status: chosen } };
}

/** The compose form's audience. New driver campaigns must name their markets. */
export function composeAudienceFromForm(form: FormData): { audience: SmsAudience } | { error: string } {
  const kind = String(form.get("audience") ?? "");
  if (!isDriverAudience(kind)) return audienceFromForm(form);
  return marketAudience(kind, form.getAll("marketIds").map((value) => String(value).trim()), String(form.get("driverStatus") ?? ""));
}

/** Writes the saved choices into the form, because a submit can reset the visible inputs. */
export function applyMarketChoice(form: FormData, choice: { marketIds: string[]; status: string; intent: string; reviewKey: string; confirmed: boolean }): void {
  form.delete("marketIds");
  for (const id of choice.marketIds) form.append("marketIds", id);
  form.set("driverStatus", choice.status);
  form.set("intent", choice.intent);
  form.set("reviewKey", choice.reviewKey);
  if (choice.confirmed) form.set("confirm", "yes");
  else form.delete("confirm");
}

/** Reads the filters from a stored audience. Null when it has none. */
export function storedMarketAudience(value: unknown): MarketAudience | null {
  if (!value || typeof value !== "object") return null;
  const record = value as { kind?: unknown; market_ids?: unknown; driver_status?: unknown };
  if (typeof record.kind !== "string" || !isDriverAudience(record.kind) || !Array.isArray(record.market_ids)) return null;
  const status = driverStatus(record.driver_status);
  if (!status || record.market_ids.length === 0 || record.market_ids.some((id) => typeof id !== "string")) return null;
  return { kind: record.kind, market_ids: uniqueIds(record.market_ids as string[]), driver_status: status };
}

export function isMarketAudience(audience: SmsAudience): audience is MarketAudience {
  return storedMarketAudience(audience) !== null;
}

/** A database without the filters would ignore them, so the preview has to echo them. */
export function previewAppliedFilters(audience: MarketAudience, preview: { market_ids?: unknown; driver_status?: unknown } | null): boolean {
  const applied = storedMarketAudience({ kind: audience.kind, market_ids: preview?.market_ids, driver_status: preview?.driver_status });
  return applied !== null && JSON.stringify(applied) === JSON.stringify(storedMarketAudience(audience));
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function describeMarketAudience(audience: MarketAudience, markets: SmsMarket[]): string {
  const known = markets.filter((market) => audience.market_ids.includes(market.id.toLowerCase())).map((market) => market.name);
  const missing = audience.market_ids.length - known.length;
  const names = missing > 0 ? [...known, missing === 1 ? "1 other market" : `${missing} other markets`] : known;
  const who = audience.kind === "online_drivers"
    ? "Approved drivers who are Online"
    : driverStatusChoices.find((choice) => choice.value === audience.driver_status)?.label ?? "Drivers";
  return `${who} in ${listNames(names)}`;
}

/** Describes a saved campaign. An older driver campaign waiting to send reaches Georgia only. */
export function savedAudienceRule(value: unknown, markets: SmsMarket[], waiting: boolean): string {
  const audience = value as SmsAudience | null;
  if (!audience || typeof audience !== "object" || !("kind" in audience)) return "Chosen audience";
  const filtered = storedMarketAudience(audience);
  if (filtered) return describeMarketAudience(filtered, markets);
  const rule = audienceRule(audience);
  if (!waiting || !isDriverAudience(audience.kind)) return rule;
  const legacy = markets.find((market) => market.legacy_operating)?.name ?? "Georgia";
  return `${rule} in ${legacy}`;
}

/** Identifies one choice of purpose and audience. */
export function audienceChoiceKey(purpose: SmsPurpose, audience: MarketAudience): string {
  return [purpose, audience.kind, audience.driver_status, uniqueIds(audience.market_ids).join(",")].join("|");
}

/** Ties a confirmation to the audience and count the admin reviewed. */
export function audienceReviewKey(purpose: SmsPurpose, audience: MarketAudience, count: number): string {
  return `${audienceChoiceKey(purpose, audience)}|${count}`;
}

/** Null when the admin may send. Otherwise the reason to review again. */
export function marketSendBlock(form: FormData, expectedKey: string): string | null {
  const reviewed = String(form.get("reviewKey") ?? "");
  if (!reviewed) return "Review the audience before sending.";
  if (reviewed !== expectedKey) return "The audience changed. Review it and confirm again.";
  if (form.get("confirm") !== "yes") return "Check the box to confirm this text.";
  return null;
}

/** The zones of the chosen markets, shown until the database adds each recipient's zones. */
export function marketTimeZones(marketIds: string[], markets: SmsMarket[]): string[] {
  return markets.filter((market) => marketIds.includes(market.id)).map((market) => market.timezone);
}
