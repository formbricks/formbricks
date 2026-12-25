import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import type { TStatsRange } from "@/lib/stats-range";
import { DISTRIBUTIONS_PER_SURVEY_MAX } from "./limits";
import { SOCIAL_NETWORKS } from "./social-share";
import {
  type TDistributionNetworkStats,
  type TDistributionStats,
  type TDistributionTimeSeries,
  toDistributionStats,
  toDistributionTimeSeries,
  toNetworkStats,
  toResponseShares,
} from "./stats-math";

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

/**
 * The rows of `"Display"` or `"Response"` (aliased `alias`) a distribution counts in a range of UTC days.
 * On a link survey the Survey link also counts the survey's rows that name no distribution. `created_at` holds UTC without
 * a zone, so the days compare as plain timestamps.
 */
const countedRows = (alias: "d" | "r", { survey, distribution, range }: TTimeSeriesInput): Prisma.Sql => {
  const column = (name: string) => Prisma.raw(`${alias}."${name}"`);
  const ofDistribution =
    distribution.isSurveyLink && survey.type === "link"
      ? Prisma.sql`(${column("distributionId")} = ${distribution.id} OR ${column("distributionId")} IS NULL)`
      : Prisma.sql`${column("distributionId")} = ${distribution.id}`;
  return Prisma.sql`${column("surveyId")} = ${survey.id} AND ${ofDistribution}
    AND ${column("created_at")} >= ${range.from}::timestamp
    AND ${column("created_at")} < ${range.to}::timestamp + interval '1 day'`;
};

type TTimeSeriesInput = {
  survey: { id: string; type: "link" | "app" };
  distribution: { id: string; isSurveyLink: boolean; type: string };
  range: TStatsRange;
};

/**
 * The network a `source` names when it is one of a Social post's networks, else null: grouping by it
 * keeps the rows bounded whatever `?source=` people typed.
 */
const networkOf = (source: Prisma.Sql) =>
  Prisma.sql`CASE WHEN ${source} IN (${Prisma.join([...SOCIAL_NETWORKS])}) THEN ${source} END`;

/**
 * A distribution's opens, responses and completion rate per UTC day of a range, for its page (spec
 * "Numbers"; UI-only, so not in the v3 API). A Social post's are also split by network.
 */
export const getDistributionTimeSeries = async (
  input: TTimeSeriesInput
): Promise<TDistributionTimeSeries & { networks: TDistributionNetworkStats[] | null }> => {
  const displays = countedRows("d", input);
  const responses = countedRows("r", input);
  const [opensByDay, responsesByDay] = await Promise.all([
    prisma.$queryRaw<{ day: string; count: number }[]>`
      SELECT to_char(d."created_at", 'YYYY-MM-DD') AS day, count(*)::int AS count
      FROM "Display" d WHERE ${displays} GROUP BY 1
    `,
    prisma.$queryRaw<{ day: string; responses: number; completedResponses: number }[]>`
      SELECT to_char(r."created_at", 'YYYY-MM-DD') AS day, count(*)::int AS responses,
        (count(*) FILTER (WHERE r."finished"))::int AS "completedResponses"
      FROM "Response" r WHERE ${responses} GROUP BY 1
    `,
  ]);
  const series = toDistributionTimeSeries({
    range: input.range,
    opens: opensByDay,
    responses: responsesByDay,
  });
  if (input.distribution.type !== "social_post") return { ...series, networks: null };

  const [opensByNetwork, responsesByNetwork] = await Promise.all([
    prisma.$queryRaw<{ source: string | null; count: number }[]>`
      SELECT ${networkOf(Prisma.sql`d."source"`)} AS source, count(*)::int AS count
      FROM "Display" d WHERE ${displays} GROUP BY 1
    `,
    prisma.$queryRaw<{ source: string | null; count: number }[]>`
      SELECT ${networkOf(Prisma.sql`r."meta"->>'source'`)} AS source, count(*)::int AS count
      FROM "Response" r WHERE ${responses} GROUP BY 1
    `,
  ]);
  return {
    ...series,
    networks: toNetworkStats({
      opens: opensByNetwork,
      responses: responsesByNetwork,
    }),
  };
};

/**
 * Each distribution's share of a link survey's responses, by distribution ID, adding up to 100 when the
 * survey has responses. Every response of a link survey belongs to one distribution: one that names none
 * counts under the Survey link, and a distribution with responses can't be deleted.
 */
export const getDistributionResponseShares = async (survey: {
  id: string;
  type: "link" | "app";
}): Promise<Map<string, number>> => {
  const surveyId = survey.id;
  const [distributions, counts] = await Promise.all([
    prisma.distribution.findMany({
      where: { surveyId },
      select: { id: true, isSurveyLink: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: DISTRIBUTIONS_PER_SURVEY_MAX,
    }),
    prisma.response.groupBy({ by: ["distributionId"], where: { surveyId }, _count: { _all: true } }),
  ]);
  const surveyLinkId =
    survey.type === "link" ? distributions.find(({ isSurveyLink }) => isSurveyLink)?.id : undefined;
  const responsesById = new Map(distributions.map(({ id }) => [id, 0]));
  for (const row of counts) {
    const id = row.distributionId ?? surveyLinkId;
    const current = id === undefined ? undefined : responsesById.get(id);
    if (id !== undefined && current !== undefined) responsesById.set(id, current + row._count._all);
  }
  return toResponseShares(responsesById);
};
