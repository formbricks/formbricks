import { logger } from "@formbricks/logger";
import type { AutocommitDataMigrationScript } from "../../src/scripts/migration-runner";

const BATCH_SIZE = 5_000;
const PROGRESS_EVERY_BATCHES = 50;

/**
 * ENG-7660 (ADR-0067): every survey gets its workspace's kit, the Workspace default kit the previous
 * migration made from the workspace's theme. Outside the runner's transaction, in batches of 5,000 surveys
 * by id that commit on their own, so no batch holds its row locks long and the run stays far inside the
 * timeout on large instances.
 *
 * A survey only changes from no kit to its workspace's kit, so a rerun, or a run resumed after a crash,
 * carries on with what is left. A survey inserted meanwhile already has a kit from the
 * `brand_kit_survey_default` trigger.
 */
export const backfillSurveyBrandKits: AutocommitDataMigrationScript = {
  type: "data",
  id: "k2r7w9p4n6x1c3v8b5m0z7qd",
  name: "20261201130002_backfill_survey_brand_kits",
  transactional: false,
  run: async ({ prisma, signal }) => {
    let afterId = "";
    let written = 0;
    for (let batches = 1; ; batches++) {
      signal.throwIfAborted();
      const [batch] = await prisma.$queryRaw<{ lastId: string | null; scanned: number; written: number }[]>`
        WITH page AS (
          SELECT s."id" FROM "Survey" s WHERE s."id" > ${afterId} ORDER BY s."id" LIMIT ${BATCH_SIZE}
        ),
        written AS (
          UPDATE "Survey" s SET "brandKitId" = w."defaultBrandKitId"
          FROM page, "Workspace" w
          WHERE s."id" = page."id" AND w."id" = s."workspaceId"
            AND s."brandKitId" IS NULL AND w."defaultBrandKitId" IS NOT NULL
          RETURNING s."id"
        )
        SELECT (SELECT max("id") FROM page) AS "lastId",
               (SELECT count(*)::INT FROM page) AS "scanned",
               (SELECT count(*)::INT FROM written) AS "written"
      `;
      written += batch.written;
      if (batches % PROGRESS_EVERY_BATCHES === 0) {
        logger.info({ batches, written, lastId: batch.lastId }, "Survey brand kits: progress");
      }
      if (batch.lastId === null || batch.scanned < BATCH_SIZE) break;
      afterId = batch.lastId;
    }

    const [{ surveysWithoutKit }] = await prisma.$queryRaw<{ surveysWithoutKit: number }[]>`
      SELECT count(*)::INT AS "surveysWithoutKit" FROM "Survey" WHERE "brandKitId" IS NULL
    `;
    logger.info({ written, surveysWithoutKit }, "Survey brand kits: every survey has its workspace's kit");
  },
};
