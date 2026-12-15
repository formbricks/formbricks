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

/** Response ids read per page of the reset's Hub-cleanup scan; ordered by (createdAt, id) to use the survey index. */
const RESET_RESPONSE_ID_PAGE_SIZE = 1000;

type TLockedResetSurvey = { workspaceId: string; organizationId: string };
type TResponseIdCursor = { createdAt: Date; id: string };

const afterIdCursor = (cursor: TResponseIdCursor) => ({
  OR: [{ createdAt: { gt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { gt: cursor.id } }],
});

/** Scan the survey's response ids in keyset pages and queue their chunked Hub cleanup, if any directory exists. */
const queueResetHubCleanups = async (
  tx: Prisma.TransactionClient,
  surveyId: string,
  lockedSurvey: TLockedResetSurvey
): Promise<void> => {
  const tenantIds = await readHubTenantIds(tx, lockedSurvey.organizationId);
  if (tenantIds.length === 0) return;

  const settledAt = new Date(Date.now() + CLEANUP_SETTLE_MS);
  let cursor: TResponseIdCursor | undefined;
  for (;;) {
    const page = await tx.response.findMany({
      where: { surveyId, ...(cursor ? afterIdCursor(cursor) : {}) },
      select: { id: true, createdAt: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: RESET_RESPONSE_ID_PAGE_SIZE,
    });
    if (page.length === 0) break;

    await enqueueSurveyResponsesHubCleanups(tx, {
      organizationId: lockedSurvey.organizationId,
      workspaceId: lockedSurvey.workspaceId,
      surveyId,
      responseIds: page.map(({ id }) => id),
      tenantIds,
      nextAttemptAt: settledAt,
    });

    if (page.length < RESET_RESPONSE_ID_PAGE_SIZE) break;
    const lastRow = page.at(-1);
    if (!lastRow) break;
    cursor = { createdAt: lastRow.createdAt, id: lastRow.id };
  }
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
        // survey row) while the ids are scanned and deleted: the reset stays all-or-nothing over the
        // responses that existed when it started. For a very large survey the scan extends that lock
        // window inside the reset's existing single bounded transaction (ENG-3285); chunked background
        // resets remain a separate follow-up.
        const [lockedSurvey] = await tx.$queryRaw<TLockedResetSurvey[]>`
          SELECT s."workspaceId", w."organizationId"
          FROM "Survey" s
          JOIN "Workspace" w ON w."id" = s."workspaceId"
          WHERE s."id" = ${surveyId}
          FOR UPDATE OF s
        `;

        if (lockedSurvey) await queueResetHubCleanups(tx, surveyId, lockedSurvey);

        await requestEmailAuditErasureRequired({ responsesOfSurveyId: surveyId }, tx);
        const deletedResponses = await tx.response.deleteMany({ where: { surveyId } });
        const deletedDisplays = await tx.display.deleteMany({ where: { surveyId } });
        return [deletedResponses, deletedDisplays] as const;
      },
      { timeout: SURVEY_RESET_TRANSACTION_TIMEOUT_MS }
    );

    // Runs after the rows are gone so a storage failure can never delete files whose responses
    // survived. It logs and swallows storage errors, so cleanup cannot turn a committed reset into a
    // failed one.
    await deleteSurveyResponseFiles(fileUrls, workspaceId, surveyId);

    return {
      deletedResponsesCount: deletedResponsesCount.count,
      deletedDisplaysCount: deletedDisplaysCount.count,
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
