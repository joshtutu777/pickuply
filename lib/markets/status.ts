// Shared, pure helpers that describe where a market is in its launch.
// Load rows with every field below from lib/markets/status-load.ts.

export type MarketStage = 'operational' | 'recruiting' | 'closed';

export type MarketStageInput = {
  recruitment_open: boolean;
  requests_open: boolean;
  legacy_operating?: boolean;
};

export type MarketNameInput = {
  name: string;
  slug?: string;
  public_name?: string | null;
};

export type MarketCampaignInput = MarketStageInput & { campaign_tag: string | null };

/**
 * operational: customers can send requests.
 * recruiting: pre-launch. Drivers can apply, customer requests are closed.
 * closed: everything else. Georgia has already launched, so it is never pre-launch.
 */
export function marketStage(m: MarketStageInput): MarketStage {
  if (m.requests_open) return "operational";
  if (m.recruitment_open && !m.legacy_operating) return "recruiting";
  return "closed";
}

export function operationalMarkets<T extends MarketStageInput>(list: readonly T[]): T[] {
  return list.filter((m) => marketStage(m) === "operational");
}

export function recruitingMarkets<T extends MarketStageInput>(list: readonly T[]): T[] {
  return list.filter((m) => marketStage(m) === "recruiting");
}

// Used only when a caller loaded markets without the public_name column.
const seededPublicNames: Record<string, string> = { "dallas-fort-worth": "Dallas" };

/** The name visitors see, such as "Dallas". */
export function marketPublicName(m: MarketNameInput): string {
  const chosen = m.public_name?.trim();
  if (chosen) return chosen;
  if (m.public_name === undefined && m.slug && seededPublicNames[m.slug]) return seededPublicNames[m.slug];
  return m.name;
}

/** "Georgia", "Georgia and Dallas", "Georgia, Dallas, and Austin". */
export function joinNames(names: string[]): string {
  const clean = names.map((name) => name.trim()).filter(Boolean);
  if (clean.length <= 1) return clean[0] ?? "";
  if (clean.length === 2) return `${clean[0]} and ${clean[1]}`;
  return `${clean.slice(0, -1).join(", ")}, and ${clean[clean.length - 1]}`;
}

/** Same rule as public.campaign_market: "dfw_123" has the tag "dfw". */
export function campaignTag(utmCampaign: string | null | undefined): string | null {
  const match = utmCampaign?.match(/^([A-Za-z0-9]+)(?:[_ .-]|$)/);
  return match ? match[1].toLowerCase() : null;
}

/**
 * The pre-launch market a campaign is tagged for. Use this for wording only.
 * A driver's market always comes from their home ZIP code.
 */
export function recruitmentMarketForCampaign<T extends MarketCampaignInput>(
  list: readonly T[],
  utmCampaign: string | null,
): T | null {
  const tag = campaignTag(utmCampaign);
  if (!tag) return null;
  return recruitingMarkets(list).find((m) => m.campaign_tag === tag) ?? null;
}
