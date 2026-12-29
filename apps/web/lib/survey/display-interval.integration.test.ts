import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { patchV3Survey } from "@/app/api/v3/surveys/patch-entry";
import { resetDb } from "@/integration/reset-db";
import { createSurvey, getSurvey } from "@/lib/survey/service";
import { updateSurvey, updateSurveyDraft } from "@/modules/survey/editor/lib/survey";
import { getSurvey as getEditorSurvey } from "@/modules/survey/lib/survey";
import { copySurveyToOtherWorkspace } from "@/modules/survey/list/lib/survey";

vi.mock("@/lingodotdev/server", () => ({ getTranslate: () => Promise.resolve((key: string) => key) }));

/**
 * ADR 0126 against real Postgres: every way a survey is saved keeps the days of a `displayOnce` survey and
 * empties them for any other option, and every read ignores days that don't count. The unit suite mocks
 * Prisma, so only a real database shows that no select, copy or save drops the column.
 */

const BLOCKS: TSurvey["blocks"] = [
  {
    id: "clbk1234567890123456788621",
    name: "Main Block",
    elements: [
      {
        id: "satisfaction",
        type: "openText" as never,
        headline: { default: "What should we improve?" },
        required: true,
        inputType: "text",
        charLimit: { enabled: false },
      },
    ],
  },
];

const ids = { workspace: "", user: "" };

beforeEach(async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "ENG-8621 Org" } });
  const workspace = await prisma.workspace.create({
    data: { name: "ENG-8621 Workspace", organizationId: organization.id },
  });
  const user = await prisma.user.create({ data: { name: "Owner", email: "owner@eng8621.test" } });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId: user.id, role: "owner", accepted: true },
  });
  Object.assign(ids, { workspace: workspace.id, user: user.id });
});

type TStoredFields = Pick<TSurvey, "displayOption" | "displayIntervalDays">;

/** A draft with exactly these columns, written past the app's own rule. */
const store = async (fields: TStoredFields): Promise<string> =>
  (
    await prisma.survey.create({
      data: {
        name: "Interval survey",
        type: "app",
        status: "draft",
        workspaceId: ids.workspace,
        blocks: BLOCKS as never,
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

const EVERY_30_DAYS = { displayOption: "displayOnce", displayIntervalDays: 30 } as const;
const UNTIL_THEY_RESPOND = { displayOption: "displayMultiple", displayIntervalDays: null } as const;

describe.each([
  ["the save", updateSurvey],
  ["the draft save", updateSurveyDraft],
])("%s of the editor", (_name, save) => {
  test("stores the days, and the next read has them", async () => {
    const id = await store({ displayOption: "displayOnce", displayIntervalDays: null });

    const saved = await save({ ...(await getEditorSurvey(id)), displayIntervalDays: 30 });

    expect(saved).toMatchObject(EVERY_30_DAYS);
    expect(await getEditorSurvey(id)).toMatchObject(EVERY_30_DAYS);
  });

  test("clears the days when the survey is left with another option", async () => {
    const id = await store(EVERY_30_DAYS);

    await save({ ...(await getEditorSurvey(id)), displayOption: "displayMultiple" });

    expect(await stored(id)).toEqual(UNTIL_THEY_RESPOND);
  });

  test("clears the days when the editor switches back to showing only once", async () => {
    const id = await store(EVERY_30_DAYS);

    await save({ ...(await getEditorSurvey(id)), displayIntervalDays: null });

    expect(await stored(id)).toEqual({ displayOption: "displayOnce", displayIntervalDays: null });
  });

  test("clears them also for a caller that doesn't send them", async () => {
    const id = await store(EVERY_30_DAYS);
    const { displayIntervalDays: _days, ...survey } = await getEditorSurvey(id);

    await save({ ...survey, displayOption: "displayMultiple" });

    expect(await stored(id)).toEqual(UNTIL_THEY_RESPOND);
  });

  test("keeps the stored days when they are left out and the option stays", async () => {
    const id = await store(EVERY_30_DAYS);
    const { displayIntervalDays: _days, ...survey } = await getEditorSurvey(id);

    await save({ ...survey, name: "Renamed" });

    expect(await stored(id)).toEqual(EVERY_30_DAYS);
  });
});

describe("creating a survey", () => {
  const create = (fields: Partial<TStoredFields>) =>
    createSurvey(
      ids.workspace,
      { name: "New", type: "app", status: "draft", blocks: BLOCKS, ...fields } as never,
      { creationFacts: { ownerId: ids.user, visibility: "workspace" } } as never
    );

  test("stores the days with displayOnce, and none with any other option", async () => {
    const interval = await create(EVERY_30_DAYS);
    const other = await create({ displayOption: "displayMultiple", displayIntervalDays: 30 });

    expect(await stored(interval.id)).toEqual(EVERY_30_DAYS);
    expect(await stored(other.id)).toEqual(UNTIL_THEY_RESPOND);
    expect(other.displayIntervalDays).toBeNull();
  });
});

describe("copying a survey", () => {
  const copy = async (id: string) =>
    (await copySurveyToOtherWorkspace(ids.workspace, id, ids.workspace, ids.user)).id;

  test("copies the days", async () => {
    expect(await stored(await copy(await store(EVERY_30_DAYS)))).toEqual(EVERY_30_DAYS);
  });

  // An older version can leave days beside another option: it doesn't know the column (ADR 0126).
  test("leaves days behind that don't count", async () => {
    const id = await store({ displayOption: "displayMultiple", displayIntervalDays: 30 });

    expect(await stored(await copy(id))).toEqual(UNTIL_THEY_RESPOND);
  });
});

describe("an API v3 patch", () => {
  const patch = async (id: string, body: Record<string, unknown>) =>
    patchV3Survey((await getSurvey(id))!, body, { requestId: "req_eng_8621" });

  test("keeps the days when it changes something else", async () => {
    const id = await store(EVERY_30_DAYS);

    await patch(id, { name: "Renamed" });

    expect(await stored(id)).toEqual(EVERY_30_DAYS);
  });

  test("clears them when it leaves the survey with another option", async () => {
    const id = await store(EVERY_30_DAYS);

    await patch(id, { distribution: { displayOption: "respondMultiple", triggers: [] } });

    expect(await stored(id)).toEqual({ displayOption: "respondMultiple", displayIntervalDays: null });
  });
});

test.each([
  ["the survey service", getSurvey],
  ["the editor", getEditorSurvey],
])("%s reads no days beside another option, whatever is stored", async (_name, read) => {
  const id = await store({ displayOption: "displaySome", displayIntervalDays: 30 });

  expect(await read(id)).toMatchObject({ displayOption: "displaySome", displayIntervalDays: null });
});
