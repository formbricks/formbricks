import {
  ABSOLUTE_MCP_AUDIT_URL,
  apiKeyAuth,
  authInfo,
  createToolServer,
  readOnlyOAuthAuthInfo,
} from "./__mocks__/surveys-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { buildV3AuditLog, queueV3AuditLog } from "@/app/api/v3/lib/audit";
import { problemConflict, successResponse } from "@/app/api/v3/lib/response";
import {
  createV3SurveyResponseFromRawInput,
  editV3SurveyBlocksResponse,
  listV3Surveys,
  patchV3SurveyResponse,
  restoreV3Survey,
  setV3SurveyBlockOrderResponse,
} from "@/app/api/v3/surveys/lib/operations";
import { getV3SurveyVisibility } from "@/app/api/v3/surveys/visibility/operations";
import { registerSurveyTools } from "./surveys";
import { type ToolCallEra, callToolOverHttp, errorText } from "./test-utils";

/**
 * ENG-2256, pinned against the real SDK. Every test in the other `surveys*.test.ts` files calls the registered handler
 * directly, which skips the SDK's `validateToolInput` — the exact reason a dropped argument was
 * invisible from our side of the boundary for as long as it was. This goes through a real `McpServer`
 * and a real `tools/call`.
 *
 * `list_surveys` rather than the ticket's `count_feedback_records`: that schema extends an
 * already-`.strict()` v3 filter schema and Zod 4's `.extend()` carries strictness over, so it would pass
 * with or without the `.strict()` this change adds. The survey schemas are plain `z.object`s, so here
 * the strictness is genuinely load-bearing and removing it fails this test.
 */
describe("tool arguments are validated by the SDK (ENG-2256)", () => {
  const callTool = (name: string, args: Record<string, unknown>, era?: ToolCallEra) =>
    callToolOverHttp({ registerTools: registerSurveyTools, authInfo, name, args, era });

  test.each(["modern", "legacy"] as const)(
    "rejects an undeclared argument instead of silently dropping it (%s era)",
    async (era) => {
      const outcome = await callTool(
        "list_surveys",
        { workspaceId: "clxx1234567890123456789012", statuses: ["draft"] },
        era
      );

      expect(outcome.result?.isError).toBe(true);
      expect(errorText(outcome)).toContain("statuses");
      // The point of the fix: the operation is never reached, so a filter the caller believed was
      // applied cannot come back as a wider result set reported as success.
      expect(listV3Surveys).not.toHaveBeenCalled();
    }
  );

  /**
   * The same failure one level down, which the first version of this change missed: `.strict()` on the
   * outer object says nothing about `filter` or its sub-objects. A misspelled nested key was dropped and
   * left `filter.status` as `{}` — an empty filter — so `list_surveys` returned every survey and reported
   * success, which is ENG-2256's exact failure mode reopened inside the object it claims to have fixed.
   * Raised in review on #8859.
   */
  test.each([
    ["filter.status.include", { filter: { status: { include: ["draft"] } } }, "include"],
    ["an unknown key on filter itself", { filter: { bogus: 1 } }, "bogus"],
  ])("rejects a misspelled nested filter key: %s", async (_label, extra, expected) => {
    const outcome = await callTool("list_surveys", {
      workspaceId: "clxx1234567890123456789012",
      ...extra,
    });

    expect(outcome.result?.isError).toBe(true);
    expect(errorText(outcome)).toContain(expected);
    expect(listV3Surveys).not.toHaveBeenCalled();
  });

  // archive_survey and set_survey_visibility take `confirm` (their confirmation gate); these two do not.
  test.each([
    ["get_survey_visibility", { surveyId: "clxx1234567890123456789012", visible: true }, "visible"],
    [
      "list_survey_collaborator_candidates",
      { surveyId: "clxx1234567890123456789012", search: "Ada" },
      "search",
    ],
    ["restore_survey", { surveyId: "clxx1234567890123456789012", confirm: true }, "confirm"],
  ])("%s rejects an undeclared argument instead of silently dropping it", async (name, args, expected) => {
    const outcome = await callTool(name, args);

    expect(outcome.result?.isError).toBe(true);
    expect(errorText(outcome)).toContain(expected);
    expect(getV3SurveyVisibility).not.toHaveBeenCalled();
    expect(restoreV3Survey).not.toHaveBeenCalled();
  });

  test("accepts the declared spelling and reaches the operation", async () => {
    vi.mocked(listV3Surveys).mockResolvedValue(
      new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    const outcome = await callTool("list_surveys", {
      workspaceId: "clxx1234567890123456789012",
      filter: { status: { in: ["draft"] } },
    });

    expect(outcome.result?.isError).toBeUndefined();
    expect(listV3Surveys).toHaveBeenCalled();
  });

  /**
   * ENG-7508 added `response_format` to `create_survey` and `patch_survey`. A misspelled one must fail
   * loudly rather than be dropped: a caller that asked for `detailed` would otherwise receive the
   * concise default and have no way to tell it was not the whole resource.
   */
  describe("the response_format argument", () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    test.each([
      [
        "create_survey",
        { workspaceId: "clxx1234567890123456789012", name: "Survey", blocks: [{ elements: [] }] },
      ],
      ["patch_survey", { surveyId: "clxx1234567890123456789012", data: { name: "Renamed" } }],
    ])("%s rejects a misspelled response_format", async (name, args) => {
      const outcome = await callTool(name, { ...args, responseFormats: "detailed" });

      expect(outcome.result?.isError).toBe(true);
      expect(errorText(outcome)).toContain("responseFormats");
      expect(createV3SurveyResponseFromRawInput).not.toHaveBeenCalled();
      expect(patchV3SurveyResponse).not.toHaveBeenCalled();
    });
  });

  describe("block editing tools (ENG-3069)", () => {
    const surveyId = "clxx1234567890123456789012";
    const fullResource = {
      id: surveyId,
      name: "Survey",
      updatedAt: "2026-04-21T10:00:00.000Z",
      blocks: [{ id: "blk_a" }, { id: "blk_b" }],
    };

    test("edit_survey_blocks forwards the ops body and queues a successful audit log", async () => {
      const { tools } = createToolServer();
      const auditLog = { status: "failure" as const };
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
      vi.mocked(editV3SurveyBlocksResponse).mockResolvedValue(
        successResponse(fullResource, { requestId: "req_tool" })
      );

      const result = await tools.get("edit_survey_blocks")!.handler(
        {
          surveyId,
          ops: [{ op: "remove", id: "blk_b" }],
          expectedUpdatedAt: "2026-04-21T10:00:00.000Z",
        },
        { http: { authInfo } }
      );

      expect(buildV3AuditLog).toHaveBeenCalledWith(apiKeyAuth, "updated", "survey", ABSOLUTE_MCP_AUDIT_URL);
      expect(editV3SurveyBlocksResponse).toHaveBeenCalledWith({
        surveyId,
        body: { ops: [{ op: "remove", id: "blk_b" }], expectedUpdatedAt: "2026-04-21T10:00:00.000Z" },
        authentication: apiKeyAuth,
        requestId: "req_tool",
        instance: "/api/mcp",
        auditLog,
        writeConfirmation: { confirmed: false },
      });
      expect(auditLog).toMatchObject({ status: "success" });
      expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
      expect(result.structuredContent).toEqual({
        data: {
          id: surveyId,
          updatedAt: "2026-04-21T10:00:00.000Z",
          blockCount: 2,
          applied: [{ op: "remove", id: "blk_b" }],
        },
        requestId: "req_tool",
      });
    });

    test("reports the generated id of an inserted block, so the agent can reference it", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(editV3SurveyBlocksResponse).mockResolvedValue(
        successResponse(fullResource, { requestId: "req_tool" })
      );

      const result = await tools
        .get("edit_survey_blocks")!
        .handler(
          { surveyId, ops: [{ op: "insert", block: { name: "No id" }, position: { type: "end" } }] },
          { http: { authInfo } }
        );

      expect(result.structuredContent.data).toHaveProperty("applied", [
        { op: "insert", id: "generated_block_id" },
      ]);
      // and the operation receives the same minted id, not a second one
      expect(vi.mocked(editV3SurveyBlocksResponse).mock.calls[0][0].body).toMatchObject({
        ops: [{ block: { id: "generated_block_id" } }],
      });
    });

    test("edit_survey_blocks returns the full resource when asked for detail", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(editV3SurveyBlocksResponse).mockResolvedValue(
        successResponse(fullResource, { requestId: "req_tool" })
      );

      const result = await tools
        .get("edit_survey_blocks")!
        .handler(
          { surveyId, ops: [{ op: "remove", id: "blk_b" }], response_format: "detailed" },
          { http: { authInfo } }
        );

      expect(result.structuredContent).toEqual({ data: fullResource, requestId: "req_tool" });
    });

    test("a 409 reaches the agent with both timestamps intact", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(editV3SurveyBlocksResponse).mockResolvedValue(
        problemConflict("req_conflict", "stale", "/api/mcp", {
          details: {
            expectedUpdatedAt: "2026-04-21T10:00:00.000Z",
            currentUpdatedAt: "2026-04-21T11:30:00.000Z",
          },
        })
      );

      const result = await tools
        .get("edit_survey_blocks")!
        .handler({ surveyId, ops: [{ op: "remove", id: "blk_b" }] }, { http: { authInfo } });

      expect(result.isError).toBe(true);
      expect(result.structuredContent.error).toMatchObject({
        status: 409,
        details: {
          expectedUpdatedAt: "2026-04-21T10:00:00.000Z",
          currentUpdatedAt: "2026-04-21T11:30:00.000Z",
        },
      });
    });

    test("set_survey_block_order forwards the order and echoes it back concisely", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(setV3SurveyBlockOrderResponse).mockResolvedValue(
        successResponse(fullResource, { requestId: "req_tool" })
      );

      const result = await tools
        .get("set_survey_block_order")!
        .handler({ surveyId, order: ["blk_b", "blk_a"] }, { http: { authInfo } });

      expect(setV3SurveyBlockOrderResponse).toHaveBeenCalledWith(
        expect.objectContaining({ surveyId, body: { order: ["blk_b", "blk_a"] } })
      );
      expect(result.structuredContent).toEqual({
        data: {
          id: surveyId,
          updatedAt: "2026-04-21T10:00:00.000Z",
          blockCount: 2,
          order: ["blk_b", "blk_a"],
        },
        requestId: "req_tool",
      });
    });

    test.each(["edit_survey_blocks", "set_survey_block_order"])(
      "%s is denied to a read-only OAuth token",
      async (toolName) => {
        const { tools } = createToolServer();
        const input =
          toolName === "edit_survey_blocks"
            ? { surveyId, ops: [{ op: "remove", id: "blk_b" }] }
            : { surveyId, order: ["blk_a"] };

        const result = await tools
          .get(toolName)!
          .handler(input, { http: { authInfo: readOnlyOAuthAuthInfo } });

        expect(result.isError).toBe(true);
        expect(editV3SurveyBlocksResponse).not.toHaveBeenCalled();
        expect(setV3SurveyBlockOrderResponse).not.toHaveBeenCalled();
      }
    );
  });
});
