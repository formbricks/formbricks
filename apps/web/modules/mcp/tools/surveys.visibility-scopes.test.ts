import {
  ABSOLUTE_MCP_AUDIT_URL,
  apiKeyAuth,
  authInfo,
  createToolServer,
  readOnlyOAuthAuthInfo,
  writeOnlyOAuthAuthInfo,
} from "./__mocks__/surveys-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { buildV3AuditLog, queueV3AuditLog } from "@/app/api/v3/lib/audit";
import {
  createdResponse,
  problemProjectionPending,
  problemVisibilityBlocked,
  successResponse,
} from "@/app/api/v3/lib/response";
import { generateV3Survey } from "@/app/api/v3/surveys/generate/operations";
import { importV3SurveyText } from "@/app/api/v3/surveys/import-text/operations";
import {
  archiveV3Survey,
  createV3SurveyResponseFromRawInput,
  editV3SurveyBlocksResponse,
  listV3Surveys,
  patchV3SurveyResponse,
  restoreV3Survey,
  setV3SurveyBlockOrderResponse,
  validateV3SurveyFromRawInput,
} from "@/app/api/v3/surveys/lib/operations";
import { listV3SurveyCollaboratorCandidates } from "@/app/api/v3/surveys/visibility/collaborator-candidates";
import { changeV3SurveyVisibility, getV3SurveyVisibility } from "@/app/api/v3/surveys/visibility/operations";
import { ZMcpSurveyVisibilityChangeOutput } from "./survey-output-schemas";

describe("registerSurveyTools", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(queueV3AuditLog).mockResolvedValue(undefined);
  });

  test("set_survey_visibility changes the value, queues a visibilityChanged audit and returns the result", async () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";
    const auditLog = { status: "failure" as const };
    const changed = {
      id: surveyId,
      visibility: "workspace",
      owner: { name: "Ada" },
      access: { canManageVisibility: true, via: "owner" },
      version: 2,
      pending: null,
      changedAt: "2026-11-24T10:00:00.000Z",
      changedBy: { type: "user", id: "user_1", name: "Ada" },
    };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(changeV3SurveyVisibility).mockResolvedValue(
      successResponse(changed, { requestId: "req_tool" })
    );

    const result = await tools
      .get("set_survey_visibility")!
      .handler({ surveyId, visibility: "workspace" }, { http: { authInfo } });

    expect(buildV3AuditLog).toHaveBeenCalledWith(
      apiKeyAuth,
      "visibilityChanged",
      "survey",
      ABSOLUTE_MCP_AUDIT_URL
    );
    expect(changeV3SurveyVisibility).toHaveBeenCalledWith({
      surveyId,
      body: { visibility: "workspace" },
      authentication: apiKeyAuth,
      requestId: "req_tool",
      instance: "/api/mcp",
      auditLog,
    });
    expect(auditLog.status).toBe("success");
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
    expect(result.structuredContent).toEqual({ data: changed, requestId: "req_tool" });
    expect(ZMcpSurveyVisibilityChangeOutput.safeParse(result.structuredContent).success).toBe(true);
  });

  test("set_survey_visibility relays the blocker list on a refused restriction", async () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";
    const blockers = [{ id: "clwh1234567890123456789012", name: "Zapier", type: "webhook" }];
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
    vi.mocked(changeV3SurveyVisibility).mockResolvedValue(
      problemVisibilityBlocked("req_conflict", blockers, "/api/mcp")
    );

    const result = await tools
      .get("set_survey_visibility")!
      .handler({ surveyId, visibility: "restricted" }, { http: { authInfo } });

    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({
      status: 409,
      code: "visibility_blocked_by_connections",
      details: { blockers },
    });
  });

  test("set_survey_visibility relays a pending projection as a stored change to retry", async () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
    vi.mocked(changeV3SurveyVisibility).mockResolvedValue(
      problemProjectionPending("req_pending", "/api/mcp")
    );

    const result = await tools
      .get("set_survey_visibility")!
      .handler({ surveyId, visibility: "workspace" }, { http: { authInfo } });

    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({ status: 503, code: "projection_pending" });
  });

  test("get_survey_visibility is reachable with a read-only OAuth scope", async () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";
    vi.mocked(getV3SurveyVisibility).mockResolvedValue(
      successResponse({ id: surveyId }, { requestId: "req_tool" })
    );

    const result = await tools
      .get("get_survey_visibility")!
      .handler({ surveyId }, { http: { authInfo: readOnlyOAuthAuthInfo } });

    expect(getV3SurveyVisibility).toHaveBeenCalled();
    expect(result.isError).toBeUndefined();
  });

  describe("list_survey_collaborator_candidates", () => {
    const surveyId = "clxx1234567890123456789012";
    const call = (input: Record<string, unknown>) =>
      createToolServer()
        .tools.get("list_survey_collaborator_candidates")!
        .handler({ surveyId, ...input }, { http: { authInfo: readOnlyOAuthAuthInfo } });

    test("searches with a read-only OAuth scope and passes the filter and the limit on", async () => {
      vi.mocked(listV3SurveyCollaboratorCandidates).mockResolvedValue(
        successResponse([], { requestId: "req_tool" })
      );

      const result = await call({ filter: { name: { contains: "ada" } }, limit: 5 });

      expect(result.isError).toBeUndefined();
      expect(listV3SurveyCollaboratorCandidates).toHaveBeenCalledWith(
        expect.objectContaining({ surveyId, query: expect.objectContaining({ limit: 5 }) })
      );
      expect(JSON.stringify(vi.mocked(listV3SurveyCollaboratorCandidates).mock.calls[0][0].query)).toContain(
        "ada"
      );
    });

    test("answers a limit out of range as a bad request, before the operation", async () => {
      const result = await call({ limit: 0 });

      expect(result.isError).toBe(true);
      expect(result.structuredContent.error).toMatchObject({ status: 400 });
      expect(listV3SurveyCollaboratorCandidates).not.toHaveBeenCalled();
    });
  });

  test("write tools return MCP errors for read-only OAuth scopes", async () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";
    // Every write tool covered by this file, so a new one registered under `surveys:read` by mistake
    // fails here. For an OAuth user who holds the write role, this scope is the only barrier.
    const cases: [string, Record<string, unknown>, unknown][] = [
      ["archive_survey", { surveyId }, archiveV3Survey],
      ["restore_survey", { surveyId }, restoreV3Survey],
      ["edit_survey_blocks", { surveyId, ops: [{ op: "remove", id: "blk_a" }] }, editV3SurveyBlocksResponse],
      ["set_survey_block_order", { surveyId, order: ["blk_a"] }, setV3SurveyBlockOrderResponse],
      ["set_survey_visibility", { surveyId, visibility: "workspace" }, changeV3SurveyVisibility],
      // Writes nothing, but spends AI budget on the caller's behalf: Surveys: Write, like the REST route.
      ["generate_survey", { workspaceId: surveyId, prompt: "A survey about onboarding" }, generateV3Survey],
      ["import_survey_text", { workspaceId: surveyId, text: "1. How was it?" }, importV3SurveyText],
    ];

    for (const [name, input, operation] of cases) {
      const result = await tools.get(name)!.handler(input, { http: { authInfo: readOnlyOAuthAuthInfo } });

      expect(operation, name).not.toHaveBeenCalled();
      expect(result.isError, name).toBe(true);
      expect(result.structuredContent.error, name).toMatchObject({
        status: 403,
        code: "forbidden",
        detail: expect.stringContaining("its OAuth token lacks the scope surveys:write."),
        requestId: "req_tool",
      });
    }

    // The refused visibility change is recorded: the tool's `audit` declaration is what makes the guard
    // write it (ENG-2872). Dropping the declaration leaves no event and fails here.
    expect(buildV3AuditLog).toHaveBeenCalledWith(
      readOnlyOAuthAuthInfo.extra.formbricksAuthentication,
      "visibilityChanged",
      "survey",
      expect.any(String)
    );
  });

  // Covers the MCP scope gate only — validateV3SurveyFromRawInput is mocked here, so this passed
  // even while the real v3 operation demanded readWrite and 403'd every read-scoped caller
  // (ENG-2179). The v3 gate itself is asserted in app/api/v3/surveys/lib/operations.validate.test.ts.
  test("validate_survey allows patch validations for read-only OAuth scopes", async () => {
    const { tools } = createToolServer();
    vi.mocked(validateV3SurveyFromRawInput).mockResolvedValue(
      successResponse({ valid: true, operation: "patch", invalid_params: [] }, { requestId: "req_tool" })
    );

    const result = await tools.get("validate_survey")!.handler(
      {
        operation: "patch",
        surveyId: "clxx1234567890123456789012",
        data: {
          name: "Updated survey",
        },
      },
      { http: { authInfo: readOnlyOAuthAuthInfo } }
    );

    expect(validateV3SurveyFromRawInput).toHaveBeenCalled();
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      data: { valid: true, operation: "patch", invalid_params: [] },
      requestId: "req_tool",
    });
  });

  test("read tools return MCP errors for OAuth tokens without read scope", async () => {
    const { tools } = createToolServer();

    const result = await tools.get("list_surveys")!.handler(
      {
        workspaceId: "clxx1234567890123456789012",
      },
      { http: { authInfo: writeOnlyOAuthAuthInfo } }
    );

    expect(listV3Surveys).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({
      status: 403,
      code: "forbidden",
      detail: expect.stringContaining("its OAuth token lacks the scope surveys:read."),
      requestId: "req_tool",
    });
  });

  /**
   * ENG-7508: a survey write answers with a handle by default. The full resource is what the editor
   * needs, not what an agent that just changed one name needs — `updatedAt` is the next call's
   * `expectedUpdatedAt`, and `warnings`/`visibility` are the two facts a write tells the caller about
   * itself that the projection must not swallow: dropping `warnings` hides that CSS was altered, and
   * dropping `visibility` hides that the survey landed restricted.
   */
  describe("concise survey writes (ENG-7508)", () => {
    const surveyId = "clxx1234567890123456789012";
    const workspaceId = "clws1234567890123456789012";
    const updatedAt = "2026-04-21T10:00:00.000Z";
    const warnings = [{ message: "Removed `position: fixed` from the light theme." }];
    const fullResource = {
      id: surveyId,
      workspaceId,
      name: "Survey",
      updatedAt,
      visibility: "restricted",
      blocks: [{ id: "blk_a" }, { id: "blk_b" }],
      endings: [],
    };
    const concise = {
      data: { id: surveyId, updatedAt, blockCount: 2, visibility: "restricted" },
      warnings,
      requestId: "req_tool",
    };
    const createInput = {
      workspaceId,
      name: "Survey",
      blocks: [{ id: "blk_a", name: "Main", elements: [] }],
    };

    test("create_survey is concise by default and never forwards response_format", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(createV3SurveyResponseFromRawInput).mockResolvedValue(
        createdResponse(fullResource, {
          requestId: "req_tool",
          location: `/api/v3/surveys/${surveyId}`,
          extensions: { warnings },
        })
      );

      const result = await tools.get("create_survey")!.handler(createInput, { http: { authInfo } });

      const forwarded = vi.mocked(createV3SurveyResponseFromRawInput).mock.calls[0][0].body;
      expect(forwarded).toEqual(createInput);
      expect(forwarded).not.toHaveProperty("response_format");
      expect(result.structuredContent).toEqual(concise);
    });

    test("create_survey returns the full resource with response_format: detailed", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(createV3SurveyResponseFromRawInput).mockResolvedValue(
        createdResponse(fullResource, {
          requestId: "req_tool",
          location: `/api/v3/surveys/${surveyId}`,
          extensions: { warnings },
        })
      );

      const result = await tools
        .get("create_survey")!
        .handler({ ...createInput, response_format: "detailed" }, { http: { authInfo } });

      // The projection switch is still not part of the survey document it sends to v3.
      expect(vi.mocked(createV3SurveyResponseFromRawInput).mock.calls[0][0].body).toEqual(createInput);
      expect(result.structuredContent).toEqual({ data: fullResource, warnings, requestId: "req_tool" });
    });

    test("patch_survey is concise by default and keeps warnings and visibility", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(patchV3SurveyResponse).mockResolvedValue(
        successResponse(fullResource, { requestId: "req_tool", extensions: { warnings } })
      );

      const result = await tools
        .get("patch_survey")!
        .handler({ surveyId, data: { name: "Renamed" } }, { http: { authInfo } });

      const forwarded = vi.mocked(patchV3SurveyResponse).mock.calls[0][0];
      expect(forwarded).toMatchObject({ surveyId, body: { name: "Renamed" } });
      expect(forwarded.body).not.toHaveProperty("response_format");
      expect(result.structuredContent).toEqual(concise);
    });

    test("patch_survey returns the full resource with response_format: detailed", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(patchV3SurveyResponse).mockResolvedValue(
        successResponse(fullResource, { requestId: "req_tool", extensions: { warnings } })
      );

      const result = await tools
        .get("patch_survey")!
        .handler(
          { surveyId, data: { name: "Renamed" }, response_format: "detailed" },
          { http: { authInfo } }
        );

      expect(vi.mocked(patchV3SurveyResponse).mock.calls[0][0].body).toEqual({ name: "Renamed" });
      expect(result.structuredContent).toEqual({ data: fullResource, warnings, requestId: "req_tool" });
    });

    test("returns the unprojected response instead of failing an already-committed write", async () => {
      const { tools } = createToolServer();
      const auditLog = { status: "failure" as const };
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
      // A 201 whose body is not JSON: the projection cannot parse it, which is the path under test.
      vi.mocked(createV3SurveyResponseFromRawInput).mockResolvedValue(
        new Response("not json", { status: 201 })
      );

      const result = await tools.get("create_survey")!.handler(createInput, { http: { authInfo } });

      // The survey exists by now, so its event must still be a success — not one caused to look failed by
      // the projection — and the caller must not get an error for a write that already landed.
      expect(auditLog.status).toBe("success");
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({ requestId: "req_tool" });
    });
  });
});
