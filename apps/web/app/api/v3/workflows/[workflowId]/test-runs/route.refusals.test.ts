import { WORKSPACE_ID, draftDefinition, httpNode, mocks, post } from "./__mocks__/route-setup";
import { beforeEach, describe, expect, test } from "vitest";

const SURVEY_ID = "cm9zr4q7i000108l84gozfggr";
const OTHER_SURVEY_ID = "cm9zr4q7i000108l84gozfggs";
const RESPONSE_ID = "cm9zr5res000000000000000a";

/** Response completed → Don't wait HTTP request: what a response run would call. */
const responseDraftDefinition = {
  schemaVersion: 1,
  entryNodeId: "trigger",
  trigger: {
    id: "trigger",
    type: "trigger",
    triggerType: "response.completed",
    config: { surveyId: SURVEY_ID, endingCardIds: [] },
  },
  nodes: [
    { ...httpNode("notify", "dont_wait"), config: { ...httpNode("notify", "dont_wait").config, body: "{}" } },
  ],
  edges: [{ id: "e1", source: "trigger", target: "notify" }],
};

describe("POST /api/v3/workflows/{workflowId}/test-runs for a Response completed workflow", () => {
  beforeEach(() => {
    (mocks.db.workflow as Record<string, unknown>).definition = responseDraftDefinition;
    mocks.db.responses = [
      { id: RESPONSE_ID, surveyId: SURVEY_ID, workspaceId: WORKSPACE_ID, endingId: null },
    ];
    mocks.getSurvey.mockResolvedValue({
      id: SURVEY_ID,
      workspaceId: WORKSPACE_ID,
      visibility: "workspace",
      visibilityVersion: 1,
      visibilityProjectedVersion: 1,
    });
    mocks.getResponse.mockResolvedValue({
      id: RESPONSE_ID,
      surveyId: SURVEY_ID,
      data: { nps: 9 },
      variables: {},
    });
  });

  test("runs the draft against a response of its survey and saves it as a Test run of that response", async () => {
    const response = await post({ responseId: RESPONSE_ID });

    expect(response.status).toBe(201);
    const body = (await response.clone().json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({
      isDryRun: true,
      workflowVersionId: null,
      triggerType: "response.completed",
      status: "completed",
    });
    const [run] = [...mocks.db.runs.values()];
    expect(run).toMatchObject({ surveyId: SURVEY_ID, responseId: RESPONSE_ID, isDryRun: true });
    expect(run.triggerPayload).toMatchObject({
      type: "response.completed",
      surveyId: SURVEY_ID,
      responseId: RESPONSE_ID,
      data: { nps: 9 },
    });
    expect(mocks.sendHttp).not.toHaveBeenCalled();
    expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
    expect(mocks.meter).not.toHaveBeenCalled();
  });

  test("refuses a response of another survey or another workspace, saving and running nothing", async () => {
    mocks.db.responses = [
      { id: RESPONSE_ID, surveyId: OTHER_SURVEY_ID, workspaceId: WORKSPACE_ID, endingId: null },
    ];
    expect((await post({ responseId: RESPONSE_ID })).status).toBe(403);

    mocks.db.responses = [
      { id: RESPONSE_ID, surveyId: SURVEY_ID, workspaceId: "cm9zr4mps000008l8btfy1vtx", endingId: null },
    ];
    expect((await post({ responseId: RESPONSE_ID })).status).toBe(403);

    expect(mocks.db.runs.size).toBe(0);
  });

  test("refuses a response of a survey the caller may not read", async () => {
    mocks.isOrganizationAdmin.mockResolvedValue(false);
    mocks.db.hiddenSurveyIds = [SURVEY_ID];

    expect((await post({ responseId: RESPONSE_ID })).status).toBe(403);
    expect(mocks.db.runs.size).toBe(0);
  });

  test("needs a responseId, and a Webhook workflow refuses one", async () => {
    expect((await post({})).status).toBe(400);

    (mocks.db.workflow as Record<string, unknown>).definition = draftDefinition;
    expect((await post({ responseId: RESPONSE_ID })).status).toBe(400);
    expect(mocks.db.runs.size).toBe(0);
  });
});
