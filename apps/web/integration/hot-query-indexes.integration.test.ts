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
  "Node Type"?: string;
  "Index Name"?: string;
  "Index Cond"?: string;
  Plans?: PlanNode[];
};

type IndexScan = { index: string; cond: string };

const indexScans = (node: PlanNode): IndexScan[] => [
  ...(node["Index Name"] ? [{ index: node["Index Name"], cond: node["Index Cond"] ?? "" }] : []),
  ...(node.Plans ?? []).flatMap(indexScans),
];

const nodeTypes = (node: PlanNode): string[] => [
  ...(node["Node Type"] ? [node["Node Type"]] : []),
  ...(node.Plans ?? []).flatMap(nodeTypes),
];

const rootPlanOf = async (
  query: Prisma.Sql,
  { sortOff = false }: { sortOff?: boolean } = {}
): Promise<PlanNode> =>
  prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
    if (sortOff) await tx.$executeRaw`SET LOCAL enable_sort = off`;
    const [row] = await tx.$queryRaw<[{ "QUERY PLAN": [{ Plan: PlanNode }] }]>(
      Prisma.sql`EXPLAIN (FORMAT JSON) ${query}`
    );
    return row["QUERY PLAN"][0].Plan;
  });

const planOf = async (query: Prisma.Sql): Promise<IndexScan[]> => indexScans(await rootPlanOf(query));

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

/**
 * ENG-7952: the contacts list (`listV3Contacts` in `app/api/v3/contacts/lib/operations.ts`, which the
 * contacts page pages through) reads one directory's contacts ordered by ("created_at", "id"), a page at a
 * time from a keyset cursor. With only "Contact"("directoryId") the planner reads every contact of the
 * directory and sorts them for each page; "Contact"("directoryId", "created_at", "id") hands the page over
 * in order and starts a later page at the cursor. The statements mirror Prisma's SQL for both sort orders.
 *
 * On the empty test table a sort of the estimated few rows costs nothing, so sorts are switched off too: the
 * planner then keeps a Sort node only when no index gives the order, which is the regression to catch.
 */
describe("contacts list index", () => {
  const CONTACT_LIST_INDEX = "Contact_directoryId_created_at_id_idx";

  test("the first page, newest first, reads in index order without sorting the directory", async () => {
    const plan = await rootPlanOf(
      Prisma.sql`SELECT "id", "created_at" FROM "Contact" WHERE "directoryId" = 'directory_eng7952'
        ORDER BY "created_at" DESC, "id" DESC LIMIT 51`,
      { sortOff: true }
    );

    expect(indexScans(plan).map(({ index }) => index)).toContain(CONTACT_LIST_INDEX);
    expect(nodeTypes(plan)).not.toContain("Sort");
  });

  test("a later page, oldest first, starts at the cursor in the index", async () => {
    const plan = await rootPlanOf(
      Prisma.sql`SELECT "id", "created_at" FROM "Contact" WHERE "directoryId" = 'directory_eng7952'
        AND "created_at" >= '2026-06-01'
        AND ("created_at" > '2026-06-01' OR ("created_at" = '2026-06-01' AND "id" > 'contact_eng7952'))
        ORDER BY "created_at" ASC, "id" ASC LIMIT 51`,
      { sortOff: true }
    );

    expect(indexScans(plan)).toContainEqual({
      index: CONTACT_LIST_INDEX,
      cond: expect.stringContaining("created_at"),
    });
    expect(nodeTypes(plan)).not.toContain("Sort");
  });
});
