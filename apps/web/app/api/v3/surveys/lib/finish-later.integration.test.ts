import { ids, instance } from "./__mocks__/segment-targeting-integration-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { sessionOf } from "@/integration/dashboards-fixture";
import { copySurveyToOtherWorkspace } from "@/modules/survey/list/lib/survey";
import { createV3SurveyResponseFromRawInput, getV3Survey, patchV3SurveyResponse } from "./operations";

// The copy's name is translated from the request's locale; there is no request here.
vi.mock("@/lingodotdev/server", () => ({ getTranslate: () => Promise.resolve((key: string) => key) }));

/**
 * ENG-8573 against real PostgreSQL: Finish later of a Website & App survey, stored on the survey, and
 * never mixed with the one a link survey's distributions have.
 */

const create = async (type: "app" | "link", distribution?: Record<string, unknown>): Promise<string> => {
  const created = await createV3SurveyResponseFromRawInput({
    body: {
      workspaceId: ids.workspaceA,
      name: `${type} survey`,
      type,
      blocks: [
        {
          id: "blockmain",
          name: "Main",
          elements: [{ id: "q1", type: "openText", headline: { "en-US": "Anything?" }, required: false }],
        },
      ],
      ...(distribution && { distribution }),
    },
    authentication: sessionOf(ids.owner),
    requestId: "req",
    instance,
  });
  const body = (await created.json()) as { data: { id: string } };
  expect(created.status, JSON.stringify(body)).toBe(201);
  return body.data.id;
};

const patch = (surveyId: string, body: Record<string, unknown>) =>
  patchV3SurveyResponse({ surveyId, body, authentication: sessionOf(ids.owner), requestId: "req", instance });

const readFinishLater = async (surveyId: string): Promise<unknown> => {
  const read = await getV3Survey({
    surveyId,
    authentication: sessionOf(ids.owner),
    requestId: "req",
    instance,
  });
  return ((await read.json()) as { data: { distribution: { finishLater: unknown } } }).data.distribution
    .finishLater;
};

const storedOnSurvey = async (id: string): Promise<unknown> =>
  (await prisma.survey.findUniqueOrThrow({ where: { id }, select: { finishLater: true } })).finishLater;

const storedOnSurveyLink = async (surveyId: string): Promise<unknown> =>
  (
    await prisma.distribution.findFirstOrThrow({
      where: { surveyId, isSurveyLink: true },
      select: { finishLater: true },
    })
  ).finishLater;

describe("Finish later on a Website & App survey", () => {
  test("is off on a new survey, and set, kept and switched off through the API", async () => {
    const surveyId = await create("app");
    expect(await readFinishLater(surveyId)).toBeNull();

    const finishLater = { enabled: true, duration: "24h" };
    expect((await patch(surveyId, { distribution: { finishLater } })).status).toBe(200);
    expect(await readFinishLater(surveyId)).toEqual(finishLater);

    expect((await patch(surveyId, { name: "Renamed" })).status).toBe(200);
    expect(await readFinishLater(surveyId)).toEqual(finishLater);

    expect((await patch(surveyId, { distribution: { finishLater: null } })).status).toBe(200);
    expect(await readFinishLater(surveyId)).toBeNull();
  });

  test.each([[{ enabled: true, duration: "browserClose" }], [null]])(
    "a copy keeps %j, set when the survey was created",
    async (finishLater) => {
      const surveyId = await create("app", { finishLater });

      const copy = await copySurveyToOtherWorkspace(ids.workspaceA, surveyId, ids.workspaceA, ids.owner);

      expect(await storedOnSurvey(copy.id)).toEqual(finishLater);
    }
  );

  test("a link survey refuses it, and never shares one with its Survey link", async () => {
    const surveyId = await create("link");
    const refused = await patch(surveyId, {
      distribution: { finishLater: { enabled: true, duration: "24h" } },
    });
    expect(refused.status).toBe(422);
    expect(await storedOnSurvey(surveyId)).toBeNull();
    expect(await storedOnSurveyLink(surveyId)).toEqual({ enabled: true, duration: "1w" });

    // A value left from when the survey was a Website & App one: the trigger that copies link settings
    // to the Survey link passes it by.
    await prisma.survey.update({
      where: { id: surveyId },
      data: { finishLater: { enabled: false, duration: "24h" }, pin: "1234" },
    });
    expect(await storedOnSurveyLink(surveyId)).toEqual({ enabled: true, duration: "1w" });
  });
});
