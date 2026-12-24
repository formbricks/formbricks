import "server-only";
import { prisma } from "@formbricks/database";
import type { SurveyInviteWhereInput } from "@formbricks/database/prisma";
import { type TSurveyInviteRecord, surveyInviteSelect } from "./service";
import type { TSurveyInviteStatus } from "./status";

/** Listing a survey's invites (spec 5.2): the filters, the status conditions and the keyset page. */

export type TSurveyInviteListFilter = {
  surveyId: string;
  statuses?: readonly TSurveyInviteStatus[];
  externalReferences?: readonly string[];
  contactId?: string;
  workflowId?: string;
  createdAtGte?: Date;
  createdAtGt?: Date;
  createdAtLte?: Date;
  createdAtLt?: Date;
};

/** The condition for one status: the order of ADR 0092 as columns, `expired` against `now`. */
const statusWhere = (status: TSurveyInviteStatus, now: Date): SurveyInviteWhereInput => {
  const live = { completedAt: null, revokedAt: null };
  const notExpired = { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
  switch (status) {
    case "completed":
      return { completedAt: { not: null } };
    case "revoked":
      return { completedAt: null, revokedAt: { not: null } };
    case "expired":
      return { ...live, expiresAt: { lte: now } };
    case "started":
      return { ...live, ...notExpired, startedAt: { not: null } };
    case "opened":
      return { ...live, ...notExpired, startedAt: null, openedAt: { not: null } };
    case "created":
      return { ...live, ...notExpired, startedAt: null, openedAt: null };
  }
  throw new Error("Unhandled survey invite status", { cause: status satisfies never });
};

const listWhere = (filter: TSurveyInviteListFilter, now: Date): SurveyInviteWhereInput => ({
  surveyId: filter.surveyId,
  ...(filter.externalReferences ? { externalReference: { in: [...filter.externalReferences] } } : {}),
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
