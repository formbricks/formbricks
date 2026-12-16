import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import { convertFloatTo2Decimal } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/utils";
import { CLEANUP_SETTLE_MS } from "@/modules/deletion-cleanup/lib/constants";
import { enqueueSurveyResponsesHubCleanups, readHubTenantIds } from "@/modules/deletion-cleanup/lib/enqueue";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import {
  collectSurveyResponseFileUrls,
  deleteSurveyResponseFiles,
} from "@/modules/storage/lib/survey-response-files";

/**
 * Execution budget for a survey reset, which deletes every response (with its cascades) and display of
 * the survey in one batch, so its cost grows with the survey. Prisma's timeout cancels nothing on the
 * server — the statements run to completion either way — so a budget below that only turns a reset
 * that was about to commit into a rolled-back failure (ENG-3285). `maxWait` stays the client default.
 */
const SURVEY_RESET_TRANSACTION_TIMEOUT_MS = 120_000;

type TLockedResetSurvey = { workspaceId: string; organizationId: string };

/**
 * Delete every response of the survey and queue the Hub cleanup of exactly the rows deleted. The ids come
 * from the `DELETE` itself (`RETURNING`), so the cleanup set and the deleted set are one snapshot: an
 * earlier keyset scan could miss a row whose `createdAt` a concurrent update moved behind its cursor,
 * and `deleteMany` would still delete it. Without a feedback directory there is nothing to clean up in
 * the Hub, so the ids are not read at all.
 */
const deleteResetResponses = async (
  tx: Prisma.TransactionClient,
  surveyId: string,
  lockedSurvey: TLockedResetSurvey | undefined
): Promise<number> => {
  const tenantIds = lockedSurvey ? await readHubTenantIds(tx, lockedSurvey.organizationId) : [];
  if (!lockedSurvey || tenantIds.length === 0) {
    const { count } = await tx.response.deleteMany({ where: { surveyId } });
    return count;
  }

  const deleted = await tx.$queryRaw<{ id: string }[]>`
    DELETE FROM "Response" WHERE "surveyId" = ${surveyId} RETURNING "id"
  `;
  await enqueueSurveyResponsesHubCleanups(tx, {
    organizationId: lockedSurvey.organizationId,
    workspaceId: lockedSurvey.workspaceId,
    surveyId,
    responseIds: deleted.map(({ id }) => id),
    tenantIds,
    nextAttemptAt: new Date(Date.now() + CLEANUP_SETTLE_MS),
  });
  return deleted.length;
};

export const deleteResponsesAndDisplaysForSurvey = async (
  surveyId: string
): Promise<{ deletedResponsesCount: number; deletedDisplaysCount: number }> => {
  try {
    // Read the file-upload answers while the responses still exist (see collectSurveyResponseFileUrls).
    const { fileUrls, workspaceId } = await collectSurveyResponseFileUrls(surveyId);

    // Delete all responses for this survey

    const [deletedResponsesCount, deletedDisplaysCount] = await prisma.$transaction(
      async (tx) => {
        // Lock the survey so no response can be inserted (its foreign key takes a key-share lock on the
        // survey row) while the reset runs: it stays all-or-nothing over the responses that existed when
        // it started. Chunked background resets for very large surveys remain a follow-up (ENG-3285).
        const [lockedSurvey] = await tx.$queryRaw<TLockedResetSurvey[]>`
          SELECT s."workspaceId", w."organizationId"
          FROM "Survey" s
          JOIN "Workspace" w ON w."id" = s."workspaceId"
          WHERE s."id" = ${surveyId}
          FOR UPDATE OF s
        `;

        await requestEmailAuditErasureRequired({ responsesOfSurveyId: surveyId }, tx);
        const deletedResponses = await deleteResetResponses(tx, surveyId, lockedSurvey);
        const deletedDisplays = await tx.display.deleteMany({ where: { surveyId } });
        return [deletedResponses, deletedDisplays.count] as const;
      },
      { timeout: SURVEY_RESET_TRANSACTION_TIMEOUT_MS }
    );

    // Runs after the rows are gone so a storage failure can never delete files whose responses
    // survived. It logs and swallows storage errors, so cleanup cannot turn a committed reset into a
    // failed one.
    await deleteSurveyResponseFiles(fileUrls, workspaceId, surveyId);

    return {
      deletedResponsesCount,
      deletedDisplaysCount,
    };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

export const getQuotasSummary = async (surveyId: string) => {
  try {
    const quotas = await prisma.surveyQuota.findMany({
      where: {
        surveyId: surveyId,
      },
      select: {
        _count: {
          select: {
            quotaLinks: {
              where: {
                status: "screenedIn",
              },
            },
          },
        },
        id: true,
        name: true,
        limit: true,
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    return quotas.map((quota) => {
      const { _count, ...rest } = quota;
      const count = _count.quotaLinks;

      return {
        ...rest,
        count,
        percentage: quota.limit > 0 ? convertFloatTo2Decimal((count / quota.limit) * 100) : 0,
      };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};
