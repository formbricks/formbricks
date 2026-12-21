import { logger } from "@formbricks/logger";
import { Prisma, type PrismaClient } from "../../src/prisma";
import type { AutocommitDataMigrationScript } from "../../src/scripts/migration-runner";

const BATCH_SIZE = 5_000;
const PROGRESS_EVERY_BATCHES = 50;

type TBackfilledTable = "Response" | "Display" | "SurveyInvite";

/**
 * One table, in batches of 5,000 rows by id that commit on their own. A row of a link survey without a
 * distribution gets its survey's Survey link; every other row is left as it is. The table name is one of
 * three constants, never input.
 */
const backfillTable = async (
  prisma: PrismaClient,
  signal: AbortSignal,
  table: TBackfilledTable
): Promise<number> => {
  const tableSql = Prisma.raw(`"${table}"`);
  let afterId = "";
  let written = 0;
  for (let batches = 1; ; batches++) {
    signal.throwIfAborted();
    const [batch] = await prisma.$queryRaw<{ lastId: string | null; scanned: number; written: number }[]>`
      WITH page AS (
        SELECT t."id" FROM ${tableSql} t WHERE t."id" > ${afterId} ORDER BY t."id" LIMIT ${BATCH_SIZE}
      ),
      written AS (
        UPDATE ${tableSql} t SET "distributionId" = d."id"
        FROM page, "Survey" s, "Distribution" d
        WHERE t."id" = page."id" AND t."distributionId" IS NULL
          AND s."id" = t."surveyId" AND s."type" = 'link'
          AND d."surveyId" = t."surveyId" AND d."isSurveyLink"
        RETURNING t."id"
      )
      SELECT (SELECT max("id") FROM page) AS "lastId",
             (SELECT count(*)::INT FROM page) AS "scanned",
             (SELECT count(*)::INT FROM written) AS "written"
    `;
    written += batch.written;
    if (batches % PROGRESS_EVERY_BATCHES === 0) {
      logger.info({ table, batches, written, lastId: batch.lastId }, "Distribution IDs: progress");
    }
    if (batch.lastId === null || batch.scanned < BATCH_SIZE) break;
    afterId = batch.lastId;
  }
  return written;
};

/**
 * ENG-8344 (ADR 0109): every response, display and survey invite of a link survey made before
 * distributions points at the survey's Survey link, so the Survey link's opens, responses and completion
 * rate include them. App survey rows stay empty. Reads already count an empty `distributionId` on a link
 * survey under its Survey link, so a run that hasn't finished is never wrong, only incomplete.
 *
 * Outside the runner's transaction, in batches that commit on their own, because `Response` and `Display`
 * are the largest tables. A row only changes from empty to its Survey link, so a rerun, or a run resumed
 * after Docker's 300 s start-up limit cut it off, carries on with what is left. Rows the previous
 * release's pods write meanwhile stay empty and still count under the Survey link.
 */
export const backfillDistributionIds: AutocommitDataMigrationScript = {
  type: "data",
  id: "ge6nkm7fmh5ls10h2s5fgj45",
  name: "20261221100003_backfill_distribution_ids",
  transactional: false,
  run: async ({ prisma, signal }) => {
    const written: Record<TBackfilledTable, number> = { Response: 0, Display: 0, SurveyInvite: 0 };
    for (const table of ["SurveyInvite", "Response", "Display"] as const) {
      written[table] = await backfillTable(prisma, signal, table);
    }
    logger.info({ written }, "Distribution IDs: link survey rows point at their Survey link");
  },
};
