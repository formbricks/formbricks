import "server-only";
import { prisma } from "@formbricks/database";
import type {
  DistributionStatus,
  DistributionType,
  DistributionWhereInput,
} from "@formbricks/database/prisma";
import { type TDistributionRecord, distributionSelect } from "./service";

export type TDistributionListFilter = {
  surveyId: string;
  statuses?: readonly DistributionStatus[];
  types?: readonly DistributionType[];
};

/**
 * One page of a survey's distributions, keyset-paginated on (creation time, id), and the total when asked
 * for. Returns `limit + 1` rows at most, so the caller can tell whether another page follows.
 */
export const listDistributions = async ({
  filter,
  direction,
  limit,
  after,
  includeTotalCount,
}: {
  filter: TDistributionListFilter;
  direction: "asc" | "desc";
  limit: number;
  after: { createdAt: Date; id: string } | null;
  includeTotalCount: boolean;
}): Promise<{ rows: TDistributionRecord[]; totalCount: number | null }> => {
  const where: DistributionWhereInput = {
    surveyId: filter.surveyId,
    ...(filter.statuses ? { status: { in: [...filter.statuses] } } : {}),
    ...(filter.types ? { type: { in: [...filter.types] } } : {}),
  };
  const beyond = direction === "desc" ? "lt" : "gt";
  const page: DistributionWhereInput = after
    ? {
        AND: [
          where,
          {
            OR: [
              { createdAt: { [beyond]: after.createdAt } },
              { createdAt: after.createdAt, id: { [beyond]: after.id } },
            ],
          },
        ],
      }
    : where;

  const [rows, totalCount] = await Promise.all([
    prisma.distribution.findMany({
      where: page,
      orderBy: [{ createdAt: direction }, { id: direction }],
      take: limit + 1,
      select: distributionSelect,
    }),
    includeTotalCount ? prisma.distribution.count({ where }) : Promise.resolve(null),
  ]);

  return { rows, totalCount };
};
