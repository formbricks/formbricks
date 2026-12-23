/**
 * The one place a link survey's public address is built. `linkId` is what `getDistributionLinkId` answers:
 * the survey's ID for its Survey link, the distribution's own for every other one (ADR 0114).
 *
 * Kept free of server-only imports so client components can call it: server callers pass
 * `getPublicDomain()` as `publicDomain`.
 */
export const getSurveyLinkPath = (linkId: string): string => `/s/${linkId}`;

export const getSurveyLinkUrl = (publicDomain: string, linkId: string): string =>
  `${publicDomain}${getSurveyLinkPath(linkId)}`;

/**
 * The ID in a distribution's link: the Survey link keeps its survey's ID for good, every other distribution
 * uses its own (ADR 0114).
 */
export const getDistributionLinkId = (distribution: {
  id: string;
  surveyId: string;
  isSurveyLink: boolean;
}): string => (distribution.isSurveyLink ? distribution.surveyId : distribution.id);

/**
 * Why a link shows the closed screen: its survey is paused or scheduled, or the survey runs but this
 * distribution is still a draft, paused or archived. Each has its own words for the respondent.
 */
export type TLinkPauseReason = "paused" | "scheduled" | "draft" | "archived";

/** Why a distribution's own status closes its link; `null` while it is active. */
export const getDistributionPauseReason = (
  status: "draft" | "active" | "paused" | "archived"
): TLinkPauseReason | null => (status === "active" ? null : status);
