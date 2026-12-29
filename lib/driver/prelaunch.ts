// Wording for drivers in a market that has not launched. Pure helpers only.

import { touchFromLocation } from "../analytics/attribution";
import {
  joinNames,
  marketPublicName,
  recruitingMarkets,
  recruitmentMarketForCampaign,
  type MarketCampaignInput,
  type MarketNameInput,
  type MarketStageInput,
} from "../markets/status";

export const generalRecruitmentLine = "Drive with Pickuply. Join our growing driver network.";
export const noGuaranteeLine = "Work and earnings are not guaranteed.";

export function prelaunchHeadline(name: string): string {
  return `Pickuply is coming to ${name}.`;
}

export const prelaunchInvite = "Apply to join our driver network ahead of our launch.";

export function prelaunchMessage(name: string): string {
  return `${prelaunchHeadline(name)} ${prelaunchInvite}`;
}

type DriverMarket = MarketStageInput & MarketNameInput & { id: string; driver_approval_authorized?: boolean };
type DriverMembership = { market_id: string; status: string; is_home: boolean };

/** A new market where drivers cannot work yet. Georgia never waits. */
export function marketAwaitingLaunch(market: MarketStageInput & { driver_approval_authorized?: boolean }): boolean {
  if (market.legacy_operating) return false;
  return !market.requests_open || market.driver_approval_authorized === false;
}

/**
 * The public name of the market this driver is waiting on, or null.
 * Same rule as public.driver_prelaunch_market in the database.
 */
export function prelaunchMarketFor(markets: readonly DriverMarket[], memberships: readonly DriverMembership[]): string | null {
  const marketOf = (row: DriverMembership) => markets.find((market) => market.id === row.market_id);
  const homeRow = memberships.find((row) => row.is_home);
  const home = homeRow ? marketOf(homeRow) : undefined;
  if (!home || !marketAwaitingLaunch(home)) return null;
  const worksElsewhere = memberships.some((row) => {
    if (row.is_home || (row.status !== "approved" && row.status !== "follows_account")) return false;
    const other = marketOf(row);
    return other !== undefined && !marketAwaitingLaunch(other);
  });
  return worksElsewhere ? null : marketPublicName(home);
}

/** Extra line under one membership on the driver's profile. */
export function prelaunchMembershipNote(name: string, status: string): string | null {
  if (status === "pending") {
    return `${prelaunchHeadline(name)} Your request stays on file while we prepare to launch. ${noGuaranteeLine}`;
  }
  if (status === "approved") {
    return `You're approved for ${name}. Jobs there start after we launch. ${noGuaranteeLine}`;
  }
  return null;
}

export function prelaunchChecklistLine(name: string): string {
  return `Finish these steps so you're ready when Pickuply launches in ${name}.`;
}

export function prelaunchPayoutLine(name: string): string {
  return `You can add your payout details before Pickuply launches in ${name}. ${noGuaranteeLine}`;
}

export function commercialInsuranceLine(names: string[]): string | null {
  if (names.length === 0) return null;
  return `To drive in ${joinNames(names)}, your insurance must cover commercial delivery work in that area. We review it before you can take jobs there.`;
}

/** Adds pre-launch markets to the "Which areas?" answer. Unchanged when there are none. */
export function areasAnswer(answer: string, recruiting: string[]): string {
  if (recruiting.length === 0) return answer;
  return `${answer} We're also recruiting drivers in ${joinNames(recruiting)} ahead of our launch there. ${noGuaranteeLine}`;
}

export type DriveCopy = {
  /** Set when the visitor's campaign is for a pre-launch market. */
  prelaunch: string | null;
  recruiting: string[];
};

/** The campaign in the address chooses wording only. It is not stored or passed on. */
export function driveCopy(
  markets: readonly (MarketCampaignInput & MarketNameInput)[] | null,
  utmCampaign: string | string[] | undefined,
): DriveCopy {
  const list = markets ?? [];
  const raw = typeof utmCampaign === "string" ? utmCampaign : null;
  const campaign = raw
    ? touchFromLocation(new URL(`https://pickuplyapp.com/drive?${new URLSearchParams({ utm_campaign: raw })}`), "").utmCampaign
    : null;
  const match = recruitmentMarketForCampaign(list, campaign);
  return {
    prelaunch: match ? marketPublicName(match) : null,
    recruiting: recruitingMarkets(list).map((market) => marketPublicName(market)),
  };
}

export function prelaunchSteps(name: string): { title: string; detail: string }[] {
  return [
    { title: "Apply now", detail: "Tell us about yourself, your license, and your vehicle." },
    { title: "Get reviewed", detail: `We review applications as we prepare to launch in ${name}.` },
    { title: "Choose jobs after launch", detail: `Once Pickuply launches in ${name}, approved drivers can choose the jobs they want.` },
  ];
}

export function prelaunchFaqs(name: string): { question: string; answer: string }[] {
  return [
    {
      question: "Do I need a truck?",
      answer: "No. A car, SUV, pickup, van, box truck, or trailer can work. After launch, choose the jobs that fit what you drive.",
    },
    {
      question: `When can I start driving in ${name}?`,
      answer: `After Pickuply launches in ${name} and your application is approved. Applying now does not guarantee approval.`,
    },
    {
      question: "How will I get paid?",
      answer: `After launch, Pickuply pays drivers through Stripe after a completed job. You see your earnings before you accept. ${noGuaranteeLine}`,
    },
    {
      question: "Can I choose my jobs?",
      answer: "Yes. After launch, you pick the jobs you want.",
    },
    {
      question: "Which areas?",
      answer: `We're recruiting drivers in the ${name} area ahead of our launch. Your home ZIP code on the application decides your area.`,
    },
  ];
}
