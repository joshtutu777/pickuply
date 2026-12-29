// The prompt for a driver approved in an additional area who has not chosen coverage there.
// The database matches no jobs and sends no alerts in that area until they do (0194).

import { hasCoverage, type CoverageArea } from "./coverage";

export type CoveragePrompt = { id: string; name: string; awaitingLaunch: boolean };

/** An approved membership outside the home area. Georgia stores an approval as follows_account. */
export function isApprovedExtraArea(status: string, isHome: boolean): boolean {
  return !isHome && (status === "approved" || status === "follows_account");
}

export function needsCoverageSetup(area: CoverageArea): boolean {
  return (
    isApprovedExtraArea(area.status, area.isHome) &&
    (area.accountStatus === "active" || area.accountStatus === "approved_new") &&
    !(area.saved && hasCoverage(area.coverage))
  );
}

export function coveragePrompts(areas: readonly CoverageArea[], awaitingLaunch: readonly string[] = []): CoveragePrompt[] {
  return areas
    .filter(needsCoverageSetup)
    .map((area) => ({ id: area.id, name: area.name, awaitingLaunch: awaitingLaunch.includes(area.id) }));
}

export function coveragePromptCopy({ name, awaitingLaunch }: Pick<CoveragePrompt, "name" | "awaitingLaunch">) {
  return {
    title: `Finish setting up ${name}`,
    body: awaitingLaunch
      ? `You're approved to drive in ${name}. Choose where you want to work there now. After Pickuply launches in ${name}, you won't get matched jobs or job alerts there until you do.`
      : `You can browse available jobs in ${name}. You won't get matched jobs or job alerts there until you choose where you want to work in ${name}.`,
    link: `Choose where to work in ${name}`,
  };
}

/** The id of one area's section in the coverage editor. */
export function coverageAnchor(areaId: string): string {
  return `coverage-${areaId}`;
}

export function coverageHref(areaId: string): string {
  return `/driver/areas#${coverageAnchor(areaId)}`;
}
