import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { TApiOwner, callRoute, createOwnerApiKey, seedOwner } from "@/integration/api-routes";
import { resetDb } from "@/integration/reset-db";
import { RESPONSE_COUNT_CAP } from "@/lib/response/count-cap";
import { API_KEY_SURVEY_ACTOR } from "@/lib/survey/visibility/api-key";
import { getResponses } from "@/modules/api/v2/management/responses/lib/response";
import { getResponsesQuery } from "@/modules/api/v2/management/responses/lib/utils";
import { GET as listResponses } from "@/modules/api/v2/management/responses/route";
import { ZGetResponsesFilter } from "@/modules/api/v2/management/responses/types/responses";

/**
 * `GET /api/v2/management/responses` against real Postgres (ENG-3799). The unit tests pin the arguments
 * handed to Prisma; only a real database shows that the capped count stops at the cap, stays inside the key's
 * workspaces, and agrees with the page query on every filter.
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

const seedResponses = (count: number) =>
  prisma.response.createMany({ data: Array.from({ length: count }, () => ({ surveyId, finished: true })) });

const list = (query: Record<string, unknown>) =>
  getResponses([owner.workspaceId], ZGetResponsesFilter.parse(query), API_KEY_SURVEY_ACTOR);

describe("meta.total", () => {
  test("is exact below the cap and counts only the key's workspaces", async () => {
    await seedResponses(3);
    // Another organization's responses share the table and must stay out of both the page and the count.
    const other = await seedOwner("other");
    const { id: otherSurveyId } = await prisma.survey.create({
      data: { name: "Other Survey", type: "link", status: "inProgress", workspaceId: other.workspaceId },
      select: { id: true },
    });
    await prisma.response.createMany({
      data: Array.from({ length: 4 }, () => ({ surveyId: otherSurveyId })),
    });

    const result = await list({ limit: 10 });

    expect(result.ok && result.data.meta).toEqual({ total: 3, totalRelation: "eq", limit: 10, offset: 0 });
    expect(result.ok && result.data.data.map((r) => r.surveyId)).toEqual([surveyId, surveyId, surveyId]);
  });

  test("stops at the cap and says it is a lower bound, unless an exact count is asked for", async () => {
    await seedResponses(RESPONSE_COUNT_CAP + 1);

    const capped = await list({ limit: 1 });
    expect(capped.ok && capped.data.meta).toMatchObject({ total: RESPONSE_COUNT_CAP, totalRelation: "gte" });

    const exact = await list({ limit: 1, surveyId, precision: "exact" });
    expect(exact.ok && exact.data.meta).toMatchObject({ total: RESPONSE_COUNT_CAP + 1, totalRelation: "eq" });
  });
});

// The page filters with a Prisma `where`, the count with hand-written SQL (Prisma cannot cap a count
// without sorting every match). This pins the two together on every filter the list takes, including
// the visibility rule and the tenant scope, so a new filter added to one and not the other fails here.
describe("the count's SQL filter matches the page's Prisma filter", () => {
  const JAN = new Date("2026-01-10T00:00:00.000Z");
  const FEB = new Date("2026-02-10T00:00:00.000Z");
  let contactId: string;

  beforeEach(async () => {
    ({ id: contactId } = await prisma.contact.create({
      data: { workspaceId: owner.workspaceId },
      select: { id: true },
    }));
    // New surveys start in the initial-projection state (version 0, projected -1). Settle this one, as
    // every production survey is, so the predicate's other visible branch is compared too.
    const { id: secondSurveyId } = await prisma.survey.create({
      data: { name: "Second", type: "link", status: "inProgress", workspaceId: owner.workspaceId },
      select: { id: true },
    });
    await prisma.$executeRaw`UPDATE "Survey" SET "visibilityProjectedVersion" = "visibilityVersion" WHERE "id" = ${secondSurveyId}`;
    // A workspace survey with a visibility change the graph has not acknowledged: hidden, fail closed.
    const { id: pendingSurveyId } = await prisma.survey.create({
      data: { name: "Pending", type: "link", status: "inProgress", workspaceId: owner.workspaceId },
      select: { id: true },
    });
    await prisma.survey.update({
      where: { id: pendingSurveyId },
      data: { visibilityVersion: 2, visibilityProjectedVersion: 1 },
    });
    // An API key never sees a restricted survey, so its responses count nowhere.
    const { id: restrictedSurveyId } = await prisma.survey.create({
      data: {
        name: "Restricted",
        type: "link",
        status: "inProgress",
        workspaceId: owner.workspaceId,
        visibility: "restricted",
      },
      select: { id: true },
    });
    const other = await seedOwner("other");
    const { id: otherSurveyId } = await prisma.survey.create({
      data: { name: "Other", type: "link", status: "inProgress", workspaceId: other.workspaceId },
      select: { id: true },
    });

    await prisma.response.createMany({
      data: [
        { surveyId, createdAt: JAN, updatedAt: FEB },
        { surveyId, createdAt: JAN, updatedAt: JAN, contactId },
        { surveyId, createdAt: FEB, updatedAt: FEB, contactId },
        { surveyId: secondSurveyId, createdAt: JAN, updatedAt: JAN },
        { surveyId: secondSurveyId, createdAt: FEB, updatedAt: FEB },
        { surveyId: restrictedSurveyId, createdAt: JAN, updatedAt: JAN, contactId },
        { surveyId: pendingSurveyId, createdAt: JAN, updatedAt: FEB, contactId },
        { surveyId: otherSurveyId, createdAt: JAN, updatedAt: JAN },
      ],
    });
  });

  test.each([
    ["no filter", {}],
    ["surveyId", () => ({ surveyId })],
    ["contactId", () => ({ contactId })],
    ["createdAt range", { startDate: "2026-01-01T00:00:00Z", endDate: "2026-01-31T00:00:00Z" }],
    [
      "updatedAt range",
      { filterDateField: "updatedAt", startDate: "2026-02-01T00:00:00Z", endDate: "2026-02-28T00:00:00Z" },
    ],
    ["everything at once", () => ({ surveyId, contactId, startDate: "2026-02-01T00:00:00Z" })],
  ] as const)("%s", async (_label, filter) => {
    const query = ZGetResponsesFilter.parse({
      limit: 250,
      ...(typeof filter === "function" ? filter() : filter),
    });
    const prismaWhere = getResponsesQuery([owner.workspaceId], query, API_KEY_SURVEY_ACTOR).where;
    const expected = await prisma.response.count({ where: prismaWhere });

    const capped = await getResponses([owner.workspaceId], query, API_KEY_SURVEY_ACTOR);
    const exact = await getResponses(
      [owner.workspaceId],
      { ...query, precision: "exact" },
      API_KEY_SURVEY_ACTOR
    );

    expect(expected).toBeGreaterThan(0);
    expect(capped.ok && capped.data.meta?.total).toBe(expected);
    expect(exact.ok && exact.data.meta?.total).toBe(expected);
    expect(capped.ok && capped.data.data).toHaveLength(expected);
  });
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
