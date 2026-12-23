/**
 * The one place a link survey's public address is built. `linkId` is the survey's ID today; once
 * distributions exist it is the distribution's ID, and the Survey link keeps the survey's ID (ADR 0114).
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
