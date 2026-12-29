// Homepage wording about where Pickuply operates. Pure, so it is easy to test.

import { touchFromLocation } from "@/lib/analytics/attribution";
import {
  customerMarketsIn,
  joinNames,
  marketPublicName,
  recruitingMarkets,
  recruitmentMarketForCampaign,
  type CustomerStageInput,
  type MarketCampaignInput,
  type MarketNameInput,
} from "@/lib/markets/status";

export type ServiceAreaMarket = MarketCampaignInput & CustomerStageInput & MarketNameInput & { slug: string };

/** Shown when markets cannot be read: the wording the homepage used before markets. */
const fallbackMarkets: ServiceAreaMarket[] = [
  {
    slug: "georgia",
    name: "Georgia",
    public_name: null,
    legacy_operating: true,
    recruitment_open: true,
    requests_open: true,
    campaign_tag: null,
  },
];

const descriptionStart = "Arrange local pickups, deliveries, free-item pickups and junk hauling with Pickuply";

export type ServiceAreaCopy = {
  badge: string;
  footer: string;
  title: string;
  detail: string;
  /** Pre-launch markets, always labeled as coming soon. */
  comingSoon: string | null;
  heading: string;
  description: string;
  showGeorgiaMap: boolean;
  examplePickup: string;
  exampleDropoff: string;
};

function isGeorgia(market: ServiceAreaMarket): boolean {
  return market.slug === "georgia";
}

/** Pass null when markets could not be loaded. */
export function serviceAreaCopy(markets: readonly ServiceAreaMarket[] | null): ServiceAreaCopy {
  const list = markets && markets.length > 0 ? markets : fallbackMarkets;
  const open = customerMarketsIn(list, "operational");
  const soon = customerMarketsIn(list, "recruiting");
  const upcoming = customerMarketsIn(list, "upcoming");
  const names = joinNames(open.map(marketPublicName));
  const soonNames = joinNames(soon.map(marketPublicName));
  const upcomingNames = joinNames(upcoming.map(marketPublicName));
  const soonLines = [
    upcomingNames ? `Coming soon to ${upcomingNames}. Delivery service isn't available there yet.` : "",
    soonNames ? `Coming soon to ${soonNames}. We're recruiting drivers there now.` : "",
  ].filter(Boolean);
  const onlyGeorgia = open.length === 1 && isGeorgia(open[0]);
  const georgiaExample = onlyGeorgia && soonLines.length === 0;
  // Georgia keeps its established local search phrase.
  const headingNames = joinNames(open.map((market) => (isGeorgia(market) ? "Metro Atlanta" : marketPublicName(market))));

  return {
    badge: names ? `Early access · Serving ${names}` : "Early access",
    footer: names ? `Serving ${names} · Early access` : "Early access",
    title: names ? `Serving ${names}` : "Where we serve",
    detail: onlyGeorgia
      ? `Pickup and delivery across ${names}.`
      : names
        ? `Pickup and delivery in ${names}.`
        : "New requests are paused right now.",
    comingSoon: soonLines.length > 0 ? soonLines.join(" ") : null,
    heading: headingNames ? `Local Pickup & Delivery in ${headingNames}` : "Local Pickup & Delivery Near You",
    description: names ? `${descriptionStart} in ${names}.` : `${descriptionStart}.`,
    showGeorgiaMap: onlyGeorgia,
    examplePickup: georgiaExample ? "Smyrna, GA" : "Seller's location",
    exampleDropoff: georgiaExample ? "Austell, GA" : "Your home",
  };
}

/**
 * Only what the browser needs to match a campaign. Closed markets stay on the server.
 * Campaigns follow the driver-side rule, the same one /drive uses.
 */
export function recruitingCampaignMarkets(markets: readonly ServiceAreaMarket[] | null): MarketCampaignInput[] {
  return recruitingMarkets(markets ?? [])
    .filter((market) => market.campaign_tag)
    .map((market) => ({
      campaign_tag: market.campaign_tag,
      recruitment_open: market.recruitment_open,
      requests_open: market.requests_open,
      legacy_operating: market.legacy_operating ?? false,
    }));
}

/** Carries a pre-launch campaign from the landing address to /drive. Nothing is stored. */
export function driveHref(markets: readonly MarketCampaignInput[], utmCampaign: string | null): string {
  if (!utmCampaign || markets.length === 0) return "/drive";
  const query = new URLSearchParams({ utm_campaign: utmCampaign });
  // Same cleaning attribution uses, so odd or personal-looking values are not copied.
  const campaign = touchFromLocation(new URL(`https://pickuplyapp.com/?${query}`), "").utmCampaign;
  if (!campaign || !recruitmentMarketForCampaign(markets, campaign)) return "/drive";
  return `/drive?${new URLSearchParams({ utm_campaign: campaign })}`;
}
