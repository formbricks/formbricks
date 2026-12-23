import { expect, test, vi } from "vitest";
import { PUT as updateV1 } from "@/app/api/v1/management/surveys/[surveyId]/route";
import { PATCH as patchV3 } from "@/app/api/v3/surveys/[surveyId]/route";
import { POST as createV3 } from "@/app/api/v3/surveys/route";
import { callRoute, createOwnerApiKey, seedOwner } from "@/integration/api-routes";
import { callMcpTool, succeeded, toolText } from "@/integration/mcp-client";
import { resetDb } from "@/integration/reset-db";
import { updateSurvey } from "@/lib/survey/service";
import { duplicateElementInBlock } from "@/modules/survey/editor/lib/blocks";
import { getSurvey } from "@/modules/survey/lib/survey";

vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal())
);
vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

const question = (id: string, code?: string) => ({
  id,
  type: "openText",
  headline: { "en-US": "Feedback?" },
  required: true,
  code,
});
const blocks = (...questions: ReturnType<typeof question>[]) => [
  { id: "mainblock", name: "Main", elements: [question("first", "q1"), ...questions] },
];

test("published question codes survive a deletion across v3, editor, v1 and MCP saves", async () => {
  await resetDb();
  const owner = await seedOwner();
  const apiKey = await createOwnerApiKey(owner);
  const created = await callRoute(createV3, {
    method: "POST",
    path: "/api/v3/surveys",
    apiKey,
    body: {
      workspaceId: owner.workspaceId,
      name: "Feedback",
      status: "inProgress",
      blocks: blocks(question("old", "q5")),
    },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const surveyId: string = created.body.data.id;
  const params = { surveyId };
  const patch = (body: unknown) =>
    callRoute(patchV3, {
      method: "PATCH",
      path: `/api/v3/surveys/${surveyId}`,
      apiKey,
      params,
      body,
    });
  const deleted = await patch({ blocks: blocks() });
  expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);

  const loaded = await getSurvey(surveyId);
  const copy = duplicateElementInBlock(loaded, "mainblock", "first");
  if (!copy.ok) throw copy.error;
  expect(copy.data.blocks[0].elements).toMatchObject([{ code: "q1" }, { code: "q6" }]);
  await updateSurvey(copy.data);

  // The legacy client omits codes, even on the question it keeps. Its claimed maximum is ignored.
  const putQuestions = (code?: string) =>
    callRoute(updateV1, {
      method: "PUT",
      path: `/api/v1/management/surveys/${surveyId}`,
      apiKey,
      params,
      body: {
        highestQuestionNumber: 1,
        questions: ["first", "second"].map((id) => ({
          id,
          code: id === "second" ? code : undefined,
          type: "openText",
          headline: { default: "Feedback?" },
          required: true,
          inputType: "text",
          charLimit: { enabled: false },
        })),
      },
    });
  const reused = await putQuestions("q5");
  expect(reused.status).toBe(400);
  expect(JSON.stringify(reused.body)).toContain("published_survey_locked");
  const put = await putQuestions();
  expect(put.status, JSON.stringify(put.body)).toBe(200);
  expect(put.body.data).not.toHaveProperty("highestQuestionNumber");
  expect(put.body.data.questions).toMatchObject([{ code: "q1" }, { code: "q7" }]);

  const refused = await patch({ blocks: blocks(question("third", "q5")) });
  expect(refused.status, JSON.stringify(refused.body)).toBe(422);
  expect(refused.body.invalid_params).toMatchObject([
    { code: "immutable_question_code", name: "blocks.0.elements.1.code" },
  ]);

  const rejected = await callMcpTool({ apiKey }, "patch_survey", {
    surveyId,
    data: { blocks: blocks(question("third", "q5")) },
  });
  expect(rejected.result?.isError).toBe(true);
  expect(toolText(rejected)).toContain("immutable_question_code");

  const added = await callMcpTool({ apiKey }, "patch_survey", {
    surveyId,
    data: { blocks: blocks(question("third")) },
  });
  expect(succeeded(added), toolText(added)).toBe(true);
  expect((await getSurvey(surveyId)).blocks[0].elements).toMatchObject([{ code: "q1" }, { code: "q8" }]);
});
