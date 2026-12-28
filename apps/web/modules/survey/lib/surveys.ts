import "server-only";
import { prisma } from "@formbricks/database";
import { hasPrismaErrorCode } from "@formbricks/database/errors";
import { Prisma, type SurveyStatus } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { loggableError } from "@/lib/utils/loggable-error";
import { validateInputs } from "@/lib/utils/validate";
import { drainDeletionCleanups } from "@/modules/deletion-cleanup/lib/drain";
import { enqueueSurveyDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import { deletePrivateSegmentIfUnused } from "@/modules/ee/contacts/segments/lib/segments";
import {
  SurveyLinkedCreativesError,
  type TLinkedCreative,
  findLinkedCreatives,
  unlinkSurveyCreatives,
} from "@/modules/ee/creatives/lib/linked-creatives";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { getSurveyFlatFileKeyReader } from "@/modules/storage/lib/survey-response-files";
import { SURVEY_PURGE_ROW_BATCH_SIZE } from "@/modules/survey/archive/lib/constants";
import {
  type TSurveyDeleteGuard,
  deleteSurveyInvitesInBatches,
  deleteSurveyRowsInBatches,
  markSurveyDeleting,
  markSurveyPurging,
} from "@/modules/survey/archive/lib/purge-survey-data";
import { restartSurveyRetention } from "@/modules/survey/archive/lib/retention-restart";
import { SurveyPurgingError } from "@/modules/survey/archive/lib/survey-purging-error";

/** Refuses the delete (`SurveyLinkedCreativesError`, 409) while linked creatives open the survey. */
const refuseIfLinkedCreatives: TSurveyDeleteGuard = async (client, survey) => {
  const linkedCreatives = await findLinkedCreatives(client, survey);
  if (linkedCreatives.length > 0) {
    throw new SurveyLinkedCreativesError("delete", linkedCreatives);
  }
};

// The survey row lock prevents new responses. One extra row signals that the final transaction would
// exceed a batch. Roll it back so a retry or the archive purge drains those responses in short batches.
const collectLateResponseKeys = async (
  tx: Prisma.TransactionClient,
  surveyId: string,
  readFlatKeys: Awaited<ReturnType<typeof getSurveyFlatFileKeyReader>>
) => {
  if (readFlatKeys) {
    const rows = await tx.$queryRaw<{ data: unknown }[]>`
      DELETE FROM "Response"
      WHERE "id" IN (
        SELECT "id" FROM "Response" WHERE "surveyId" = ${surveyId} LIMIT ${SURVEY_PURGE_ROW_BATCH_SIZE + 1}
      )
      RETURNING "data"
    `;
    if (rows.length <= SURVEY_PURGE_ROW_BATCH_SIZE) return readFlatKeys(rows);
  } else {
    // No files to capture. Probe the (surveyId, createdAt) index before allowing the foreign-key cascade.
    const overflow = await tx.response.findFirst({
      where: { surveyId },
      orderBy: { createdAt: "asc" },
      skip: SURVEY_PURGE_ROW_BATCH_SIZE,
      select: { id: true },
    });
    if (!overflow) return [];
  }
  throw new Error(`Survey ${surveyId} exceeded one batch of late responses. Retry the delete.`);
};

/**
 * Permanently deletes a survey, cascades private-segment cleanup, and removes what it leaves outside the
 * database: its respondents' uploads and its Hub records.
 *
 * Every delete works in steps, so that no statement or transaction grows with the survey's size (ENG-7967,
 * ENG-7803):
 * 1. The survey is marked (`purgingAt`) in a short transaction under its row lock. From then on it can't
 *    be restored or linked by a creative, and every later attempt finishes it.
 *    - The archive purge (`options.purgeCutoff`, `markSurveyPurging`) marks it while it is still eligible
 *      at the cutoff (archived before it, not held by a retention exemption; `getSurveyPurgeEligibleWhere`).
 *      A restore or an exemption that lands first wins: the survey is treated as gone
 *      (ResourceNotFoundError) and nothing is written.
 *    - The app's delete (`markSurveyDeleting`) refuses while linked creatives open the survey, with
 *      `SurveyLinkedCreativesError` (409), checked again under the row lock a creative write linking the
 *      survey also takes: a refused delete changes nothing.
 * 2. `deleteSurveyRowsInBatches` deletes its responses, then its displays, in bounded batches.
 * 3. `deleteSurveyInvitesInBatches` deletes its invites in bounded batches: as the survey row's cascade,
 *    millions of them ran the transaction below past its timeout.
 * 4. The transaction below deletes the survey row, guarded on `purgingAt` being set.
 * A delete interrupted anywhere after step 1 is finished by the next attempt, or by the next archive purge
 * run, which picks up every marked survey: a survey already marked skips step 1's checks.
 *
 * Every statement that deletes responses (steps 2 and 3, and the transaction below) queues the flat upload
 * keys (pre-#8044, outside the survey's upload folder) of the rows it deletes, read from those rows in the
 * same transaction: a key a response update adds while the delete runs can't escape the queue.
 *
 * The rest of the cleanup is queued in the same transaction (`enqueueSurveyDeletionCleanups`): a delete
 * that commits always gets it, retried until done, and one that rolls back touches no file and no Hub
 * record. The storage part is drained straight after commit; the Hub part a few minutes later, once any
 * record still on its way has landed.
 *
 * Creatives: archived creatives don't hold a survey, and the transaction unlinks every creative still
 * pointing at it (none of them linked: the mark refused those, and no link lands after it). The archive
 * purge unlinks linked creatives too, instead of refusing, so a survey archived 30 days ago can't fail the
 * purge forever. What was unlinked goes to `onCreativesUnlinked` after commit, for the caller's audit.
 */
export const deleteSurvey = async (
  surveyId: string,
  options?: {
    purgeCutoff?: Date;
    /** Runs in the delete's transaction, after the survey is gone: a record that must commit with it. */
    inTransaction?: (tx: Prisma.TransactionClient) => Promise<void>;
    /** After commit, with the creatives the delete unlinked; never called when it unlinked none. */
    onCreativesUnlinked?: (
      creatives: TLinkedCreative[],
      context: { organizationId: string }
    ) => Promise<void>;
  }
) => {
  validateInputs([surveyId, ZId]);
  const purgeCutoff = options?.purgeCutoff;
  const isPurge = purgeCutoff !== undefined;

  try {
    if (isPurge) {
      await markSurveyPurging(surveyId, purgeCutoff);
    } else {
      await markSurveyDeleting(surveyId, refuseIfLinkedCreatives);
    }
    await deleteSurveyRowsInBatches(surveyId);
    await deleteSurveyInvitesInBatches(surveyId);

    // Flat keys only: the folder delete takes every key filed under the survey; a key filed under another
    // survey is never ours to delete.
    const readFlatKeys = await getSurveyFlatFileKeyReader(surveyId);

    const { deletedSurvey, drainNowIds, unlinked } = await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ workspaceId: string; organizationId: string }[]>`
        SELECT s."workspaceId", w."organizationId"
        FROM "Survey" s
        JOIN "Workspace" w ON w."id" = s."workspaceId"
        WHERE s."id" = ${surveyId}
        FOR UPDATE OF s
      `;
      // Only a marked survey is deleted; restoreSurvey refuses one, so the mark stays committed.
      const stillMarked =
        (await tx.survey.findFirst({
          where: { id: surveyId, purgingAt: { not: null } },
          select: { id: true },
        })) !== null;
      if (!locked || !stillMarked) {
        throw new ResourceNotFoundError("Survey", surveyId);
      }

      // A response that landed after the batches would go by FK cascade, taking the upload keys in
      // `response.data` with it, so it is deleted here and its keys queued below. No new one can land:
      // creating a response takes a key-share lock on the survey row, which the lock above holds off.
      const fileUrls = await collectLateResponseKeys(tx, surveyId, readFlatKeys);

      // The Destination foreign key is NO ACTION: every creative still pointing here must go
      // first, or the delete below fails.
      const unlinkedCreatives = await unlinkSurveyCreatives(tx, {
        surveyId,
        workspaceId: locked.workspaceId,
        include: "all",
      });

      const { drainNowIds: enqueuedDrainNowIds } = await enqueueSurveyDeletionCleanups(tx, {
        organizationId: locked.organizationId,
        workspaceId: locked.workspaceId,
        surveyId,
        fileUrls,
      });

      const removedSurvey = await tx.survey.delete({
        where: {
          id: surveyId,
        },
        include: {
          segment: true,
          triggers: {
            include: {
              actionClass: true,
            },
          },
        },
      });

      if (removedSurvey.type === "app" && removedSurvey.segment?.isPrivate) {
        // Kept while another segment nests it (ENG-7269), or another survey still links it.
        await deletePrivateSegmentIfUnused(removedSurvey.segment.id, removedSurvey.workspaceId, tx);
      }

      await options?.inTransaction?.(tx);
      await requestEmailAuditErasureRequired({ surveyId }, tx);

      return {
        deletedSurvey: removedSurvey,
        drainNowIds: enqueuedDrainNowIds,
        unlinked: { creatives: unlinkedCreatives, organizationId: locked.organizationId },
      };
    });

    // The survey is already gone, so a failure here must not reach the caller, who would retry a delete
    // that happened: what isn't done now stays queued for the drain job.
    try {
      await drainDeletionCleanups({ ids: drainNowIds });
    } catch (error) {
      logger.error(
        { err: loggableError(error), surveyId },
        "Deferred a deleted survey's storage cleanup to the drain job"
      );
    }

    // Same reason: the unlink committed with the delete, so a failed report is logged, never thrown.
    if (unlinked.creatives.length > 0 && options?.onCreativesUnlinked) {
      try {
        await options.onCreativesUnlinked(unlinked.creatives, { organizationId: unlinked.organizationId });
      } catch (error) {
        logger.error(
          { err: loggableError(error), surveyId },
          "Failed to report the creatives a survey delete unlinked"
        );
      }
    }

    return deletedSurvey;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (hasPrismaErrorCode(error, PrismaErrorType.RecordNotFound)) {
        logger.warn({ surveyId }, "Survey not found during delete");
        throw new ResourceNotFoundError("Survey", surveyId);
      }

      logger.error({ err: loggableError(error), surveyId }, "Error deleting survey");
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

/**
 * Soft-delete (archive) a survey. Archived surveys are hidden from the default list, stop
 * collecting responses, and are permanently deleted by the purge job after the retention window.
 * - Sets archivedAt to now. publishOn is preserved so restore returns the survey unchanged: the
 *   scheduling job already excludes archived surveys (archivedAt: null) from its publish/close scan,
 *   so an archived survey can't auto-publish regardless — clearing publishOn would only destroy a
 *   scheduled launch date that restore is supposed to hand back.
 * - If the survey was inProgress, moves it to paused so response/display intake stops immediately.
 * - Idempotent: archiving an already-archived survey is a no-op.
 * - `options.tx` runs it inside the caller's transaction, for a caller that has locked and re-checked the
 *   survey there first (the data retention sweep).
 */
export const archiveSurvey = async (surveyId: string, options?: { tx?: Prisma.TransactionClient }) => {
  validateInputs([surveyId, ZId]);

  const archive = async (tx: Prisma.TransactionClient) => {
    // Lock the row like restoreSurvey does, so two concurrent archives cannot each write an
    // archivedAt: the second waits, then sees the first one's timestamp and becomes a no-op.
    const [survey] = await tx.$queryRaw<{ id: string; status: SurveyStatus; archivedAt: Date | null }[]>`
      SELECT "id", "status", "archivedAt"
      FROM "Survey"
      WHERE "id" = ${surveyId}
      FOR UPDATE
    `;

    if (!survey) {
      throw new ResourceNotFoundError("Survey", surveyId);
    }

    const previous = { id: survey.id, status: survey.status, archivedAt: survey.archivedAt };
    if (survey.archivedAt) {
      return { ...previous, changed: false, previous };
    }

    const updated = await tx.survey.update({
      where: { id: surveyId },
      data: {
        archivedAt: new Date(),
        ...(survey.status === "inProgress" ? { status: "paused" } : {}),
      },
      select: { id: true, status: true, archivedAt: true },
    });
    return { ...updated, changed: true, previous };
  };

  try {
    return options?.tx ? await archive(options.tx) : await prisma.$transaction(archive);
  } catch (error) {
    if (error instanceof ResourceNotFoundError) {
      throw error;
    }

    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      // Defensive only: the FOR UPDATE above holds the row, so a concurrent delete cannot reach this.
      // A row that vanished for any other reason is a not-found, not a 500, matching restoreSurvey.
      if (error.code === "P2025") {
        logger.warn({ surveyId }, "Survey not found during archive");
        throw new ResourceNotFoundError("Survey", surveyId);
      }

      logger.error({ err: loggableError(error), surveyId }, "Error archiving survey");
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

/**
 * Restore an archived survey by clearing archivedAt. The survey keeps its current status. Restoring one
 * the surveys policy archived gives it a full data retention period again (`restartSurveyRetention`), in the same
 * transaction, with the survey locked; `retentionExemptionId` is the exemption that made, if any.
 * Restoring a survey that isn't archived writes nothing, so it doesn't count as a change to it either.
 * A survey the archive purge has started on (`purgingAt` set) is refused with `SurveyPurgingError` and
 * nothing is written: the purge deletes in batches, so part of its data is already gone for good.
 */
export const restoreSurvey = async (surveyId: string, options?: { restoredById?: string | null }) => {
  validateInputs([surveyId, ZId]);

  try {
    return await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<
        { status: SurveyStatus; archivedAt: Date | null; purgingAt: Date | null; organizationId: string }[]
      >`
        SELECT s."status", s."archivedAt", s."purgingAt", w."organizationId"
        FROM "Survey" s
        JOIN "Workspace" w ON w."id" = s."workspaceId"
        WHERE s."id" = ${surveyId}
        FOR UPDATE OF s
      `;
      if (!locked) {
        throw new ResourceNotFoundError("Survey", surveyId);
      }
      if (locked.purgingAt) {
        // Not cleared either: the purged rows can't come back, so the survey stays on its way out.
        throw new SurveyPurgingError();
      }
      if (!locked.archivedAt) {
        // Nothing to restore: no write, which would bump updated_at (a "no changes" clock) for nothing.
        return {
          id: surveyId,
          status: locked.status,
          archivedAt: null,
          retentionExemptionId: null,
          changed: false,
          previous: { id: surveyId, status: locked.status, archivedAt: null },
        };
      }
      const previous = { id: surveyId, status: locked.status, archivedAt: locked.archivedAt };
      const survey = await tx.survey.update({
        where: { id: surveyId },
        data: { archivedAt: null },
        select: { id: true, status: true, archivedAt: true },
      });
      const { exemptionId } = await restartSurveyRetention(tx, {
        surveyId,
        organizationId: locked.organizationId,
        restoredById: options?.restoredById ?? null,
      });
      return { ...survey, retentionExemptionId: exemptionId, changed: true, previous };
    });
  } catch (error) {
    if (error instanceof ResourceNotFoundError) {
      logger.warn({ surveyId }, "Survey not found during restore");
      throw error;
    }

    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2025") {
        logger.warn({ surveyId }, "Survey not found during restore");
        throw new ResourceNotFoundError("Survey", surveyId);
      }

      logger.error({ err: loggableError(error), surveyId }, "Error restoring survey");
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};
