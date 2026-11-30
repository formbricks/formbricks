import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { TApiOwner, callRoute, createOwnerApiKey, seedOwner } from "@/integration/api-routes";
import { resetDb } from "@/integration/reset-db";
import { RESPONSE_COUNT_CAP } from "@/lib/response/count-cap";
import { getResponses } from "@/modules/api/v2/management/responses/lib/response";
import { GET as listResponses } from "@/modules/api/v2/management/responses/route";
import { ZGetResponsesFilter } from "@/modules/api/v2/management/responses/types/responses";

/**
 * `GET /api/v2/management/responses` against real Postgres (ENG-3799). The unit tests pin the arguments
 * handed to Prisma; only a real database shows that `count({ take })` stops at the cap, and that offset
 * pages over tied timestamps neither repeat nor drop a response.
 */

let owner: TApiOwner;
let surveyId: string;

beforeEach(async () => {
  await resetDb();
  owner = await seedOwner();
  ({ id: surveyId } = await prisma.survey.create({
    data: { name: "List Survey", type: "link", status: "inProgress", workspaceId: owner.workspaceId },
    select: { id: true },
  }));
});

const seedResponses = (count: number, createdAt?: Date) =>
  prisma.response.createMany({
    data: Array.from({ length: count }, () => ({
      surveyId,
      finished: true,
      ...(createdAt && { createdAt }),
    })),
  });

const list = (query: Record<string, unknown>) =>
  getResponses([owner.workspaceId], ZGetResponsesFilter.parse(query));

describe("meta.total", () => {
  test("is exact below the cap", async () => {
    await seedResponses(3);

    const result = await list({ limit: 2 });

    expect(result.ok && result.data.meta).toEqual({ total: 3, totalRelation: "eq", limit: 2, offset: 0 });
  });

  test("stops at the cap and says it is a lower bound, unless an exact count is asked for", async () => {
    await seedResponses(RESPONSE_COUNT_CAP + 1);

    const capped = await list({ limit: 1 });
    expect(capped.ok && capped.data.meta).toMatchObject({ total: RESPONSE_COUNT_CAP, totalRelation: "gte" });

    const exact = await list({ limit: 1, surveyId, precision: "exact" });
    expect(exact.ok && exact.data.meta).toMatchObject({ total: RESPONSE_COUNT_CAP + 1, totalRelation: "eq" });
  });
});

// A behaviour check, not the regression guard: the planner may walk the (created_at, id) index, which
// already breaks ties by id, so this can pass without the explicit tie-break. `getResponsesQuery`'s unit
// test pins the `orderBy` itself.
test("offset pages over one shared createdAt return every response exactly once", async () => {
  await seedResponses(23, new Date("2026-01-01T00:00:00.000Z"));
  const all = await prisma.response.findMany({ where: { surveyId }, select: { id: true } });
  const expected = all.map(({ id }) => id).sort((a, b) => b.localeCompare(a));

  const seen: string[] = [];
  for (let skip = 0; skip < expected.length; skip += 5) {
    const page = await list({ limit: 5, skip, sortBy: "createdAt", order: "desc" });
    if (!page.ok) throw new Error(JSON.stringify(page.error));
    seen.push(...page.data.data.map(({ id }) => id));
  }

  expect(seen).toEqual(expected);
});

test("the route refuses an exact count that is not anchored to a survey or a contact", async () => {
  const apiKey = await createOwnerApiKey(owner);

  const refused = await callRoute(listResponses, {
    path: "/api/v2/management/responses",
    apiKey,
    query: { precision: "exact" },
  });
  expect(refused.status, JSON.stringify(refused.body)).toBe(422);
  expect(refused.body.error.details).toEqual([
    { field: "precision", issue: "precision=exact requires surveyId or contactId" },
  ]);

  await seedResponses(2);
  const anchored = await callRoute(listResponses, {
    path: "/api/v2/management/responses",
    apiKey,
    query: { precision: "exact", surveyId },
  });
  expect(anchored.status, JSON.stringify(anchored.body)).toBe(200);
  expect(anchored.body.meta).toMatchObject({ total: 2, totalRelation: "eq" });
});
