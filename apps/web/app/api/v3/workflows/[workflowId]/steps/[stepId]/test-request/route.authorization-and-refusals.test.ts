import { WORKFLOW_ID, WORKSPACE_ID, definition, mocks, post, props, request } from "./__mocks__/route-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { POST } from "./route";

describe("POST /api/v3/workflows/{workflowId}/steps/{stepId}/test-request", () => {
  describe("on a Response completed workflow", () => {
    const SURVEY_ID = "cm9zr4q7i000108l84gozfggr";
    const RESPONSE_ID = "cm9zr4r8j000108l8a1b2c3d4";
    const responseDefinition = {
      ...definition,
      trigger: {
        id: "trigger",
        type: "trigger",
        triggerType: "response.completed",
        config: { surveyId: SURVEY_ID, endingCardIds: [] },
      },
      nodes: [
        {
          ...definition.nodes[0],
          config: {
            ...definition.nodes[0].config,
            queryParameters: [
              { name: "id", value: "#recall:response.responseId/fallback:#" },
              { name: "link", value: "#recall:response.responseLink/fallback:#" },
              { name: "started", value: "#recall:response.startedAt/fallback:#" },
              { name: "nps", value: "#recall:response.nps/fallback:#" },
            ],
          },
        },
        definition.nodes[1],
      ],
    };
    const storedResponse = {
      id: RESPONSE_ID,
      surveyId: SURVEY_ID,
      createdAt: new Date("2026-12-07T08:00:00.000Z"),
      updatedAt: new Date("2026-12-07T08:03:12.000Z"),
      finished: true,
      language: "default",
      data: { nps: 9 },
      variables: {},
      ttc: {},
      meta: {},
      contact: null,
    };

    beforeEach(() => {
      mocks.workflowFindUnique.mockResolvedValue({
        id: WORKFLOW_ID,
        workspaceId: WORKSPACE_ID,
        status: "draft",
        definition: responseDefinition,
      });
      mocks.responseFindFirst.mockResolvedValue({ id: RESPONSE_ID });
      mocks.getResponse.mockResolvedValue(storedResponse);
      mocks.getSurvey.mockResolvedValue({
        id: SURVEY_ID,
        workspaceId: WORKSPACE_ID,
        blocks: [{ id: "b1", elements: [{ id: "nps", type: "nps" }] }],
        embeddedFields: [],
      });
    });

    test("reads the newest completed response's answers and Survey info values (ADR 0089)", async () => {
      const response = await post();

      expect(response.status).toBe(200);
      expect(mocks.responseFindFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ surveyId: SURVEY_ID, finished: true }),
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        })
      );
      const url = new URL(mocks.send.mock.calls[0][0].url);
      expect(url.searchParams.get("id")).toBe(RESPONSE_ID);
      expect(url.searchParams.get("link")).toBe(
        `https://app.example.com/workspaces/${WORKSPACE_ID}/surveys/${SURVEY_ID}/responses?responseId=${RESPONSE_ID}`
      );
      expect(url.searchParams.get("started")).toBe("2026-12-07T08:00:00.000Z");
      expect(url.searchParams.get("nps")).toBe("9");
    });

    test("reads no response of a survey the caller can't read", async () => {
      mocks.buildHiddenSurveyWhere.mockReturnValue({ id: "hidden" });
      // The hidden-survey query answers with the survey.
      const { prisma } = await import("@formbricks/database");
      vi.mocked(prisma.survey.findMany).mockResolvedValueOnce([{ id: SURVEY_ID }] as never);

      await post();

      expect(mocks.getResponse).not.toHaveBeenCalled();
      expect(new URL(mocks.send.mock.calls[0][0].url).searchParams.get("id")).toBe("");
    });

    test("reads no response of a survey restricted to some members", async () => {
      mocks.isSurveyOutboundAllowed.mockReturnValue(false);

      await post();

      expect(new URL(mocks.send.mock.calls[0][0].url).searchParams.get("id")).toBe("");
    });

    test("reads no response through an API key", async () => {
      mocks.getSession.mockResolvedValue(null);
      mocks.authenticateRequest.mockResolvedValue({
        type: "apiKey",
        apiKeyId: "key_1",
        organizationId: "org_1",
        organizationAccess: { accessControl: { read: true, write: true } },
        workspacePermissions: [{ workspaceId: WORKSPACE_ID, permission: "write" }],
      });

      await POST(request("call", {}, { "x-api-key": "fbk_test" }), props("call"));

      expect(mocks.send).toHaveBeenCalledOnce();
      expect(mocks.responseFindFirst).not.toHaveBeenCalled();
    });
  });

  test("refuses an unauthenticated caller", async () => {
    mocks.getSession.mockResolvedValue(null);
    mocks.authenticateRequest.mockResolvedValue(null);

    expect((await post()).status).toBe(401);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  test("needs write access to the workflow's workspace", async () => {
    mocks.requireV3WorkspaceAccess.mockResolvedValue(
      Response.json(
        { code: "forbidden" },
        { status: 403, headers: { "Content-Type": "application/problem+json" } }
      )
    );

    expect((await post()).status).toBe(403);
    expect(mocks.requireV3WorkspaceAccess.mock.calls[0][2]).toBe("readWrite");
    expect(mocks.send).not.toHaveBeenCalled();
  });

  test("answers an unknown workflow like a forbidden one", async () => {
    mocks.workflowFindUnique.mockResolvedValue(null);

    expect((await post()).status).toBe(403);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  test("answers 404 for a step that is not an HTTP request", async () => {
    expect((await post("check")).status).toBe(404);
    expect((await post("nope")).status).toBe(404);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  test("answers 429 once the caller's 30 a minute are spent, before reading anything", async () => {
    // Only this operation's own budget is spent; the general v3 budget still has room.
    mocks.applyRateLimit.mockImplementation((config: { namespace: string }) =>
      config.namespace === "api:v3:workflow-test-request"
        ? Promise.reject(new TooManyRequestsError("Maximum number of requests reached", 42))
        : Promise.resolve()
    );

    const response = await post();

    expect(response.status).toBe(429);
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ namespace: "api:v3:workflow-test-request", allowedPerInterval: 30 }),
      "cm9zr52kh000508l8e3q7bw9j"
    );
    expect(mocks.workflowFindUnique).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  test("answers 400 for settings that can't be sent, without sending", async () => {
    mocks.loadSecrets.mockResolvedValue(new Map());

    const response = await post();

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Authorization");
    expect(mocks.send).not.toHaveBeenCalled();
  });

  test("answers 422 for an archived workflow", async () => {
    mocks.workflowFindUnique.mockResolvedValue({
      id: WORKFLOW_ID,
      workspaceId: WORKSPACE_ID,
      status: "archived",
      definition,
    });

    expect((await post()).status).toBe(422);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  // The checks run in order: write access, then archived, then the step. Each pair below would answer
  // differently if the two swapped.
  test("checks write access before saying the workflow is archived", async () => {
    mocks.workflowFindUnique.mockResolvedValue({
      id: WORKFLOW_ID,
      workspaceId: WORKSPACE_ID,
      status: "archived",
      definition,
    });
    mocks.requireV3WorkspaceAccess.mockResolvedValue(
      Response.json(
        { code: "forbidden" },
        { status: 403, headers: { "Content-Type": "application/problem+json" } }
      )
    );

    expect((await post()).status).toBe(403);
  });

  test("says the workflow is archived before looking for the step", async () => {
    mocks.workflowFindUnique.mockResolvedValue({
      id: WORKFLOW_ID,
      workspaceId: WORKSPACE_ID,
      status: "archived",
      definition,
    });

    expect((await post("nope")).status).toBe(422);
  });

  test("looks for the step before building the call", async () => {
    mocks.loadSecrets.mockResolvedValue(new Map());

    expect((await post("nope")).status).toBe(404);
  });

  test("a target that answers with an error is still a 200, and no answer saves no sample", async () => {
    mocks.send.mockResolvedValue({ response: null, error: "The request timed out after 10 s", attempts: 1 });

    const response = await post();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      response: null,
      error: "The request timed out after 10 s",
    });
    expect(mocks.sampleUpsert).not.toHaveBeenCalled();
  });
});
