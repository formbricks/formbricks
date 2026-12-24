import {
  ABSOLUTE_MCP_AUDIT_URL,
  apiKeyAuth,
  authInfo,
  createToolServer,
  readOnlyOAuthAuthInfo,
} from "./__mocks__/surveys-setup";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { buildV3AuditLog, queueV3AuditLog, skipV3AuditLog } from "@/app/api/v3/lib/audit";
import { applyV3OperationRateLimit } from "@/app/api/v3/lib/operation-rate-limit";
import { problemForbidden, problemTooManyRequests, successResponse } from "@/app/api/v3/lib/response";
import { archiveV3Survey } from "@/app/api/v3/surveys/lib/operations";
import { describeRequestedCollaborators } from "@/app/api/v3/surveys/visibility/collaborator-labels";
import { changeV3SurveyVisibility, getV3SurveyVisibility } from "@/app/api/v3/surveys/visibility/operations";
import { ZMcpSurveyVisibilityStateOutput } from "./survey-output-schemas";
import { elicitingOAuthContext } from "./test-utils";

describe("registerSurveyTools", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(queueV3AuditLog).mockResolvedValue(undefined);
  });

  // Archiving pauses a live survey and starts the purge clock, so text the user did not write must not be
  // able to trigger it: a client that can show a prompt is asked, whatever the model passes (finding 07).
  test("archive_survey asks a client that can show a prompt, whatever the model passes", async () => {
    const { tools } = createToolServer();

    for (const input of [
      { surveyId: "clxx1234567890123456789012" },
      { surveyId: "clxx1234567890123456789012", confirm: true },
    ]) {
      const result = (await tools
        .get("archive_survey")!
        .handler(input, elicitingOAuthContext(authInfo))) as Record<string, unknown>;
      expect(result.resultType).toBe("input_required");
    }
    expect(archiveV3Survey).not.toHaveBeenCalled();
  });

  test("an API key archiving without confirm is asked, and nothing is archived", async () => {
    const { tools } = createToolServer();

    const result = await tools
      .get("archive_survey")!
      .handler({ surveyId: "clxx1234567890123456789012" }, { http: { authInfo } });

    expect(result).toMatchObject({ resultType: "input_required" });
    expect(archiveV3Survey).not.toHaveBeenCalled();
  });

  test("a declined archive says nothing was archived, and is not reported as success", async () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";
    const context = elicitingOAuthContext(authInfo);

    const result = await tools.get("archive_survey")!.handler(
      { surveyId },
      {
        ...context,
        mcpReq: {
          ...context.mcpReq,
          inputResponses: { confirm: { action: "decline" } },
          requestState: () => ({ tool: "archive_survey", resourceId: surveyId }),
        },
      }
    );

    expect(archiveV3Survey).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.structuredContent)).toContain(
      "Archiving was not confirmed, so nothing was archived."
    );
  });

  // The sealed state names the tool and the survey, so an agreement given for one cannot archive another,
  // and an accepted set_survey_visibility prompt cannot archive the same survey.
  describe("archive_survey sealed confirmation", () => {
    const surveyId = "clxx1234567890123456789012";
    const answered = (state: { tool: string; resourceId: string }) => {
      const context = elicitingOAuthContext(authInfo);
      return {
        ...context,
        mcpReq: {
          ...context.mcpReq,
          inputResponses: { confirm: { action: "accept", content: { confirm: true } } },
          requestState: () => state,
        },
      };
    };

    test("archives once the user accepts the prompt for this survey", async () => {
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(archiveV3Survey).mockResolvedValue(
        successResponse(
          { id: surveyId, status: "paused", archivedAt: "2026-11-23T10:00:00.000Z" },
          { requestId: "req_tool" }
        )
      );

      const result = await createToolServer()
        .tools.get("archive_survey")!
        .handler({ surveyId }, answered({ tool: "archive_survey", resourceId: surveyId }));

      expect(result.isError).toBeFalsy();
      expect(archiveV3Survey).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ surveyId }));
    });

    test.each([
      ["another tool", { tool: "set_survey_visibility", resourceId: surveyId }],
      ["another survey", { tool: "archive_survey", resourceId: "clyy1234567890123456789012" }],
    ])("refuses an agreement sealed for %s", async (_label, state) => {
      const result = await createToolServer()
        .tools.get("archive_survey")!
        .handler({ surveyId }, answered(state));

      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.structuredContent)).toContain(
        "The confirmation did not match this request, so nothing was archived."
      );
      expect(archiveV3Survey).not.toHaveBeenCalled();
    });
  });

  // The REST route charges the visibility budget in its wrapper, which an MCP call never passes.
  describe("set_survey_visibility rate limit", () => {
    const surveyId = "clxx1234567890123456789012";
    const userAuthInfo = { ...readOnlyOAuthAuthInfo, scopes: ["surveys:read", "surveys:write"] };

    test("charges the visibility budget to the user once, then changes it", async () => {
      vi.mocked(changeV3SurveyVisibility).mockResolvedValue(
        successResponse({ id: surveyId, visibility: "restricted" }, { requestId: "req_tool" })
      );

      await createToolServer()
        .tools.get("set_survey_visibility")!
        .handler({ surveyId, visibility: "restricted" }, { http: { authInfo: userAuthInfo } });

      expect(applyV3OperationRateLimit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          config: expect.objectContaining({ namespace: "api:v3:surveys:visibility", allowedPerInterval: 10 }),
          authentication: expect.objectContaining({ user: expect.objectContaining({ id: "user_1" }) }),
          instance: "/api/mcp",
        })
      );
      expect(changeV3SurveyVisibility).toHaveBeenCalledTimes(1);
    });

    test("answers the 429 without changing anything, and does not audit it", async () => {
      const auditLog = { status: "failure" as const };
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
      vi.mocked(applyV3OperationRateLimit).mockResolvedValueOnce(
        problemTooManyRequests("req_tool", "Too many visibility changes", 30, "/api/mcp")
      );

      const result = await createToolServer()
        .tools.get("set_survey_visibility")!
        .handler({ surveyId, visibility: "restricted" }, { http: { authInfo: userAuthInfo } });

      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.structuredContent)).toContain("429");
      expect(changeV3SurveyVisibility).not.toHaveBeenCalled();
      expect(skipV3AuditLog).toHaveBeenCalledWith(auditLog);
    });
  });

  describe("set_survey_visibility sharing confirmation", () => {
    const surveyId = "clxx1234567890123456789012";
    const userAuthInfo = { ...readOnlyOAuthAuthInfo, scopes: ["surveys:read", "surveys:write"] };
    const answered = (state: { tool: string; resourceId: string }) => {
      const context = elicitingOAuthContext(userAuthInfo);
      return {
        ...context,
        mcpReq: {
          ...context.mcpReq,
          inputResponses: { confirm: { action: "accept", content: { confirm: true } } },
          requestState: () => state,
        },
      };
    };

    beforeEach(() => {
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(changeV3SurveyVisibility).mockResolvedValue(
        successResponse({ id: surveyId, visibility: "workspace" }, { requestId: "req_tool" })
      );
    });

    test("shares once the user accepts the prompt for this survey", async () => {
      const result = await createToolServer()
        .tools.get("set_survey_visibility")!
        .handler(
          { surveyId, visibility: "workspace" },
          answered({ tool: "set_survey_visibility", resourceId: `${surveyId}->workspace` })
        );

      expect(result.isError).toBeFalsy();
      expect(changeV3SurveyVisibility).toHaveBeenCalledTimes(1);
    });

    test.each([
      ["another tool", { tool: "archive_survey", resourceId: surveyId }],
      [
        "another survey",
        { tool: "set_survey_visibility", resourceId: "clyy1234567890123456789012->workspace" },
      ],
    ])("refuses an agreement sealed for %s", async (_label, state) => {
      const result = await createToolServer()
        .tools.get("set_survey_visibility")!
        .handler({ surveyId, visibility: "workspace" }, answered(state));

      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.structuredContent)).toContain("the survey's visibility did not change");
      expect(changeV3SurveyVisibility).not.toHaveBeenCalled();
    });

    describe("with collaborators", () => {
      const writer = { type: "user", id: "clus1234567890123456789012", permission: "write" };
      const team = { type: "team", id: "cltm1234567890123456789012", permission: "read" };
      const input = { surveyId, visibility: "restricted", collaborators: [writer, team], expectedVersion: 4 };
      beforeEach(() => {
        vi.mocked(describeRequestedCollaborators).mockResolvedValue({
          response: null,
          entries: ['user "Ada" "ada@example.com"', 'team "Lending"'],
        });
      });
      const ask = async (args: unknown) => {
        const result = await createToolServer()
          .tools.get("set_survey_visibility")!
          .handler(args, elicitingOAuthContext(userAuthInfo));
        return result as unknown as {
          inputRequests: { confirm: { params: { message: string } } };
          resultType: string;
        };
      };

      test("asks before sharing a restricted survey, naming who every collaborator is", async () => {
        const result = await ask(input);

        expect(result.resultType).toBe("input_required");
        expect(result.inputRequests.confirm.params.message).toBe(
          `Share survey ${surveyId} and its responses with these collaborators: user "Ada" "ada@example.com", team "Lending"?`
        );
        expect(changeV3SurveyVisibility).not.toHaveBeenCalled();
      });

      test("passes the list and the version on once the user agreed to exactly this list", async () => {
        const sealed = async (collaborators: unknown[]) => {
          const entries = collaborators
            .map((entry) => entry as typeof writer)
            .map(({ type, id, permission }) => `${type} ${id} (${permission})`);
          const digest = createHash("sha256").update(entries.join("\u0000")).digest("hex");
          return createToolServer()
            .tools.get("set_survey_visibility")!
            .handler(
              input,
              answered({ tool: "set_survey_visibility", resourceId: `${surveyId}->restricted:${digest}` })
            );
        };

        expect((await sealed([writer])).isError).toBe(true);
        expect((await sealed([{ ...writer, permission: "read" }, team])).isError).toBe(true);
        expect(changeV3SurveyVisibility).not.toHaveBeenCalled();

        expect((await sealed([writer, team])).isError).toBeFalsy();
        expect(changeV3SurveyVisibility).toHaveBeenCalledWith(
          expect.objectContaining({
            body: { visibility: "restricted", collaborators: [writer, team], expectedVersion: 4 },
          })
        );
      });

      test("someone who may not share the survey is refused instead of asked", async () => {
        vi.mocked(describeRequestedCollaborators).mockResolvedValue({
          response: problemForbidden("req_tool", "You are not authorized to access this resource"),
        });

        const result = (await createToolServer()
          .tools.get("set_survey_visibility")!
          .handler(input, elicitingOAuthContext(userAuthInfo))) as Record<string, unknown>;

        expect(result.isError).toBe(true);
        expect(result.resultType).not.toBe("input_required");
        expect(changeV3SurveyVisibility).not.toHaveBeenCalled();
      });

      test("removing everyone shares nothing, so it doesn't ask", async () => {
        await createToolServer()
          .tools.get("set_survey_visibility")!
          .handler({ ...input, collaborators: [] }, elicitingOAuthContext(userAuthInfo));

        expect(changeV3SurveyVisibility).toHaveBeenCalledTimes(1);
      });
    });

    test("an API key is never prompted: the operation answers it directly", async () => {
      await createToolServer()
        .tools.get("set_survey_visibility")!
        .handler({ surveyId, visibility: "workspace" }, { http: { authInfo } });

      expect(changeV3SurveyVisibility).toHaveBeenCalledTimes(1);
    });
  });

  // Sharing exposes the responses to the whole workspace, which a later restriction cannot take back.
  test("set_survey_visibility asks before sharing with the workspace, but not before restricting", async () => {
    const { tools } = createToolServer();
    // A signed-in user: an API key never reaches the prompt, since the operation refuses it anyway.
    const userAuthInfo = { ...readOnlyOAuthAuthInfo, scopes: ["surveys:read", "surveys:write"] };
    const surveyId = "clxx1234567890123456789012";
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
    vi.mocked(changeV3SurveyVisibility).mockResolvedValue(
      successResponse({ id: surveyId, visibility: "restricted" }, { requestId: "req_tool" })
    );

    for (const input of [
      { surveyId, visibility: "workspace" },
      { surveyId, visibility: "workspace", confirm: true },
    ]) {
      const result = (await tools
        .get("set_survey_visibility")!
        .handler(input, elicitingOAuthContext(userAuthInfo))) as Record<string, unknown>;
      expect(result.resultType).toBe("input_required");
    }
    expect(changeV3SurveyVisibility).not.toHaveBeenCalled();

    const restricted = await tools
      .get("set_survey_visibility")!
      .handler({ surveyId, visibility: "restricted" }, elicitingOAuthContext(userAuthInfo));
    expect(restricted.isError).toBeFalsy();
    expect(changeV3SurveyVisibility).toHaveBeenCalledTimes(1);
  });

  test("a refused archive is audited as a failed archived event", async () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";
    const auditLog = { status: "failure" as const };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);

    const result = await tools
      .get("archive_survey")!
      .handler({ surveyId }, { http: { authInfo: readOnlyOAuthAuthInfo } });

    expect(result.isError).toBe(true);
    expect(buildV3AuditLog).toHaveBeenCalledWith(
      expect.anything(),
      "archived",
      "survey",
      ABSOLUTE_MCP_AUDIT_URL
    );
    expect(auditLog).toMatchObject({ eventId: "req_tool", targetId: surveyId });
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
    expect(archiveV3Survey).not.toHaveBeenCalled();
  });

  test("archive_survey preserves forbidden errors without leaking resource existence", async () => {
    const { tools } = createToolServer();
    const auditLog = { status: "failure" as const };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(archiveV3Survey).mockResolvedValue(
      problemForbidden("req_forbidden", "You are not authorized to access this resource", "/api/mcp")
    );

    // An API key cannot be asked, so its `confirm` stands in for the user (see the gate tests above).
    const result = await tools.get("archive_survey")!.handler(
      {
        surveyId: "clxx1234567890123456789012",
        confirm: true,
      },
      { http: { authInfo } }
    );

    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({
      status: 403,
      code: "forbidden",
      detail: "You are not authorized to access this resource",
      requestId: "req_forbidden",
    });
    expect(auditLog).toMatchObject({
      status: "failure",
      eventId: "req_tool",
    });
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
  });

  test("get_survey_visibility reads the state without auditing and returns it", async () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";
    const state = {
      id: surveyId,
      visibility: "workspace",
      owner: { name: "Ada" },
      access: { canManageVisibility: true, via: "owner" },
      callerIsOwner: true,
      collaborators: [
        {
          type: "team",
          id: "cltm1234567890123456789012",
          name: "Research",
          memberCount: 3,
          workspaceAccess: "read",
          permission: "write",
          effectivePermission: "read",
        },
      ],
      blockers: [],
      impact: { memberCount: 2, responseCount: 5 },
      pending: null,
      version: 1,
      allowedTargets: ["restricted"],
    };
    vi.mocked(getV3SurveyVisibility).mockResolvedValue(successResponse(state, { requestId: "req_tool" }));

    const result = await tools.get("get_survey_visibility")!.handler({ surveyId }, { http: { authInfo } });

    expect(getV3SurveyVisibility).toHaveBeenCalledWith({
      surveyId,
      authentication: apiKeyAuth,
      requestId: "req_tool",
      instance: "/api/mcp",
    });
    expect(buildV3AuditLog).not.toHaveBeenCalled();
    expect(result.structuredContent).toEqual({ data: state, requestId: "req_tool" });
    expect(ZMcpSurveyVisibilityStateOutput.safeParse(result.structuredContent).success).toBe(true);
  });
});
