import "server-only";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { enqueueResponseFilesDeletionCleanup } from "@/modules/deletion-cleanup/lib/enqueue";
import { collectSurveyResponseFileUrls } from "@/modules/storage/lib/survey-response-files";
import {
  SURVEY_INVITE_DELETE_BATCH_SIZE,
  SURVEY_PURGE_MAX_ROW_BATCHES,
  SURVEY_PURGE_ROW_BATCH_SIZE,
} from "./constants";
import { getSurveyPurgeCandidateWhere, getSurveyPurgeEligibleWhere } from "./purge-eligibility";

/**
 * Step 1 of the archive purge: mark the survey as being purged (`purgingAt`), from which point it can't be
 * restored and every later run finishes it. A survey already marked is left as it is, so an interrupted
 * purge resumes; one neither marked nor still eligible at `cutoff` is not found (`ResourceNotFoundError`).
 *
 * The flat upload keys (pre-#8044, outside the survey's upload folder) exist only in `response.data`, and
 * the next steps delete responses in batches that each commit on their own. So they are read here, before
 * any response goes, and their deletion is queued in the transaction that sets `purgingAt`: a mark that
 * commits always has its files queued, and a resume never has to find them again. The scan runs outside the
 * transaction, so it holds no lock; the survey is re-checked under the lock, as the delete does.
 */
export const markSurveyPurging = async (surveyId: string, cutoff: Date): Promise<void> => {
  const candidate = await prisma.survey.findFirst({
    where: { id: surveyId, ...getSurveyPurgeCandidateWhere(cutoff) },
    select: { purgingAt: true },
  });
  if (!candidate) throw new ResourceNotFoundError("Survey", surveyId);
  if (candidate.purgingAt) return;

  const { fileUrls } = await collectSurveyResponseFileUrls(surveyId, { flatKeysOnly: true });

  await prisma.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<
      { workspaceId: string; organizationId: string; purgingAt: Date | null }[]
    >`
      SELECT s."workspaceId", w."organizationId", s."purgingAt"
      FROM "Survey" s
      JOIN "Workspace" w ON w."id" = s."workspaceId"
      WHERE s."id" = ${surveyId}
      FOR UPDATE OF s
    `;
    if (!locked) throw new ResourceNotFoundError("Survey", surveyId);
    // Another run marked it in between, and queued its files.
    if (locked.purgingAt) return;
    const eligible = await tx.survey.findFirst({
      where: { id: surveyId, ...getSurveyPurgeEligibleWhere(cutoff) },
      select: { id: true },
    });
    if (!eligible) throw new ResourceNotFoundError("Survey", surveyId);

    await enqueueResponseFilesDeletionCleanup(tx, {
      organizationId: locked.organizationId,
      workspaceId: locked.workspaceId,
      surveyId,
      fileUrls,
    });
    await tx.survey.update({ where: { id: surveyId }, data: { purgingAt: new Date() } });
  });
};

/**
 * Steps 2 and 3 of the archive purge: delete the survey's responses, then its displays, at most
 * `batchSize` rows per statement, each statement its own short transaction. A response's tag links, quota
 * links and workflow runs cascade with it, so they are bounded by the batch too. Responses go first: a
 * display deleted before its response would only rewrite that response's `displayId`.
 *
 * Call it only once `markSurveyPurging` has committed: every batch that commits is gone for good. Each
 * table stops after `SURVEY_PURGE_MAX_ROW_BATCHES` full batches with an error, so rows that keep arriving
 * can't hold the run forever; the survey stays marked and the next run carries on.
 */
export const deleteSurveyRowsInBatches = async (
  surveyId: string,
  batchSize: number = SURVEY_PURGE_ROW_BATCH_SIZE
): Promise<{ responses: number; displays: number }> => {
  const responses = await deleteInBatches(
    surveyId,
    batchSize,
    () => prisma.$executeRaw`
      DELETE FROM "Response"
      WHERE "id" IN (SELECT "id" FROM "Response" WHERE "surveyId" = ${surveyId} LIMIT ${batchSize})
    `
  );
  const displays = await deleteInBatches(
    surveyId,
    batchSize,
    () => prisma.$executeRaw`
      DELETE FROM "Display"
      WHERE "id" IN (SELECT "id" FROM "Display" WHERE "surveyId" = ${surveyId} LIMIT ${batchSize})
    `
  );
  return { responses, displays };
};

/**
 * Deletes a survey's invites, at most `SURVEY_INVITE_DELETE_BATCH_SIZE` per statement, each statement its
 * own short transaction (ENG-7803). Every survey delete runs it before the transaction that deletes the
 * survey row: as a cascade inside that transaction, millions of invites ran it past its timeout, so the
 * survey could never be deleted. An answered invite takes its response with it (`Response.inviteId` is
 * ON DELETE CASCADE), so only answered invites cost more than their own row.
 *
 * Every batch that commits is gone for good, also when the survey delete fails afterwards: the caller runs
 * its refusal checks first. An invite created meanwhile goes with the survey row.
 */
export const deleteSurveyInvitesInBatches = async (surveyId: string): Promise<number> => {
  const batchSize = SURVEY_INVITE_DELETE_BATCH_SIZE;
  return deleteInBatches(
    surveyId,
    batchSize,
    () => prisma.$executeRaw`
      DELETE FROM "SurveyInvite"
      WHERE "id" IN (SELECT "id" FROM "SurveyInvite" WHERE "surveyId" = ${surveyId} LIMIT ${batchSize})
    `
  );
};

/**
 * Runs `deleteBatch` until a batch deletes fewer than `batchSize` rows: none were left, and one that lands
 * afterwards goes with the survey row. Stops after `SURVEY_PURGE_MAX_ROW_BATCHES` full batches with an
 * error, so rows that keep arriving can't hold the delete forever.
 */
const deleteInBatches = async (
  surveyId: string,
  batchSize: number,
  deleteBatch: () => Promise<number>
): Promise<number> => {
  let total = 0;
  for (let batch = 0; batch < SURVEY_PURGE_MAX_ROW_BATCHES; batch += 1) {
    const deleted = await deleteBatch();
    total += deleted;
    if (deleted < batchSize) return total;
  }
  throw new Error(`Survey ${surveyId} still had rows after ${SURVEY_PURGE_MAX_ROW_BATCHES} delete batches`);
};
