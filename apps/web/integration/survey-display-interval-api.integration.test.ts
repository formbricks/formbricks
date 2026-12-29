import { beforeAll, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { GET as getV1, PUT as updateV1 } from "@/app/api/v1/management/surveys/[surveyId]/route";
import { POST as createV1, GET as listV1 } from "@/app/api/v1/management/surveys/route";
import { GET as getV3, PATCH as patchV3 } from "@/app/api/v3/surveys/[surveyId]/route";
import { POST as createV3 } from "@/app/api/v3/surveys/route";
import { type TApiOwner, callRoute, createOwnerApiKey, seedOwner } from "@/integration/api-routes";
import { callMcpTool, succeeded, toolText } from "@/integration/mcp-client";
import { resetDb } from "@/integration/reset-db";

vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal())
);
vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

/**
 * "Show at intervals until they respond" (ADR 0128) through API v3, MCP and API v1, as a client with an
 * API key sees it: `displayOption: "displayOnce"` with `displayIntervalDays`. API v3 refuses days beside
 * another option; API v1 clears them, since its clients may never have heard of them.
 */

const BLOCK_ID = "clbk1234567890123456788622";
const blocks = (headline: Record<string, string>) => [
  {
    id: BLOCK_ID,
    name: "Main",
    elements: [
      {
        id: "improve",
        type: "openText",
        headline,
        required: true,
        inputType: "text",
        charLimit: { enabled: false },
      },
    ],
  },
];

/** A survey as an API returned it; each test asserts the keys it reads. */
type TReadSurvey = Record<string, unknown>;
type TStoredFields = Pick<TSurvey, "displayOption" | "displayIntervalDays">;
const EVERY_30_DAYS = { displayOption: "displayOnce", displayIntervalDays: 30 } as const;
const SHOW_ONLY_ONCE = { displayOption: "displayOnce", displayIntervalDays: null } as const;
const UNTIL_THEY_RESPOND = { displayOption: "displayMultiple", displayIntervalDays: null } as const;
/** What a 6.3 edit leaves behind: it changes the option and doesn't know the days. */
const LEFTOVER_DAYS = { displayOption: "displayMultiple", displayIntervalDays: 30 } as const;

let owner: TApiOwner;
let apiKey: string;

beforeAll(async () => {
  await resetDb();
  owner = await seedOwner();
  apiKey = await createOwnerApiKey(owner);
}, 120_000);

/** An app survey draft with exactly these columns, written past the app's own rule. */
const store = async (fields: TStoredFields): Promise<string> =>
  (
    await prisma.survey.create({
      data: {
        name: "Interval survey",
        type: "app",
        status: "draft",
        workspaceId: owner.workspaceId,
        blocks: blocks({ default: "What should we improve?" }) as never,
        ...fields,
      },
      select: { id: true },
    })
  ).id;

const stored = (id: string): Promise<TStoredFields> =>
  prisma.survey.findUniqueOrThrow({
    where: { id },
    select: { displayOption: true, displayIntervalDays: true },
  });

describe("API v3", () => {
  const create = (distribution: Record<string, unknown>) =>
    callRoute(createV3, {
      method: "POST",
      path: "/api/v3/surveys",
      apiKey,
      body: {
        workspaceId: owner.workspaceId,
        name: "Interval survey",
        type: "app",
        blocks: blocks({ "en-US": "What should we improve?" }),
        distribution,
      },
    });
  const get = async (surveyId: string): Promise<TReadSurvey> => {
    const read = await callRoute(getV3, {
      path: `/api/v3/surveys/${surveyId}`,
      apiKey,
      params: { surveyId },
    });
    return read.body.data as TReadSurvey;
  };
  const patch = (surveyId: string, body: unknown) =>
    callRoute(patchV3, {
      method: "PATCH",
      path: `/api/v3/surveys/${surveyId}`,
      apiKey,
      params: { surveyId },
      body,
    });

  test("create, read and update carry the days", async () => {
    const created = await create({ displayOption: "displayOnce", displayIntervalDays: 30 });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.data.distribution).toMatchObject(EVERY_30_DAYS);
    const surveyId: string = created.body.data.id;
    expect((await get(surveyId)).distribution).toMatchObject(EVERY_30_DAYS);

    const updated = await patch(surveyId, { distribution: { displayIntervalDays: 7 } });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data.distribution).toMatchObject({
      displayOption: "displayOnce",
      displayIntervalDays: 7,
    });
    expect(await stored(surveyId)).toEqual({ displayOption: "displayOnce", displayIntervalDays: 7 });
  });

  test("a create without days shows only once", async () => {
    const created = await create({ displayOption: "displayOnce" });

    expect(created.body.data.distribution).toMatchObject(SHOW_ONLY_ONCE);
    expect(await stored(created.body.data.id)).toEqual(SHOW_ONLY_ONCE);
  });

  // A PATCH replaces `distribution` whole, so days left out of it are gone like any other setting.
  test("a patch whose distribution leaves the days out shows only once; one without distribution keeps them", async () => {
    const surveyId = await store(EVERY_30_DAYS);

    expect((await patch(surveyId, { name: "Renamed" })).body.data.distribution).toMatchObject(EVERY_30_DAYS);
    expect(await stored(surveyId)).toEqual(EVERY_30_DAYS);

    const replaced = await patch(surveyId, { distribution: { displayOption: "displayOnce", triggers: [] } });
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
    expect(await stored(surveyId)).toEqual(SHOW_ONLY_ONCE);
  });

  test.each([
    ["0 days", { displayOption: "displayOnce", displayIntervalDays: 0 }],
    ["366 days", { displayOption: "displayOnce", displayIntervalDays: 366 }],
    ["a fraction", { displayOption: "displayOnce", displayIntervalDays: 1.5 }],
    ["days with another option", { displayOption: "respondMultiple", displayIntervalDays: 30 }],
  ])("refuses %s on create and update, naming the field, and writes nothing", async (_name, distribution) => {
    const surveyId = await store(EVERY_30_DAYS);
    const surveys = await prisma.survey.count();

    // The create checks its body in the route wrapper, the update in the operation: 400 and 422.
    for (const [status, refused] of [
      [400, await create(distribution)],
      [422, await patch(surveyId, { distribution })],
    ] as const) {
      expect(refused.status).toBe(status);
      expect(refused.body.invalid_params).toMatchObject([{ name: "distribution.displayIntervalDays" }]);
    }
    expect(await prisma.survey.count()).toBe(surveys);
    expect(await stored(surveyId)).toEqual(EVERY_30_DAYS);
  });

  test.each([
    ["an interval survey", EVERY_30_DAYS, EVERY_30_DAYS],
    ["a survey shown only once", SHOW_ONLY_ONCE, SHOW_ONLY_ONCE],
    ["a survey a 6.3 edit left days on", LEFTOVER_DAYS, UNTIL_THEY_RESPOND],
  ])("takes %s back exactly as it was read", async (_name, row, expected) => {
    const surveyId = await store(row);
    const read = await get(surveyId);
    expect(read.distribution).toMatchObject(expected);

    const sentBack = await patch(surveyId, read);

    expect(sentBack.status, JSON.stringify(sentBack.body)).toBe(200);
    expect(sentBack.body.data.distribution).toEqual(read.distribution);
    expect(await stored(surveyId)).toEqual(expected);
  });
});

describe("MCP", () => {
  test("patch_survey sets the days, get_survey reads them, and v3's refusal comes through", async () => {
    const surveyId = await store(UNTIL_THEY_RESPOND);
    const patchSurvey = (distribution: Record<string, unknown>) =>
      callMcpTool({ apiKey }, "patch_survey", { surveyId, data: { distribution } });

    const set = await patchSurvey({ displayOption: "displayOnce", displayIntervalDays: 30 });
    expect(succeeded(set), toolText(set)).toBe(true);
    expect(await stored(surveyId)).toEqual(EVERY_30_DAYS);

    const read = await callMcpTool({ apiKey }, "get_survey", { surveyId });
    expect(JSON.parse(toolText(read))).toMatchObject({ data: { distribution: EVERY_30_DAYS } });

    const refused = await patchSurvey({ displayOption: "displayMultiple", displayIntervalDays: 30 });
    expect(refused.result?.isError).toBe(true);
    expect(toolText(refused)).toContain("distribution.displayIntervalDays");
    expect(await stored(surveyId)).toEqual(EVERY_30_DAYS);
  });
});

describe("API v1", () => {
  /** The survey as API v1 returns it, without `questions`: an update takes those or `blocks`, not both. */
  const get = async (surveyId: string): Promise<TReadSurvey> => {
    const read = await callRoute(getV1, {
      path: `/api/v1/management/surveys/${surveyId}`,
      apiKey,
      params: { surveyId },
    });
    const { questions: _questions, ...survey } = read.body.data as TReadSurvey;
    return survey;
  };
  const put = (surveyId: string, body: unknown) =>
    callRoute(updateV1, {
      method: "PUT",
      path: `/api/v1/management/surveys/${surveyId}`,
      apiKey,
      params: { surveyId },
      body,
    });

  test("create takes the days, and both reads return them", async () => {
    const created = await callRoute(createV1, {
      method: "POST",
      path: "/api/v1/management/surveys",
      apiKey,
      body: {
        workspaceId: owner.workspaceId,
        name: "Interval survey",
        type: "app",
        blocks: blocks({ default: "What should we improve?" }),
        ...EVERY_30_DAYS,
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body.data).toMatchObject(EVERY_30_DAYS);
    const surveyId: string = created.body.data.id;
    expect(await stored(surveyId)).toEqual(EVERY_30_DAYS);

    expect(await get(surveyId)).toMatchObject(EVERY_30_DAYS);
    const listed = await callRoute(listV1, { path: "/api/v1/management/surveys", apiKey });
    expect(listed.body.data).toContainEqual(expect.objectContaining({ id: surveyId, ...EVERY_30_DAYS }));
  });

  test("an update sets and empties the days, and refuses 0", async () => {
    const surveyId = await store(SHOW_ONLY_ONCE);

    expect((await put(surveyId, { displayIntervalDays: 30 })).body.data).toMatchObject(EVERY_30_DAYS);
    expect(await stored(surveyId)).toEqual(EVERY_30_DAYS);

    const refused = await put(surveyId, { displayIntervalDays: 0 });
    expect(refused.status).toBe(400);
    expect(refused.body.details).toHaveProperty("displayIntervalDays");
    expect(await stored(surveyId)).toEqual(EVERY_30_DAYS);

    expect((await put(surveyId, { displayIntervalDays: null })).status).toBe(200);
    expect(await stored(surveyId)).toEqual(SHOW_ONLY_ONCE);
  });

  // An integration that has never heard of the days sends back only the keys it knows.
  const withoutDays = async (surveyId: string): Promise<TReadSurvey> => {
    const { displayIntervalDays: _days, ...known } = await get(surveyId);
    return known;
  };

  test("an update that leaves the days out keeps the stored ones", async () => {
    const surveyId = await store(EVERY_30_DAYS);

    const updated = await put(surveyId, { ...(await withoutDays(surveyId)), name: "Renamed" });

    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data).toMatchObject({ name: "Renamed", ...EVERY_30_DAYS });
    expect(await stored(surveyId)).toEqual(EVERY_30_DAYS);
  });

  test.each([
    ["without the days", withoutDays],
    ["with the days still in it", get],
  ])("an update %s that switches to another option succeeds and clears them", async (_name, readBack) => {
    const surveyId = await store(EVERY_30_DAYS);

    const updated = await put(surveyId, { ...(await readBack(surveyId)), displayOption: "displayMultiple" });

    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data).toMatchObject(UNTIL_THEY_RESPOND);
    expect(await stored(surveyId)).toEqual(UNTIL_THEY_RESPOND);
  });

  test("a survey a 6.3 edit left days on is read without them, and switching back shows only once", async () => {
    const surveyId = await store(LEFTOVER_DAYS);
    expect(await get(surveyId)).toMatchObject(UNTIL_THEY_RESPOND);

    expect((await put(surveyId, { displayOption: "displayOnce" })).status).toBe(200);

    expect(await stored(surveyId)).toEqual(SHOW_ONLY_ONCE);
  });
});
