import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma, type SurveyStatus } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { hasPrismaErrorCode } from "@/lib/utils/prisma-error";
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
import { collectSurveyResponseFileUrls } from "@/modules/storage/lib/survey-response-files";
import {
  deleteSurveyInvitesInBatches,
  deleteSurveyRowsInBatches,
  markSurveyPurging,
} from "@/modules/survey/archive/lib/purge-survey-data";
import { restartSurveyRetention } from "@/modules/survey/archive/lib/retention-restart";
import { SurveyPurgingError } from "@/modules/survey/archive/lib/survey-purging-error";

/**
 * The app's delete removes the survey's invites in batches that commit on their own, before its
 * transaction. So a delete that would be refused (no such survey, or linked creatives open it) is refused
 * before any invite goes; the transaction checks again under the row lock.
 */
const assertSurveyDeletable = async (surveyId: string): Promise<void> => {
  const survey = await prisma.survey.findUnique({ where: { id: surveyId }, select: { workspaceId: true } });
  if (!survey) throw new ResourceNotFoundError("Survey", surveyId);
  await refuseIfLinkedCreatives(prisma, { surveyId, workspaceId: survey.workspaceId });
};

/** Refuses the delete (`SurveyLinkedCreativesError`, 409) while linked creatives open the survey. */
const refuseIfLinkedCreatives = async (
  client: Parameters<typeof findLinkedCreatives>[0],
  survey: Parameters<typeof findLinkedCreatives>[1]
): Promise<void> => {
  const linkedCreatives = await findLinkedCreatives(client, survey);
  if (linkedCreatives.length > 0) {
    throw new SurveyLinkedCreativesError("delete", linkedCreatives);
  }
};

/**
 * Permanently deletes a survey, cascades private-segment cleanup, and removes what it leaves outside the
 * database: its respondents' uploads and its Hub records.
 *
 * `options.purgeCutoff` makes it the archive purge, which works in steps so that no statement or
 * transaction grows with the survey's size (ENG-7967):
 * 1. `markSurveyPurging` sets `purgingAt` in a short guarded transaction, with the survey still eligible at
 *    the cutoff (archived before it, not held by a retention exemption; `getSurveyPurgeEligibleWhere`), and
 *    queues its flat upload keys there. From then on the survey can't be restored. A restore or an exemption
 *    that lands first wins: the survey is treated as gone (ResourceNotFoundError) and nothing is written.
 * 2. and 3. `deleteSurveyRowsInBatches` deletes its responses, then its displays, in bounded batches.
 * 4. The transaction below deletes the survey row, guarded on `purgingAt` being set.
 * Every delete, the purge's and the app's, deletes the survey's invites in bounded batches before the
 * transaction below (`deleteSurveyInvitesInBatches`, ENG-7803): as its cascade, millions of them ran it
 * past its timeout.
 * A purge interrupted anywhere after step 1 is finished by the next run, eligible or not: a survey already
 * marked skips step 1's check and scan.
 *
 * The cleanup is queued in the same transaction (`enqueueSurveyDeletionCleanups`): a delete that commits
 * always gets it, retried until done, and one that rolls back touches no file and no Hub record. The
 * storage part is drained straight after commit; the Hub part a few minutes later, once any record still
 * on its way has landed.
 *
 * Creatives: while linked creatives open the survey, the delete is refused with
 * `SurveyLinkedCreativesError` (409), checked under the row lock, which a creative write linking the
 * survey also takes. Archived creatives don't hold it: they are unlinked in the same transaction. The
 * archive purge unlinks every creative instead of refusing, so a survey archived 30 days ago can't fail
 * the purge forever. What was unlinked goes to `onCreativesUnlinked` after commit, for the caller's audit.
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
      await deleteSurveyRowsInBatches(surveyId);
    } else {
      await assertSurveyDeletable(surveyId);
    }

    // The responses still left (all of them, outside the purge) go by FK cascade, taking the upload URLs
    // in `response.data` with them, so read those first. Outside the transaction on purpose: a large scan
    // must not hold the row lock the guard takes, or run into the interactive-transaction timeout. Flat
    // keys only: the folder delete takes every key filed under the survey, including ones the scan can't see (removed upload elements,
    // uploads never submitted, a response that landed after the scan); a key filed under another survey
    // is never ours to delete.
    const { fileUrls } = await collectSurveyResponseFileUrls(surveyId, { flatKeysOnly: true });

    // After the scan: an answered invite takes its response with it. Outside the transaction, so a survey
    // with millions of invites can't run it past its timeout (ENG-7803).
    await deleteSurveyInvitesInBatches(surveyId);

    const { deletedSurvey, drainNowIds, unlinked } = await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ workspaceId: string; organizationId: string }[]>`
        SELECT s."workspaceId", w."organizationId"
        FROM "Survey" s
        JOIN "Workspace" w ON w."id" = s."workspaceId"
        WHERE s."id" = ${surveyId}
        FOR UPDATE OF s
      `;
      // The purge deletes only a survey it has marked; restoreSurvey refuses one, so it stays committed.
      const stillPurging =
        !isPurge ||
        (await tx.survey.findFirst({
          where: { id: surveyId, purgingAt: { not: null } },
          select: { id: true },
        })) !== null;
      if (!locked || !stillPurging) {
        throw new ResourceNotFoundError("Survey", surveyId);
      }

      const survey = { surveyId, workspaceId: locked.workspaceId };
      if (!isPurge) {
        await refuseIfLinkedCreatives(tx, survey);
      }
      // The Destination foreign key is NO ACTION: every creative still pointing here must go
      // first, or the delete below fails.
      const unlinkedCreatives = await unlinkSurveyCreatives(tx, {
        ...survey,
        include: isPurge ? "all" : "archived",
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
      logger.error({ err: error, surveyId }, "Deferred a deleted survey's storage cleanup to the drain job");
    }

    // Same reason: the unlink committed with the delete, so a failed report is logged, never thrown.
    if (unlinked.creatives.length > 0 && options?.onCreativesUnlinked) {
      try {
        await options.onCreativesUnlinked(unlinked.creatives, { organizationId: unlinked.organizationId });
      } catch (error) {
        logger.error({ err: error, surveyId }, "Failed to report the creatives a survey delete unlinked");
      }
    }

    return deletedSurvey;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (hasPrismaErrorCode(error, PrismaErrorType.RecordNotFound)) {
        logger.warn({ surveyId }, "Survey not found during delete");
        throw new ResourceNotFoundError("Survey", surveyId);
      }

      logger.error({ error, surveyId }, "Error deleting survey");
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

      logger.error({ error, surveyId }, "Error archiving survey");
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

      logger.error({ error, surveyId }, "Error restoring survey");
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};
