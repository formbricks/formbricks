import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import { convertFloatTo2Decimal } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/utils";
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

type TResetSurvey = { workspaceId: string; organizationId: string };

/**
 * Delete every response of the survey, then mark their email audit for erasure and queue their Hub
 * cleanup from the ids the `DELETE` itself returned. The deleted, marked and queued sets are therefore
 * one snapshot: a response submitted while the reset runs is either deleted (and cleaned up) by it or
 * survives it. The audit is matched by id because `OutboundEmailAudit.responseId` has no foreign key, so
 * it outlives the row.
 *
 * The survey is held `FOR KEY SHARE` first. That conflicts with the `FOR UPDATE` a workspace,
 * organization or survey delete takes on its surveys before it marks the audit and cascades the
 * responses, so those serialize against the reset instead of deadlocking on response then audit rows
 * held in opposite orders. It does not conflict with a response insert (whose foreign key takes the same
 * lock) or a survey edit, so live submissions are not held up for the reset's duration.
 */
const deleteResetResponses = async (tx: Prisma.TransactionClient, surveyId: string): Promise<number> => {
  const [survey] = await tx.$queryRaw<TResetSurvey[]>`
    SELECT s."workspaceId", w."organizationId"
    FROM "Survey" s
    JOIN "Workspace" w ON w."id" = s."workspaceId"
    WHERE s."id" = ${surveyId}
    FOR KEY SHARE OF s
  `;
  if (!survey) return 0;

  const deleted = await tx.$queryRaw<{ id: string }[]>`
    DELETE FROM "Response" WHERE "surveyId" = ${surveyId} RETURNING "id"
  `;
  if (deleted.length === 0) return 0;
  const responseIds = deleted.map(({ id }) => id);

  await requestEmailAuditErasureRequired({ responseIds }, tx);

  await enqueueSurveyResponsesHubCleanups(tx, {
    organizationId: survey.organizationId,
    workspaceId: survey.workspaceId,
    surveyId,
    responseIds,
    tenantIds: await readHubTenantIds(tx, survey.organizationId),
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
        const deletedResponses = await deleteResetResponses(tx, surveyId);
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
