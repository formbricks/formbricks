import { beforeAll, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";

/**
 * "Which responses carry tag X" against real Postgres (ENG-2897).
 *
 * `TagsOnResponses` is keyed `(responseId, tagId)`, so without an index leading with `tagId` the lookup
 * reads the whole junction table. The planner's choice only shows on real statistics: on an empty or
 * unanalyzed table it prefers a sequential scan whatever indexes exist, so the table is seeded and
 * analyzed first.
 */

const TAG_COUNT = 50;
const RESPONSE_COUNT = 10_000;

let tagId: string;

beforeAll(async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Tag Index Org" } });
  const workspace = await prisma.workspace.create({
    data: { name: "Tag Index Workspace", organizationId: organization.id },
  });
  const survey = await prisma.survey.create({
    data: { name: "Tag Index Survey", type: "link", status: "inProgress", workspaceId: workspace.id },
    select: { id: true },
  });

  await prisma.$executeRaw`
    INSERT INTO "Tag" ("id", "name", "workspaceId", "updated_at")
    SELECT 'tag-' || generated::text, 'Tag ' || generated::text, ${workspace.id}, NOW()
    FROM generate_series(1, ${TAG_COUNT}::int) AS generated
  `;
  await prisma.$executeRaw`
    INSERT INTO "Response" ("id", "surveyId", "finished", "data", "updated_at")
    SELECT 'resp-' || generated::text, ${survey.id}, true, '{}'::jsonb, NOW()
    FROM generate_series(1, ${RESPONSE_COUNT}::int) AS generated
  `;
  // Every response carries one tag, spread evenly, so one tag matches 2% of the junction rows.
  await prisma.$executeRaw`
    INSERT INTO "TagsOnResponses" ("responseId", "tagId")
    SELECT 'resp-' || generated::text, 'tag-' || (generated % ${TAG_COUNT}::int + 1)::text
    FROM generate_series(1, ${RESPONSE_COUNT}::int) AS generated
  `;
  await prisma.$executeRawUnsafe('ANALYZE "TagsOnResponses";');
  tagId = "tag-7";
});

describe("TagsOnResponses tag lookup", () => {
  test("seeks the responses carrying a tag through the (tagId, responseId) index", async () => {
    const plan = await prisma.$queryRaw<ReadonlyArray<{ "QUERY PLAN": string }>>`
      EXPLAIN SELECT "responseId" FROM "TagsOnResponses" WHERE "tagId" = ${tagId}
    `;
    const rendered = plan.map((line) => line["QUERY PLAN"]).join("\n");

    expect(rendered).toContain("TagsOnResponses_tagId_responseId_idx");
    expect(rendered).not.toMatch(/Seq Scan/);
  });

  test("returns exactly the responses carrying the tag", async () => {
    const rows = await prisma.tagsOnResponses.findMany({ where: { tagId }, select: { responseId: true } });

    expect(rows).toHaveLength(RESPONSE_COUNT / TAG_COUNT);
  });
});
