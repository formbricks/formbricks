import { logger } from "@formbricks/logger";
import { Prisma, type PrismaClient } from "../../src/prisma";
import type { AutocommitDataMigrationScript } from "../../src/scripts/migration-runner";

const BATCH_SIZE = 5_000;
const SURVEYS_PER_PAGE = 500;
const PROGRESS_EVERY_BATCHES = 50;

type TBackfilledTable = "Response" | "Display" | "SurveyInvite";

/**
 * The next page of link surveys, by survey ID, that still have rows of the table without a distribution,
 * with their Survey link. Surveys already done are skipped inside this one statement, through the
 * table's `surveyId` index, so a rerun goes straight to what is left. App surveys are never read.
 */
const nextSurveysWithEmptyRows = (
  prisma: PrismaClient,
  tableSql: Prisma.Sql,
  afterSurveyId: string
): Promise<{ surveyId: string; distributionId: string }[]> =>
  prisma.$queryRaw`
    SELECT d."surveyId", d."id" AS "distributionId"
    FROM "Distribution" d
    JOIN "Survey" s ON s."id" = d."surveyId" AND s."type" = 'link'
    WHERE d."isSurveyLink" AND d."surveyId" > ${afterSurveyId}
      AND EXISTS (SELECT 1 FROM ${tableSql} t WHERE t."surveyId" = d."surveyId" AND t."distributionId" IS NULL)
    ORDER BY d."surveyId"
    LIMIT ${SURVEYS_PER_PAGE}
  `;

/**
 * One survey's rows without a distribution, in batches of 5,000 by `(created_at, id)` that commit on
 * their own, pointed at its Survey link. Returns how many rows it wrote and how many batches it took.
 */
const fillSurvey = async (
  prisma: PrismaClient,
  signal: AbortSignal,
  tableSql: Prisma.Sql,
  { surveyId, distributionId }: { surveyId: string; distributionId: string }
): Promise<{ written: number; batches: number }> => {
  let afterCreatedAt = "-infinity";
  let afterId = "";
  let written = 0;
  for (let batches = 1; ; batches++) {
    signal.throwIfAborted();
    const [batch] = await prisma.$queryRaw<
      { lastCreatedAt: string | null; lastId: string | null; scanned: number; written: number }[]
    >`
      WITH page AS (
        SELECT t."id", t."created_at" FROM ${tableSql} t
        WHERE t."surveyId" = ${surveyId} AND t."distributionId" IS NULL
          AND (t."created_at", t."id") > (${afterCreatedAt}::timestamp(3), ${afterId})
        ORDER BY t."created_at", t."id"
        LIMIT ${BATCH_SIZE}
      ),
      last AS (SELECT "created_at", "id" FROM page ORDER BY "created_at" DESC, "id" DESC LIMIT 1),
      written AS (
        UPDATE ${tableSql} t SET "distributionId" = ${distributionId}
        FROM page WHERE t."id" = page."id" AND t."distributionId" IS NULL
        RETURNING t."id"
      )
      SELECT (SELECT "created_at"::TEXT FROM last) AS "lastCreatedAt",
             (SELECT "id" FROM last) AS "lastId",
             (SELECT count(*)::INT FROM page) AS "scanned",
             (SELECT count(*)::INT FROM written) AS "written"
    `;
    written += batch.written;
    if (batch.lastId === null || batch.lastCreatedAt === null || batch.scanned < BATCH_SIZE) {
      return { written, batches };
    }
    afterCreatedAt = batch.lastCreatedAt;
    afterId = batch.lastId;
  }
};

/**
 * One table: survey by survey, the rows of each link survey without a distribution get its Survey link;
 * every other row is left as it is. The table name is one of three constants, never input.
 */
const backfillTable = async (
  prisma: PrismaClient,
  signal: AbortSignal,
  table: TBackfilledTable
): Promise<number> => {
  const tableSql = Prisma.raw(`"${table}"`);
  let afterSurveyId = "";
  let written = 0;
  let batches = 0;
  for (;;) {
    signal.throwIfAborted();
    const surveys = await nextSurveysWithEmptyRows(prisma, tableSql, afterSurveyId);
    for (const survey of surveys) {
      const filled = await fillSurvey(prisma, signal, tableSql, survey);
      written += filled.written;
      const before = batches;
      batches += filled.batches;
      if (Math.floor(batches / PROGRESS_EVERY_BATCHES) > Math.floor(before / PROGRESS_EVERY_BATCHES)) {
        logger.info({ table, batches, written, surveyId: survey.surveyId }, "Distribution IDs: progress");
      }
    }
    const lastSurvey = surveys.at(-1);
    if (!lastSurvey || surveys.length < SURVEYS_PER_PAGE) return written;
    afterSurveyId = lastSurvey.surveyId;
  }
};

/**
 * ENG-8344 (ADR 0113): every response, display and survey invite of a link survey made before
 * distributions points at the survey's Survey link, so the Survey link's opens, responses and completion
 * rate include them. App survey rows stay empty. Reads already count an empty `distributionId` on a link
 * survey under its Survey link, so a run that hasn't finished is never wrong, only incomplete.
 *
 * Outside the runner's transaction, in batches that commit on their own, because `Response` and `Display`
 * are the largest tables. Only rows still empty are read and written, through each table's `surveyId`
 * index, so a run that Docker's 300 s start-up limit cut off takes up what is left on the next deploy
 * instead of starting over. Rows the previous release's pods write meanwhile stay empty and still count
 * under the Survey link.
 */
export const backfillDistributionIds: AutocommitDataMigrationScript = {
  type: "data",
  id: "ge6nkm7fmh5ls10h2s5fgj45",
  name: "20261222120003_backfill_distribution_ids",
  transactional: false,
  run: async ({ prisma, signal }) => {
    const written: Record<TBackfilledTable, number> = { Response: 0, Display: 0, SurveyInvite: 0 };
    for (const table of ["SurveyInvite", "Response", "Display"] as const) {
      written[table] = await backfillTable(prisma, signal, table);
    }
    logger.info({ written }, "Distribution IDs: link survey rows point at their Survey link");
  },
};
