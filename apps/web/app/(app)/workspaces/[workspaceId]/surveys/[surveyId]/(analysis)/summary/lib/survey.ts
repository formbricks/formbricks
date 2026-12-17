import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { DatabaseError } from "@formbricks/types/errors";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { convertFloatTo2Decimal } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/utils";
import { loggableError } from "@/lib/utils/loggable-error";
import { drainAfterCommit } from "@/modules/deletion-cleanup/lib/drain-after-commit";
import { enqueueResponsesDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { collectResponseFileUrls, getSurveyUploadElementIds } from "@/modules/storage/utils";

/**
 * Execution budget for a survey reset, which deletes every response (with its cascades) and display of
 * the survey in one transaction, so its cost grows with the survey. Prisma's timeout cancels nothing on
 * the server — the statements run to completion either way — so a budget below that only turns a reset
 * that was about to commit into a rolled-back failure (ENG-3285). `maxWait` stays the client default.
 */
const SURVEY_RESET_TRANSACTION_TIMEOUT_MS = 120_000;

/**
 * Responses deleted per statement. Each statement returns its rows' `data`, where their file URLs live, so
 * the batch bounds how many answer blobs are held at once; the ids and URLs still add up across batches.
 */
const RESET_DELETE_BATCH_SIZE = 500;

/**
 * A response's position in the reset's keyset order. `createdAt` is the column's text form: a
 * `timestamp(3)` read back as text and bound with a cast round-trips exactly, whatever the session's time
 * zone (the driver adapter relabels timestamps, see `lib/utils/database-clock.ts`).
 */
type TResetCursor = { createdAt: string; id: string };

type TResetSurvey = {
  workspaceId: string;
  organizationId: string;
  blocks: TSurveyBlock[] | null;
  questions: Parameters<typeof getSurveyUploadElementIds>[0]["questions"];
};

type TResetDeleted = { responseIds: string[]; fileUrls: string[] };

/**
 * Delete one keyset page of the survey's responses. `picked` is the page as ordered by the index, and the
 * next cursor is its last row: not the `RETURNING` values, which a concurrent update of `created_at` can
 * move ahead and so skip rows. A picked row a concurrent delete already took comes back with `deleted`
 * false.
 */
const deleteResetPage = (
  tx: Prisma.TransactionClient,
  surveyId: string,
  cursor: TResetCursor | undefined
) => {
  const afterCursor = cursor
    ? Prisma.sql`AND ("created_at", "id") > (${cursor.createdAt}::timestamp(3), ${cursor.id})`
    : Prisma.empty;
  return tx.$queryRaw<(TResetCursor & { data: unknown; deleted: boolean })[]>`
    WITH picked AS MATERIALIZED (
      SELECT "id", "created_at" FROM "Response"
      WHERE "surveyId" = ${surveyId} ${afterCursor}
      ORDER BY "created_at", "id"
      LIMIT ${RESET_DELETE_BATCH_SIZE}
    ),
    deleted AS (
      DELETE FROM "Response" r USING picked p WHERE r."id" = p."id" AND r."surveyId" = ${surveyId}
      RETURNING r."id", r."data"
    )
    SELECT p."id", p."created_at"::text AS "createdAt", d."data", d."id" IS NOT NULL AS "deleted"
    FROM picked p LEFT JOIN deleted d ON d."id" = p."id"
    ORDER BY p."created_at", p."id"
  `;
};

/**
 * One keyset pass over the survey's responses from the beginning, adding the ids and file URLs of the rows
 * it deleted to `into`.
 */
const deleteResetPass = async (
  tx: Prisma.TransactionClient,
  surveyId: string,
  uploadElementIds: ReturnType<typeof getSurveyUploadElementIds>,
  into: TResetDeleted
): Promise<void> => {
  let cursor: TResetCursor | undefined;
  for (;;) {
    const page = await deleteResetPage(tx, surveyId, cursor);
    const last = page.at(-1);
    if (!last) return;
    cursor = { createdAt: last.createdAt, id: last.id };
    addResetDeleted(
      page.filter(({ deleted }) => deleted),
      surveyId,
      uploadElementIds,
      into
    );
  }
};

/**
 * Delete whatever the keyset pass left: a response that landed behind its cursor. One statement, so it
 * sees every row committed before it starts, and a row updated after that is still matched on its
 * `surveyId` and deleted. Normally it deletes nothing, at the cost of one walk of the index.
 */
const deleteResetStragglers = (tx: Prisma.TransactionClient, surveyId: string) =>
  tx.$queryRaw<{ id: string; data: unknown }[]>`
    DELETE FROM "Response" WHERE "surveyId" = ${surveyId} RETURNING "id", "data"
  `;

const addResetDeleted = (
  rows: { id: string; data: unknown }[],
  surveyId: string,
  uploadElementIds: ReturnType<typeof getSurveyUploadElementIds>,
  into: TResetDeleted
) => {
  for (const { id, data } of rows) {
    into.responseIds.push(id);
    // One push per URL: spreading into one call throws past ~125k arguments, and forged answers can
    // carry 10,000 URLs each.
    for (const fileUrl of collectResponseFileUrls(data, uploadElementIds, surveyId))
      into.fileUrls.push(fileUrl);
  }
};

/**
 * Delete every response of the survey, then mark their email audit for erasure and queue their file and
 * Hub cleanup, all from the rows the `DELETE` statements themselves returned. The deleted, marked and
 * queued sets are therefore one snapshot: a response submitted while the reset runs is either deleted
 * (and cleaned up) by it or survives it, files included. The audit is matched by id because
 * `OutboundEmailAudit.responseId` has no foreign key, so it outlives the row.
 *
 * The responses go in batches, paged by a `(createdAt, id)` keyset on `@@index([surveyId, createdAt, id])`:
 * the rows earlier batches deleted stay in that index until the transaction commits, so re-reading from
 * the start would walk past all of them on every batch. A response can still land behind the cursor while
 * the reset runs: one committed with an earlier `createdAt`, or one whose `createdAt` a concurrent update
 * (the v2 management API can write it) moves back before it is picked. So after the keyset pass, one
 * unbatched `DELETE` by `surveyId` takes whatever is left, as the `deleteMany` it replaced did. Normally it
 * deletes nothing and costs one walk of the index; a submission that lands after it survives the reset.
 *
 * The survey is held `FOR KEY SHARE` first. That conflicts with the `FOR UPDATE` a workspace,
 * organization or survey delete takes on its surveys before it marks the audit and cascades the
 * responses, so those serialize against the reset instead of deadlocking on response then audit rows
 * held in opposite orders. It does not conflict with a response insert, whose foreign key takes the same
 * lock, so live submissions are not held up for the reset's duration. A survey save that takes the survey
 * `FOR UPDATE` does wait for the reset.
 */
const deleteResetResponses = async (
  tx: Prisma.TransactionClient,
  surveyId: string
): Promise<{ deleted: number; drainNowIds: string[] }> => {
  const [survey] = await tx.$queryRaw<TResetSurvey[]>`
    SELECT s."workspaceId", w."organizationId", s."blocks", s."questions"
    FROM "Survey" s
    JOIN "Workspace" w ON w."id" = s."workspaceId"
    WHERE s."id" = ${surveyId}
    FOR KEY SHARE OF s
  `;
  if (!survey) return { deleted: 0, drainNowIds: [] };
  const uploadElementIds = getSurveyUploadElementIds({ blocks: survey.blocks, questions: survey.questions });

  const deleted: TResetDeleted = { responseIds: [], fileUrls: [] };
  await deleteResetPass(tx, surveyId, uploadElementIds, deleted);
  addResetDeleted(await deleteResetStragglers(tx, surveyId), surveyId, uploadElementIds, deleted);
  const { responseIds, fileUrls } = deleted;
  if (responseIds.length === 0) return { deleted: 0, drainNowIds: [] };

  await requestEmailAuditErasureRequired({ responseIds }, tx);

  const { drainNowIds } = await enqueueResponsesDeletionCleanups(tx, {
    organizationId: survey.organizationId,
    workspaceId: survey.workspaceId,
    surveys: [{ surveyId, responseIds, fileUrls }],
  });
  return { deleted: responseIds.length, drainNowIds };
};

export const deleteResponsesAndDisplaysForSurvey = async (
  surveyId: string
): Promise<{ deletedResponsesCount: number; deletedDisplaysCount: number }> => {
  let result: { deletedResponsesCount: number; deletedDisplaysCount: number; drainNowIds: string[] };
  try {
    result = await prisma.$transaction(
      async (tx) => {
        const { deleted, drainNowIds } = await deleteResetResponses(tx, surveyId);
        const deletedDisplays = await tx.display.deleteMany({ where: { surveyId } });
        return { deletedResponsesCount: deleted, deletedDisplaysCount: deletedDisplays.count, drainNowIds };
      },
      { timeout: SURVEY_RESET_TRANSACTION_TIMEOUT_MS }
    );
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }

  const { drainNowIds, ...counts } = result;
  // The files are queued with the delete, so a failure here only leaves them to the drain job's retries:
  // it must not turn a committed reset into a failed one the caller would retry.
  await drainAfterCommit(drainNowIds, (error) => {
    logger.error(
      { err: loggableError(error), surveyId },
      "Failed to drain a survey reset's file cleanup; the drain job retries it"
    );
  });
  return counts;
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
