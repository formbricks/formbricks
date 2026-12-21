import "server-only";
import { prisma } from "@formbricks/database";
import { type TDistributionStats, toDistributionStats } from "./stats-math";

/**
 * The numbers of some distributions of one survey (spec "Numbers"): opens are displays, responses and the
 * completion rate come from responses, invites are the Link's survey invites, all counted by
 * `distributionId`. On a link survey a display, response or invite that names no distribution (stored
 * before distributions, or by an older bundle) counts under the Survey link. An app survey's own displays and responses are the survey's, not its Survey link's.
 */
export const getDistributionStats = async ({
  survey,
  distributions,
}: {
  survey: { id: string; type: "link" | "app" };
  distributions: readonly { id: string; isSurveyLink: boolean }[];
}): Promise<Map<string, TDistributionStats>> => {
  const ids = distributions.map(({ id }) => id);
  const surveyLinkId =
    survey.type === "link" ? distributions.find(({ isSurveyLink }) => isSurveyLink)?.id : undefined;
  if (ids.length === 0) return new Map();

  // The ids use the `distributionId` indexes; the unattributed rows only matter for the Survey link.
  const where = {
    surveyId: survey.id,
    OR: [{ distributionId: { in: ids } }, ...(surveyLinkId ? [{ distributionId: null }] : [])],
  };
  const [displays, responses, invites] = await Promise.all([
    prisma.display.groupBy({ by: ["distributionId"], where, _count: { _all: true } }),
    prisma.response.groupBy({ by: ["distributionId", "finished"], where, _count: { _all: true } }),
    prisma.surveyInvite.groupBy({ by: ["distributionId"], where, _count: { _all: true } }),
  ]);

  const counts = new Map(
    ids.map((id) => [id, { opens: 0, responses: 0, completedResponses: 0, invites: 0 }])
  );
  const bucket = (distributionId: string | null) => counts.get(distributionId ?? surveyLinkId ?? "");
  for (const row of displays) {
    const entry = bucket(row.distributionId);
    if (entry) entry.opens += row._count._all;
  }
  for (const row of responses) {
    const entry = bucket(row.distributionId);
    if (!entry) continue;
    entry.responses += row._count._all;
    if (row.finished) entry.completedResponses += row._count._all;
  }
  for (const row of invites) {
    const entry = bucket(row.distributionId);
    if (entry) entry.invites += row._count._all;
  }

  return new Map([...counts].map(([id, entry]) => [id, toDistributionStats(entry)]));
};
