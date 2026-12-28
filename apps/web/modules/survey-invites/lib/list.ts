import "server-only";
import { prisma } from "@formbricks/database";
import type { SurveyInviteWhereInput } from "@formbricks/database/prisma";
import { type TSurveyInviteRecord, surveyInviteSelect } from "./service";
import { SURVEY_INVITE_LIVE_STATUSES, type TSurveyInviteStatus } from "./status";

/** Listing a survey's invites (spec 5.2): the filters, the status conditions and the keyset page. */

export type TSurveyInviteListFilter = {
  surveyId: string;
  statuses?: readonly TSurveyInviteStatus[];
  externalReferences?: readonly string[];
  distributionId?: string;
  contactId?: string;
  workflowId?: string;
  createdAtGte?: Date;
  createdAtGt?: Date;
  createdAtLte?: Date;
  createdAtLt?: Date;
};

/** The condition for one status: the stored status (ADR 0115), and `expired` read against `now`. */
const statusWhere = (status: TSurveyInviteStatus, now: Date): SurveyInviteWhereInput => {
  switch (status) {
    case "completed":
    case "revoked":
      return { status };
    case "expired":
      return { status: { in: [...SURVEY_INVITE_LIVE_STATUSES] }, expiresAt: { lte: now } };
    case "created":
    case "opened":
    case "started":
      return { status, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
  }
  throw new Error("Unhandled survey invite status", { cause: status satisfies never });
};

const listWhere = (filter: TSurveyInviteListFilter, now: Date): SurveyInviteWhereInput => ({
  surveyId: filter.surveyId,
  ...(filter.externalReferences ? { externalReference: { in: [...filter.externalReferences] } } : {}),
  ...(filter.distributionId ? { distributionId: filter.distributionId } : {}),
  ...(filter.contactId ? { contactId: filter.contactId } : {}),
  ...(filter.workflowId ? { workflowId: filter.workflowId } : {}),
  createdAt: {
    ...(filter.createdAtGte ? { gte: filter.createdAtGte } : {}),
    ...(filter.createdAtGt ? { gt: filter.createdAtGt } : {}),
    ...(filter.createdAtLte ? { lte: filter.createdAtLte } : {}),
    ...(filter.createdAtLt ? { lt: filter.createdAtLt } : {}),
  },
  ...(filter.statuses ? { OR: filter.statuses.map((status) => statusWhere(status, now)) } : {}),
});

/**
 * One page of a survey's invites, keyset-paginated on (creation time, id), and the total when asked for.
 * Returns `limit + 1` rows at most, so the caller can tell whether another page follows.
 */
export const listSurveyInvites = async ({
  filter,
  direction,
  limit,
  after,
  includeTotalCount,
  now,
}: {
  filter: TSurveyInviteListFilter;
  direction: "asc" | "desc";
  limit: number;
  after: { createdAt: Date; id: string } | null;
  includeTotalCount: boolean;
  now: Date;
}): Promise<{ rows: TSurveyInviteRecord[]; totalCount: number | null }> => {
  const where = listWhere(filter, now);
  const beyond = direction === "desc" ? "lt" : "gt";
  const page: SurveyInviteWhereInput = after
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
    prisma.surveyInvite.findMany({
      where: page,
      orderBy: [{ createdAt: direction }, { id: direction }],
      take: limit + 1,
      select: surveyInviteSelect,
    }),
    includeTotalCount ? prisma.surveyInvite.count({ where }) : Promise.resolve(null),
  ]);

  return { rows, totalCount };
};
