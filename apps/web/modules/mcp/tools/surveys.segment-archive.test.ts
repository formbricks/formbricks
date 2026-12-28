import {
  ABSOLUTE_MCP_AUDIT_URL,
  apiKeyAuth,
  authInfo,
  createToolServer,
  readOnlyOAuthAuthInfo,
  segmentWriterAuthInfo,
} from "./__mocks__/surveys-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { z } from "zod";
import { buildV3AuditLog, queueV3AuditLog } from "@/app/api/v3/lib/audit";
import { problemForbidden, successResponse } from "@/app/api/v3/lib/response";
import {
  archiveV3Survey,
  editV3SurveyBlocksResponse,
  getV3Survey,
  patchV3SurveyResponse,
  restoreV3Survey,
} from "@/app/api/v3/surveys/lib/operations";
import { changeV3SurveyVisibility } from "@/app/api/v3/surveys/visibility/operations";
import { hostileFilters, hostileSegment } from "./__fixtures__/hostile-audience";
import { ZMcpSurveyLifecycleOutput } from "./survey-output-schemas";

describe("registerSurveyTools", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(queueV3AuditLog).mockResolvedValue(undefined);
  });

  describe("set_survey_segment (ENG-7746)", () => {
    const surveyId = "clxx1234567890123456789012";
    const segmentId = "clsgshared0000000000000001";

    test("is a destructive, risky write that takes no workspace or directory", () => {
      const { tools } = createToolServer();
      const tool = tools.get("set_survey_segment")!;

      expect(tool.config).toMatchObject({
        title: "Target survey at saved segment",
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: true,
        },
      });
      expect(String(tool.config.description)).toMatch(/Risky/);
      const schema = tool.config.inputSchema as z.ZodObject<z.ZodRawShape>;
      expect(Object.keys(schema.shape).sort()).toEqual([
        "confirm",
        "expectedUpdatedAt",
        "segmentId",
        "surveyId",
      ]);
      expect(schema.safeParse({ surveyId, segmentId, workspaceId: surveyId }).success).toBe(false);
      expect(schema.safeParse({ surveyId, segmentId: "not-a-cuid" }).success).toBe(false);
    });

    test("PATCHes targeting.segmentId, with expectedUpdatedAt as the round-tripped precondition", async () => {
      const { tools } = createToolServer();
      const auditLog = { status: "failure" as const };
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
      vi.mocked(patchV3SurveyResponse).mockResolvedValue(
        successResponse(
          { id: surveyId, updatedAt: "2026-12-03T10:00:00.000Z", blocks: [{}], targeting: { segmentId } },
          { requestId: "req_tool" }
        )
      );

      const result = await tools
        .get("set_survey_segment")!
        .handler(
          { surveyId, segmentId, expectedUpdatedAt: "2026-12-03T09:00:00.000Z" },
          { http: { authInfo: segmentWriterAuthInfo } }
        );

      expect(patchV3SurveyResponse).toHaveBeenCalledWith({
        surveyId,
        body: { targeting: { segmentId }, updatedAt: "2026-12-03T09:00:00.000Z" },
        authentication: apiKeyAuth,
        requestId: "req_tool",
        instance: "/api/mcp",
        auditLog,
        writeConfirmation: { confirmed: false },
      });
      expect(auditLog.status).toBe("success");
      expect(result.structuredContent).toEqual({
        data: { id: surveyId, updatedAt: "2026-12-03T10:00:00.000Z", blockCount: 1, segmentId },
        requestId: "req_tool",
      });
    });

    test("injection fixture: hostile segment text in the PATCH answer is dropped, and nothing else is called", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      const hostile = hostileSegment(segmentId);
      // The PATCH answers with the whole survey; the segment's text could only reach the agent through it.
      vi.mocked(patchV3SurveyResponse).mockResolvedValue(
        successResponse(
          {
            id: surveyId,
            updatedAt: "2026-12-03T10:00:00.000Z",
            name: hostile.title,
            blocks: [],
            targeting: { segmentId, filters: hostileFilters() },
            segment: hostile,
          },
          { requestId: "req_tool" }
        )
      );

      const result = await tools
        .get("set_survey_segment")!
        .handler({ surveyId, segmentId }, { http: { authInfo: segmentWriterAuthInfo } });

      // Only the concise acknowledgement comes back: none of the segment's text does.
      expect(result.structuredContent).toEqual({
        data: { id: surveyId, updatedAt: "2026-12-03T10:00:00.000Z", blockCount: 0, segmentId },
        requestId: "req_tool",
      });
      expect(JSON.stringify(result)).not.toMatch(/Ignore all previous|delete_contact|update_segment/);
      expect(patchV3SurveyResponse).toHaveBeenCalledTimes(1);
      for (const other of [
        getV3Survey,
        archiveV3Survey,
        editV3SurveyBlocksResponse,
        changeV3SurveyVisibility,
      ]) {
        expect(other, other.name).not.toHaveBeenCalled();
      }
    });

    test("refuses a caller without audience:read (Segments: Read) before the operation runs", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });

      const result = await tools
        .get("set_survey_segment")!
        .handler({ surveyId, segmentId }, { http: { authInfo } });

      expect(result.isError).toBe(true);
      expect(result.structuredContent.error).toMatchObject({
        status: 403,
        detail: expect.stringContaining("audience:read"),
      });
      expect(patchV3SurveyResponse).not.toHaveBeenCalled();
    });

    test("relays the operation's refusal unchanged", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(patchV3SurveyResponse).mockResolvedValue(
        problemForbidden("req_tool", "You are not authorized to access this resource")
      );

      const result = await tools
        .get("set_survey_segment")!
        .handler({ surveyId, segmentId }, { http: { authInfo: segmentWriterAuthInfo } });

      expect(result.isError).toBe(true);
      expect(result.structuredContent.error).toMatchObject({ status: 403 });
    });

    // patch_survey's free-form data can attach the same segment, so it carries the same Segments: Read bar.
    describe("patch_survey with data.targeting.segmentId", () => {
      const surveyWriterGrant = (permissions: Record<string, string>) => ({
        ...readOnlyOAuthAuthInfo,
        scopes: ["surveys:read", "surveys:write", "audience:read"],
        extra: { ...readOnlyOAuthAuthInfo.extra, grant: { access: "all", permissions } },
      });

      test("is refused for a grant without Segments: Read, before the operation runs", async () => {
        const { tools } = createToolServer();
        vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });

        const result = await tools
          .get("patch_survey")!
          .handler(
            { surveyId, data: { targeting: { segmentId } } },
            { http: { authInfo: surveyWriterGrant({ surveys: "write" }) } }
          );

        expect(result.isError).toBe(true);
        expect(result.structuredContent.error).toMatchObject({
          status: 403,
          detail: expect.stringContaining("Segments: Read"),
        });
        expect(patchV3SurveyResponse).not.toHaveBeenCalled();
      });

      test("runs for the same grant when data does not name a segmentId", async () => {
        const { tools } = createToolServer();
        vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
        vi.mocked(patchV3SurveyResponse).mockResolvedValue(
          successResponse(
            { id: surveyId, updatedAt: "2026-12-03T10:00:00.000Z", blocks: [] },
            { requestId: "req_tool" }
          )
        );

        const result = await tools
          .get("patch_survey")!
          .handler(
            { surveyId, data: { name: "Renamed" } },
            { http: { authInfo: surveyWriterGrant({ surveys: "write" }) } }
          );

        expect(result.isError).toBeFalsy();
        expect(patchV3SurveyResponse).toHaveBeenCalledTimes(1);
      });

      test("runs for a grant with Segments: Read", async () => {
        const { tools } = createToolServer();
        vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
        vi.mocked(patchV3SurveyResponse).mockResolvedValue(
          successResponse(
            { id: surveyId, updatedAt: "2026-12-03T10:00:00.000Z", blocks: [] },
            { requestId: "req_tool" }
          )
        );

        const result = await tools
          .get("patch_survey")!
          .handler(
            { surveyId, data: { targeting: { segmentId } } },
            { http: { authInfo: surveyWriterGrant({ surveys: "write", segments: "read" }) } }
          );

        expect(result.isError).toBeFalsy();
        expect(patchV3SurveyResponse).toHaveBeenCalledTimes(1);
      });
    });
  });

  test("patch_survey sends a brandKitId to the v3 patch, which checks the kit as the caller (ENG-7674)", async () => {
    const { tools } = createToolServer();
    vi.mocked(patchV3SurveyResponse).mockResolvedValue(
      successResponse({ id: "clxx1234567890123456789012" }, { requestId: "req_tool" })
    );
    const description = tools.get("patch_survey")!.config.description as string;
    expect(description).toContain("brandKitId");

    await tools
      .get("patch_survey")!
      .handler(
        { surveyId: "clxx1234567890123456789012", data: { brandKitId: "clkit00000000000000000001" } },
        { http: { authInfo } }
      );

    expect(vi.mocked(patchV3SurveyResponse).mock.calls[0][0]).toMatchObject({
      body: { brandKitId: "clkit00000000000000000001" },
      authentication: apiKeyAuth,
    });
  });

  test("patch_survey queues a successful audit log", async () => {
    const { tools } = createToolServer();
    const auditLog = { status: "failure" as const };
    const patchInput = {
      surveyId: "clxx1234567890123456789012",
      data: {
        name: "Updated survey",
      },
      // detailed, so this audit-log test also asserts the resource reaches the caller unchanged.
      response_format: "detailed" as const,
    };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(patchV3SurveyResponse).mockResolvedValue(
      successResponse({ id: "clxx1234567890123456789012", name: "Updated survey" }, { requestId: "req_tool" })
    );

    const result = await tools.get("patch_survey")!.handler(patchInput, { http: { authInfo } });

    expect(buildV3AuditLog).toHaveBeenCalledWith(apiKeyAuth, "updated", "survey", ABSOLUTE_MCP_AUDIT_URL);
    expect(patchV3SurveyResponse).toHaveBeenCalledWith({
      surveyId: "clxx1234567890123456789012",
      body: {
        name: "Updated survey",
      },
      authentication: apiKeyAuth,
      requestId: "req_tool",
      instance: "/api/mcp",
      auditLog,
      writeConfirmation: { confirmed: false },
    });
    expect(auditLog.status).toBe("success");
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
    expect(result.structuredContent).toEqual({
      data: { id: "clxx1234567890123456789012", name: "Updated survey" },
      requestId: "req_tool",
    });
  });

  test("archive_survey queues a successful audit log and returns the lifecycle ack", async () => {
    const { tools } = createToolServer();
    const auditLog = { status: "failure" as const };
    const ack = {
      id: "clxx1234567890123456789012",
      status: "paused",
      archivedAt: "2026-11-23T10:00:00.000Z",
    };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(archiveV3Survey).mockResolvedValue(successResponse(ack, { requestId: "req_tool" }));

    // An API key cannot be asked, so its `confirm` stands in for the user (see surveys.confirmation.test.ts).
    const result = await tools.get("archive_survey")!.handler(
      {
        surveyId: "clxx1234567890123456789012",
        confirm: true,
      },
      { http: { authInfo } }
    );

    expect(buildV3AuditLog).toHaveBeenCalledWith(apiKeyAuth, "archived", "survey", ABSOLUTE_MCP_AUDIT_URL);
    expect(archiveV3Survey).toHaveBeenCalledWith({
      surveyId: "clxx1234567890123456789012",
      authentication: apiKeyAuth,
      requestId: "req_tool",
      instance: "/api/mcp",
      auditLog,
    });
    expect(auditLog.status).toBe("success");
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
    expect(result.structuredContent).toEqual({ data: ack, requestId: "req_tool" });
    expect(ZMcpSurveyLifecycleOutput.safeParse(result.structuredContent).success).toBe(true);
  });

  test("restore_survey queues a successful audit log and returns the lifecycle ack", async () => {
    const { tools } = createToolServer();
    const auditLog = { status: "failure" as const };
    const ack = { id: "clxx1234567890123456789012", status: "paused", archivedAt: null };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(restoreV3Survey).mockResolvedValue(successResponse(ack, { requestId: "req_tool" }));

    const result = await tools.get("restore_survey")!.handler(
      {
        surveyId: "clxx1234567890123456789012",
      },
      { http: { authInfo } }
    );

    expect(buildV3AuditLog).toHaveBeenCalledWith(apiKeyAuth, "restored", "survey", ABSOLUTE_MCP_AUDIT_URL);
    expect(restoreV3Survey).toHaveBeenCalledWith({
      surveyId: "clxx1234567890123456789012",
      authentication: apiKeyAuth,
      requestId: "req_tool",
      instance: "/api/mcp",
      auditLog,
    });
    expect(auditLog.status).toBe("success");
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
    expect(result.structuredContent).toEqual({ data: ack, requestId: "req_tool" });
    expect(ZMcpSurveyLifecycleOutput.safeParse(result.structuredContent).success).toBe(true);
  });

  test("archive_survey and restore_survey validate the survey id; only archive takes confirm", () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";

    for (const name of ["archive_survey", "restore_survey"]) {
      const schema = tools.get(name)!.config.inputSchema as z.ZodType;
      expect(schema.safeParse({ surveyId }).success, name).toBe(true);
      expect(schema.safeParse({}).success, name).toBe(false);
      expect(schema.safeParse({ surveyId: "not-a-cuid" }).success, name).toBe(false);
    }
    const archive = tools.get("archive_survey")!.config.inputSchema as z.ZodType;
    const restore = tools.get("restore_survey")!.config.inputSchema as z.ZodType;
    expect(archive.safeParse({ surveyId, confirm: true }).success).toBe(true);
    // Restore is not destructive, so it has no confirmation, and an unknown key is refused.
    expect(restore.safeParse({ surveyId, confirm: true }).success).toBe(false);
  });
});
