import { logger } from "@formbricks/logger";
import type { AutocommitDataMigrationScript } from "../../src/scripts/migration-runner";

const BATCH_SIZE = 5_000;
const PROGRESS_EVERY_BATCHES = 50;

/**
 * ENG-8346 (ADR 0115, 0116): every invite made before the status column gets the status its timestamps
 * say, and an invite still without a distribution gets its survey's Survey link (the previous release's
 * pods made some after `20261222120003_backfill_distribution_ids` ran). The `survey_invite_status` trigger
 * keeps both right from here on, for every writer.
 *
 * Outside the runner's transaction, in batches of 5,000 invites by id that commit on their own. Each batch
 * takes only invites still wrong, so a run cut off by Docker's 300 s start-up limit takes up what is left
 * on the next deploy instead of redoing the batches before it, and a rerun writes nothing. `updated_at` is
 * left as it is.
 */
export const backfillSurveyInvites: AutocommitDataMigrationScript = {
  type: "data",
  id: "e288tnro23pxgdsje8gxixum",
  name: "20261222120005_backfill_survey_invites",
  transactional: false,
  run: async ({ prisma, signal }) => {
    let afterId = "";
    let written = 0;
    for (let batches = 1; ; batches++) {
      signal.throwIfAborted();
      const [batch] = await prisma.$queryRaw<{ lastId: string | null; scanned: number; written: number }[]>`
        WITH page AS (
          SELECT i."id", d."id" AS "surveyLinkId"
          FROM "SurveyInvite" i
          LEFT JOIN "Distribution" d ON d."surveyId" = i."surveyId" AND d."isSurveyLink"
          WHERE i."id" > ${afterId}
            AND (
              (i."status" = 'created'
                AND COALESCE(i."openedAt", i."startedAt", i."completedAt", i."revokedAt") IS NOT NULL)
              OR (i."distributionId" IS NULL AND d."id" IS NOT NULL)
            )
          ORDER BY i."id"
          LIMIT ${BATCH_SIZE}
        ),
        written AS (
          UPDATE "SurveyInvite" i
          SET "status" = CASE
                WHEN i."completedAt" IS NOT NULL THEN 'completed'
                WHEN i."revokedAt" IS NOT NULL THEN 'revoked'
                WHEN i."startedAt" IS NOT NULL THEN 'started'
                WHEN i."openedAt" IS NOT NULL THEN 'opened'
                ELSE 'created'
              END::"SurveyInviteStatus",
              "distributionId" = COALESCE(i."distributionId", page."surveyLinkId")
          FROM page
          WHERE i."id" = page."id"
          RETURNING i."id"
        )
        SELECT (SELECT max("id") FROM page) AS "lastId",
               (SELECT count(*)::INT FROM page) AS "scanned",
               (SELECT count(*)::INT FROM written) AS "written"
      `;
      written += batch.written;
      if (batches % PROGRESS_EVERY_BATCHES === 0) {
        logger.info({ batches, written, lastId: batch.lastId }, "Survey invites: progress");
      }
      if (batch.lastId === null || batch.scanned < BATCH_SIZE) break;
      afterId = batch.lastId;
    }
    logger.info({ written }, "Survey invites: status written and Survey link set");
  },
};
