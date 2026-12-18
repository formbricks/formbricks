import "server-only";
import { prisma } from "@formbricks/database";
import { retryOnTransactionConflict } from "@formbricks/database/errors";
import type { Prisma } from "@formbricks/database/prisma";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { enqueueResponseFilesDeletionCleanup } from "@/modules/deletion-cleanup/lib/enqueue";
import { getSurveyFlatFileKeyReader } from "@/modules/storage/lib/survey-response-files";
import {
  SURVEY_INVITE_DELETE_BATCH_SIZE,
  SURVEY_PURGE_MAX_ROW_BATCHES,
  SURVEY_PURGE_ROW_BATCH_SIZE,
} from "./constants";
import { getSurveyPurgeEligibleWhere } from "./purge-eligibility";

/**
 * Step 1 of the archive purge: mark the survey as being purged (`purgingAt`), from which point it can't be
 * restored and every later run finishes it. A survey already marked is left as it is, so an interrupted
 * purge resumes; one neither marked nor still eligible at `cutoff` is not found (`ResourceNotFoundError`).
 *
 * The mark reads no upload keys: every statement that deletes responses afterwards queues the flat keys
 * of the rows it deletes, in its own transaction (`deleteSurveyRowsInBatches`).
 */
export const markSurveyPurging = async (surveyId: string, cutoff: Date): Promise<void> => {
  await commitSurveyMark(surveyId, async (tx) => {
    const eligible = await tx.survey.findFirst({
      where: { id: surveyId, ...getSurveyPurgeEligibleWhere(cutoff) },
      select: { id: true },
    });
    if (!eligible) throw new ResourceNotFoundError("Survey", surveyId);
  });
};

/** A check that refuses a survey delete (by throwing) on the client it is given. */
export type TSurveyDeleteGuard = (
  client: Prisma.TransactionClient,
  survey: { surveyId: string; workspaceId: string }
) => Promise<void>;

/**
 * The app's delete counterpart of `markSurveyPurging` (ENG-7803): marks the survey (`purgingAt`), so its
 * rows can then go in batches that each commit on their own. `refuse` runs under the row lock, before
 * anything is written: a refused delete changes nothing. A creative write that links a survey takes the
 * same lock and treats a marked survey as gone (`lockDestinationSurvey`), so no linked creative can appear
 * once the mark commits. A survey already marked (an interrupted delete or purge) is left as it is, so the
 * caller finishes it.
 */
export const markSurveyDeleting = async (surveyId: string, refuse: TSurveyDeleteGuard): Promise<void> => {
  await commitSurveyMark(surveyId, (tx, locked) => refuse(tx, { surveyId, workspaceId: locked.workspaceId }));
};

/**
 * Under the survey's row lock: runs `check`, then sets `purgingAt`. A survey gone meanwhile is not found;
 * one already marked is left as it is, without `check`.
 */
const commitSurveyMark = async (
  surveyId: string,
  check: (tx: Prisma.TransactionClient, locked: { workspaceId: string }) => Promise<void>
): Promise<void> => {
  await prisma.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<{ workspaceId: string; purgingAt: Date | null }[]>`
      SELECT "workspaceId", "purgingAt" FROM "Survey" WHERE "id" = ${surveyId} FOR UPDATE
    `;
    if (!locked) throw new ResourceNotFoundError("Survey", surveyId);
    if (locked.purgingAt) return;
    await check(tx, locked);
    await tx.survey.update({ where: { id: surveyId }, data: { purgingAt: new Date() } });
  });
};

/** What a delete statement needs to queue the flat upload keys of the responses it deletes. */
type TFlatKeyCapture = {
  read: (responses: { data: unknown }[]) => string[];
  organizationId: string;
  workspaceId: string;
};

/**
 * `null` when the survey's responses can hold no flat key (no current File upload element) or the survey
 * is gone: then its responses are deleted without reading them.
 */
const getFlatKeyCapture = async (surveyId: string): Promise<TFlatKeyCapture | null> => {
  const read = await getSurveyFlatFileKeyReader(surveyId);
  if (!read) return null;
  const survey = await prisma.survey.findUnique({
    where: { id: surveyId },
    select: { workspaceId: true, workspace: { select: { organizationId: true } } },
  });
  if (!survey) return null;
  return { read, workspaceId: survey.workspaceId, organizationId: survey.workspace.organizationId };
};

/** Queues the flat upload keys of `responses`, which `tx` just deleted. */
const queueFlatKeys = async (
  tx: Prisma.TransactionClient,
  capture: TFlatKeyCapture,
  surveyId: string,
  responses: { data: unknown }[]
): Promise<void> => {
  await enqueueResponseFilesDeletionCleanup(tx, {
    organizationId: capture.organizationId,
    workspaceId: capture.workspaceId,
    surveyId,
    fileUrls: capture.read(responses),
  });
};

/**
 * Steps 2 and 3 of every survey delete: delete the survey's responses, then its displays, at most
 * `batchSize` rows per statement, each statement its own short transaction. A response's tag links, quota
 * links and workflow runs cascade with it, so they are bounded by the batch too. Responses go first: a
 * display deleted before its response would only rewrite that response's `displayId`.
 *
 * Each response batch returns the rows' `data` and queues their flat upload keys in its own transaction
 * (ENG-7803): a key added by an update that commits before the batch is in the returned row, and an update
 * that comes after finds the row gone, so no key is deleted without a cleanup record.
 *
 * Call it only once `markSurveyPurging` or `markSurveyDeleting` has committed: every batch that commits is
 * gone for good. If rows remain after `SURVEY_PURGE_MAX_ROW_BATCHES` batches, the survey stays marked
 * and the next run (a retried delete or the archive purge) carries on.
 */
export const deleteSurveyRowsInBatches = async (
  surveyId: string,
  batchSize: number = SURVEY_PURGE_ROW_BATCH_SIZE
): Promise<{ responses: number; displays: number }> => {
  const capture = await getFlatKeyCapture(surveyId);
  const responses = await deleteInBatches(
    surveyId,
    batchSize,
    () =>
      capture
        ? prisma.$transaction(async (tx) => {
            const deleted = await tx.$queryRaw<{ data: unknown }[]>`
            DELETE FROM "Response"
            WHERE "id" IN (SELECT "id" FROM "Response" WHERE "surveyId" = ${surveyId} LIMIT ${batchSize})
            RETURNING "data"
          `;
            await queueFlatKeys(tx, capture, surveyId, deleted);
            return deleted.length;
          })
        : prisma.$executeRaw`
          DELETE FROM "Response"
          WHERE "id" IN (SELECT "id" FROM "Response" WHERE "surveyId" = ${surveyId} LIMIT ${batchSize})
        `,
    () => prisma.response.findFirst({ where: { surveyId }, select: { id: true } })
  );
  const displays = await deleteInBatches(
    surveyId,
    batchSize,
    () => prisma.$executeRaw`
      DELETE FROM "Display"
      WHERE "id" IN (SELECT "id" FROM "Display" WHERE "surveyId" = ${surveyId} LIMIT ${batchSize})
    `,
    () => prisma.display.findFirst({ where: { surveyId }, select: { id: true } })
  );
  return { responses, displays };
};

/**
 * Deletes a survey's invites, at most `SURVEY_INVITE_DELETE_BATCH_SIZE` per statement, each statement its
 * own short transaction (ENG-7803). Every survey delete runs it before the transaction that deletes the
 * survey row: as a cascade inside that transaction, millions of invites ran it past its timeout, so the
 * survey could never be deleted. An answered invite takes its response with it (`Response.inviteId` is
 * ON DELETE CASCADE), so only answered invites cost more than their own row. When the survey's responses
 * can hold flat upload keys, a batch locks its invites, deletes their answers itself and queues those keys
 * in the same transaction, as `deleteSurveyRowsInBatches` does: the cascade would take them unread.
 *
 * Call it only once the survey is marked (`markSurveyPurging` or `markSurveyDeleting`): every batch that
 * commits is gone for good. An invite created meanwhile goes with the survey row.
 */
export const deleteSurveyInvitesInBatches = async (surveyId: string): Promise<number> => {
  const batchSize = SURVEY_INVITE_DELETE_BATCH_SIZE;
  const capture = await getFlatKeyCapture(surveyId);
  return deleteInBatches(
    surveyId,
    batchSize,
    () =>
      capture
        ? prisma.$transaction(async (tx) => {
            // Locked first, so no response can be created for them before they go.
            const invites = await tx.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM "SurveyInvite" WHERE "surveyId" = ${surveyId} LIMIT ${batchSize} FOR UPDATE
          `;
            if (invites.length === 0) return 0;
            const inviteIds = invites.map((invite) => invite.id);
            const answers = await tx.$queryRaw<{ data: unknown }[]>`
            DELETE FROM "Response" WHERE "inviteId" = ANY(${inviteIds}) RETURNING "data"
          `;
            await queueFlatKeys(tx, capture, surveyId, answers);
            // An answered invite already went with its answer (a trigger), so count the ones locked.
            await tx.$executeRaw`DELETE FROM "SurveyInvite" WHERE "id" = ANY(${inviteIds})`;
            return inviteIds.length;
          })
        : prisma.$executeRaw`
          DELETE FROM "SurveyInvite"
          WHERE "id" IN (SELECT "id" FROM "SurveyInvite" WHERE "surveyId" = ${surveyId} LIMIT ${batchSize})
        `,
    () => prisma.surveyInvite.findFirst({ where: { surveyId }, select: { id: true } })
  );
};

/**
 * Runs `deleteBatch` until a batch deletes fewer than `batchSize` rows: none were left, and one that lands
 * afterwards goes with the survey row. The cap keeps new arrivals from holding the delete forever.
 */
const deleteInBatches = async (
  surveyId: string,
  batchSize: number,
  deleteBatch: () => Promise<number>,
  findRemaining: () => Promise<{ id: string } | null>
): Promise<number> => {
  let total = 0;
  for (let batch = 0; batch < SURVEY_PURGE_MAX_ROW_BATCHES; batch += 1) {
    // A response trigger locks its invite, while an overlapping invite delete locks the invite first.
    // Retry only the aborted batch, including any cleanup writes. Count it once, after commit.
    const deleted = await retryOnTransactionConflict(deleteBatch);
    total += deleted;
    if (deleted < batchSize) return total;
  }
  // Exactly 10M responses fill the last allowed batch. Check for a leftover row without deleting more.
  if ((await findRemaining()) === null) return total;
  throw new Error(`Survey ${surveyId} still had rows after ${SURVEY_PURGE_MAX_ROW_BATCHES} delete batches`);
};
