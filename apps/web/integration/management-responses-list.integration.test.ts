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
  let fixtureStates: Record<"settled" | "initial" | "pending" | "restricted" | "other", unknown>;

  beforeEach(async () => {
    // Seeding an owner syncs the authorization fixture, which acknowledges every survey that exists by
    // then (version = projected). So the other tenant comes first, and the states below are set after.
    const other = await seedOwner("other");
    const { id: otherSurveyId } = await prisma.survey.create({
      data: { name: "Other", type: "link", status: "inProgress", workspaceId: other.workspaceId },
      select: { id: true },
    });
    ({ id: contactId } = await prisma.contact.create({
      data: { workspaceId: owner.workspaceId },
      select: { id: true },
    }));
    const create = async (name: string, visibility?: "restricted") =>
      (
        await prisma.survey.create({
          data: { name, type: "link", status: "inProgress", workspaceId: owner.workspaceId, visibility },
          select: { id: true },
        })
      ).id;

    // Visible, settled: the projector has acknowledged it (`surveyId` was created before the sync above).
    const settledSurveyId = surveyId;
    // Visible, initial projection: just created, not yet acknowledged (version 0, projected -1).
    const initialSurveyId = await create("Initial");
    // Hidden, pending: a visibility change the graph has not acknowledged (fail closed).
    const pendingSurveyId = await create("Pending");
    await prisma.survey.update({
      where: { id: pendingSurveyId },
      data: { visibilityVersion: 2, visibilityProjectedVersion: 1 },
    });
    // Hidden, restricted: an API key never sees it.
    const restrictedSurveyId = await create("Restricted", "restricted");

    // Read back for "the fixture puts each survey in the state its branch needs" below.
    const states = await prisma.survey.findMany({
      where: {
        id: { in: [settledSurveyId, initialSurveyId, pendingSurveyId, restrictedSurveyId, otherSurveyId] },
      },
      select: {
        id: true,
        visibility: true,
        visibilityPending: true,
        visibilityVersion: true,
        visibilityProjectedVersion: true,
      },
    });
    const stateOf = (id: string) => states.find((state) => state.id === id);
    fixtureStates = {
      settled: stateOf(settledSurveyId),
      initial: stateOf(initialSurveyId),
      pending: stateOf(pendingSurveyId),
      restricted: stateOf(restrictedSurveyId),
      other: stateOf(otherSurveyId),
    };

    // Every hidden survey has a response each filter would count if the predicate let it through.
    await prisma.response.createMany({
      data: [
        { surveyId: settledSurveyId, createdAt: JAN, updatedAt: FEB },
        { surveyId: settledSurveyId, createdAt: JAN, updatedAt: JAN, contactId },
        { surveyId: settledSurveyId, createdAt: FEB, updatedAt: FEB, contactId },
        { surveyId: initialSurveyId, createdAt: JAN, updatedAt: JAN, contactId },
        { surveyId: initialSurveyId, createdAt: FEB, updatedAt: FEB },
        { surveyId: pendingSurveyId, createdAt: JAN, updatedAt: JAN, contactId },
        { surveyId: pendingSurveyId, createdAt: FEB, updatedAt: FEB, contactId },
        { surveyId: restrictedSurveyId, createdAt: JAN, updatedAt: JAN, contactId },
        { surveyId: restrictedSurveyId, createdAt: FEB, updatedAt: FEB, contactId },
        { surveyId: otherSurveyId, createdAt: JAN, updatedAt: JAN },
      ],
    });
  });

  // The states come from the `survey_visibility_pending` trigger and the fixture sync, not from the data
  // the hook writes, so pin them: a survey that lands in another state leaves a branch uncompared.
  test("the fixture puts each survey in the state its branch needs", () => {
    expect(fixtureStates.settled).toMatchObject({ visibilityPending: false, visibilityProjectedVersion: 0 });
    expect(fixtureStates.initial).toMatchObject({
      visibilityPending: true,
      visibilityVersion: 0,
      visibilityProjectedVersion: -1,
    });
    expect(fixtureStates.pending).toMatchObject({
      visibilityPending: true,
      visibilityVersion: 2,
      visibilityProjectedVersion: 1,
    });
    // These two are excluded by one rule each (visibility, tenant). Each must otherwise be visible, or
    // its response stays out of the count whatever that rule does, and dropping the rule fails nothing.
    for (const [state, visibility] of [
      [fixtureStates.restricted, "restricted"],
      [fixtureStates.other, "workspace"],
    ] as const) {
      expect(state).toMatchObject({
        visibility,
        visibilityPending: true,
        visibilityVersion: 0,
        visibilityProjectedVersion: -1,
      });
    }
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
