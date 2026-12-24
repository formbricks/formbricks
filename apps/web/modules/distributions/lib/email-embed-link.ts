import "server-only";
import { getDistributionLinkId } from "@/modules/survey/lib/survey-link";
import { getDistribution } from "./service";

/**
 * The link ID an email embed's links carry: the named distribution's own, or the survey's ID (its Survey
 * link) when none is named. Null for a distribution that isn't the survey's.
 */
export const getEmailEmbedLinkId = async (
  surveyId: string,
  distributionId: string | undefined
): Promise<string | null> => {
  if (!distributionId) return surveyId;
  const distribution = await getDistribution(surveyId, distributionId);
  return distribution ? getDistributionLinkId(distribution) : null;
};
