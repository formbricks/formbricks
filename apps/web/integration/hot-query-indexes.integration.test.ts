import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";

/**
 * ENG-3786: the indexes behind two hot query shapes, checked against the planner of the real schema.
 *
 * - Every survey load selects the survey's follow-ups (`selectSurvey` in `lib/survey/service.ts`). Without
 *   an index on "SurveyFollowUp"("surveyId") that read scans every tenant's follow-ups.
 * - The summary's date-filtered display count (`getDisplayCountBySurveyId` in `lib/display/service.ts`) and
 *   the impressions list need "Display"("surveyId", "created_at"), so the date range is read from the index
 *   instead of filtering every display of the survey.
 *
 * The test tables are empty, so sequential scans are switched off for the transaction: the planner then
 * reports the index it would use on a large table, and a missing index shows as a plan without it. The
 * statements mirror the SQL Prisma generates for these reads.
 */

type PlanNode = {
  "Index Name"?: string;
  "Index Cond"?: string;
  Plans?: PlanNode[];
};

type IndexScan = { index: string; cond: string };

const indexScans = (node: PlanNode): IndexScan[] => [
  ...(node["Index Name"] ? [{ index: node["Index Name"], cond: node["Index Cond"] ?? "" }] : []),
  ...(node.Plans ?? []).flatMap(indexScans),
];

const planOf = async (query: Prisma.Sql): Promise<IndexScan[]> =>
  prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
    const [row] = await tx.$queryRaw<[{ "QUERY PLAN": [{ Plan: PlanNode }] }]>(
      Prisma.sql`EXPLAIN (FORMAT JSON) ${query}`
    );
    return indexScans(row["QUERY PLAN"][0].Plan);
  });

describe("hot query indexes", () => {
  test("a survey load reads its follow-ups through the SurveyFollowUp surveyId index", async () => {
    const scans = await planOf(
      Prisma.sql`SELECT "id", "name", "trigger", "action" FROM "SurveyFollowUp" WHERE "surveyId" IN ('survey_eng3786')`
    );

    expect(scans.map(({ index }) => index)).toContain("SurveyFollowUp_surveyId_idx");
  });

  test("the date-filtered display count reads the date range from the Display index", async () => {
    const scans = await planOf(
      Prisma.sql`SELECT COUNT(*) FROM (SELECT "id" FROM "Display" WHERE "surveyId" = 'survey_eng3786'
        AND "created_at" >= '2026-01-01' AND "created_at" <= '2026-02-01') AS "sub"`
    );

    expect(scans).toContainEqual({
      index: "Display_surveyId_created_at_idx",
      cond: expect.stringContaining("created_at"),
    });
  });

  test("the impressions list reads a survey's displays newest first from the Display index", async () => {
    const scans = await planOf(
      Prisma.sql`SELECT "id", "created_at" FROM "Display" WHERE "surveyId" = 'survey_eng3786'
        AND "contactId" IS NOT NULL ORDER BY "created_at" DESC LIMIT 25 OFFSET 0`
    );

    expect(scans.map(({ index }) => index)).toContain("Display_surveyId_created_at_idx");
  });

  test("a lookup by survey alone, as previous-release pods run it, uses the composite's leading column", async () => {
    const scans = await planOf(
      Prisma.sql`SELECT COUNT(*) FROM (SELECT "id" FROM "Display" WHERE "surveyId" = 'survey_eng3786') AS "sub"`
    );

    expect(scans.map(({ index }) => index)).toContain("Display_surveyId_created_at_idx");
  });

  test("the old single-column Display surveyId index is gone", async () => {
    const indexes = await prisma.$queryRaw<{ indexname: string }[]>`
      SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'Display'
    `;

    expect(indexes.map(({ indexname }) => indexname)).not.toContain("Display_surveyId_idx");
  });
});
