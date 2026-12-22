import {
  ABSOLUTE_MCP_AUDIT_URL,
  RUN_ID,
  WORKFLOW_ID,
  WORKSPACE_ID,
  apiKeyAuth,
  authInfo,
  createToolServer,
  readOnlyAuthInfo,
  runsOnlyGrantAuthInfo,
  sessionAuthInfo,
} from "./__mocks__/workflows-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { buildV3AuditLog, queueV3AuditLog } from "@/app/api/v3/lib/audit";
import {
  createdResponse,
  problemForbidden,
  successListResponse,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { buildWorkflowApiContext, workflowsHandlers } from "@/app/api/v3/workflows/lib/context";
import { buildListWorkflowRunsSearchParams, buildListWorkflowsSearchParams } from "./workflows";

describe("buildListWorkflowsSearchParams", () => {
  test("applies defensive defaults", () => {
    const params = buildListWorkflowsSearchParams({
      workspaceId: WORKSPACE_ID,
    } as unknown as Parameters<typeof buildListWorkflowsSearchParams>[0]);

    expect(params.get("workspaceId")).toBe(WORKSPACE_ID);
    expect(params.get("limit")).toBe("20");
  });

  test("maps structured MCP filters to v3 query parameters", () => {
    const params = buildListWorkflowsSearchParams({
      workspaceId: WORKSPACE_ID,
      limit: 50,
      cursor: "cursor_1",
      sortBy: "name",
      filter: { name: { contains: "Onboarding" }, status: { in: ["draft", "disabled"] } },
    });

    expect(params.get("limit")).toBe("50");
    expect(params.get("cursor")).toBe("cursor_1");
    expect(params.get("sortBy")).toBe("name");
    expect(params.get("filter[name][contains]")).toBe("Onboarding");
    expect(params.getAll("filter[status][in]")).toEqual(["draft", "disabled"]);
  });
});

describe("buildListWorkflowRunsSearchParams", () => {
  test("maps run filters including isDryRun to v3 query parameters", () => {
    const params = buildListWorkflowRunsSearchParams({
      workspaceId: WORKSPACE_ID,
      limit: 20,
      workflowId: WORKFLOW_ID,
      responseId: "resp234567890123456789012a",
      filter: { status: { in: ["completed"] }, isDryRun: false },
    });

    expect(params.get("workflowId")).toBe(WORKFLOW_ID);
    expect(params.get("responseId")).toBe("resp234567890123456789012a");
    expect(params.getAll("filter[status][in]")).toEqual(["completed"]);
    expect(params.get("filter[isDryRun][eq]")).toBe("false");
  });
});

describe("registerWorkflowTools", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(buildWorkflowApiContext).mockReturnValue({ __ctx: true } as unknown as ReturnType<
      typeof buildWorkflowApiContext
    >);
    vi.mocked(queueV3AuditLog).mockResolvedValue(undefined);
  });

  test("registers all read + mutation tools with correct annotations", () => {
    const { server, tools } = createToolServer();

    expect(server.registerTool).toHaveBeenCalledTimes(19);
    expect(tools.has("send_test_request")).toBe(true);
    expect(tools.has("set_expected_response")).toBe(true);
    expect(tools.has("run_test")).toBe(true);
    for (const name of [
      "list_workflows",
      "get_workflow",
      "list_workflow_runs",
      "get_workflow_run",
      "test_workflow",
    ]) {
      expect(tools.get(name)?.config).toMatchObject({
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      });
    }
    // Mutations are not read-only; patch/delete/enable are the destructive ones.
    expect(tools.get("create_workflow")?.config).toMatchObject({
      annotations: { readOnlyHint: false, destructiveHint: false },
    });
    expect(tools.get("patch_workflow")?.config).toMatchObject({
      annotations: { readOnlyHint: false, destructiveHint: true },
    });
    expect(tools.get("delete_workflow")?.config).toMatchObject({
      annotations: { readOnlyHint: false, destructiveHint: true },
    });
    expect(tools.get("enable_workflow")?.config).toMatchObject({
      annotations: { readOnlyHint: false, destructiveHint: true },
    });
    expect(tools.get("disable_workflow")?.config).toMatchObject({
      annotations: { readOnlyHint: false, destructiveHint: false },
    });
    // Archive soft-deletes (hidden from default reads) -> destructive; unarchive restores.
    expect(tools.get("archive_workflow")?.config).toMatchObject({
      annotations: { readOnlyHint: false, destructiveHint: true },
    });
    expect(tools.get("unarchive_workflow")?.config).toMatchObject({
      annotations: { readOnlyHint: false, destructiveHint: false },
    });
  });

  test("list_workflows delegates to the handler with a synthetic query request", async () => {
    const { tools } = createToolServer();
    vi.mocked(workflowsHandlers.list).mockResolvedValue(
      successListResponse([{ id: WORKFLOW_ID }], { limit: 20, nextCursor: null }, { requestId: "req_tool" })
    );

    const result = await tools
      .get("list_workflows")!
      .handler({ workspaceId: WORKSPACE_ID, limit: 20 }, { http: { authInfo } });

    expect(buildWorkflowApiContext).toHaveBeenCalledWith(apiKeyAuth, "req_tool", "/api/mcp");
    const callArg = vi.mocked(workflowsHandlers.list).mock.calls[0][0];
    expect(callArg.ctx).toEqual({ __ctx: true });
    expect(new URL(callArg.req.url).searchParams.get("workspaceId")).toBe(WORKSPACE_ID);
    expect(result.structuredContent).toEqual({
      data: [{ id: WORKFLOW_ID }],
      meta: { limit: 20, nextCursor: null },
      requestId: "req_tool",
    });
  });

  test("list_workflow_runs delegates to listRuns with a synthetic query request", async () => {
    const { tools } = createToolServer();
    vi.mocked(workflowsHandlers.listRuns).mockResolvedValue(
      successListResponse([{ id: RUN_ID }], { limit: 20, nextCursor: null }, { requestId: "req_tool" })
    );

    const result = await tools
      .get("list_workflow_runs")!
      .handler({ workspaceId: WORKSPACE_ID, limit: 20, workflowId: WORKFLOW_ID }, { http: { authInfo } });

    const callArg = vi.mocked(workflowsHandlers.listRuns).mock.calls[0][0];
    expect(callArg.ctx).toEqual({ __ctx: true });
    const params = new URL(callArg.req.url).searchParams;
    expect(params.get("workspaceId")).toBe(WORKSPACE_ID);
    expect(params.get("workflowId")).toBe(WORKFLOW_ID);
    // This token has no responses:read, so each run's error is left out.
    expect(result.structuredContent).toEqual({
      data: [{ id: RUN_ID, error: null }],
      meta: { limit: 20, nextCursor: null },
      requestId: "req_tool",
    });
  });

  test("get_workflow delegates to the handler with params (no request)", async () => {
    const { tools } = createToolServer();
    vi.mocked(workflowsHandlers.get).mockResolvedValue(
      successResponse({ id: WORKFLOW_ID }, { requestId: "req_tool" })
    );

    const result = await tools
      .get("get_workflow")!
      .handler({ workflowId: WORKFLOW_ID }, { http: { authInfo } });

    expect(workflowsHandlers.get).toHaveBeenCalledWith({
      ctx: { __ctx: true },
      params: { workflowId: WORKFLOW_ID },
    });
    expect(result.structuredContent).toEqual({ data: { id: WORKFLOW_ID }, requestId: "req_tool" });
  });

  test("get_workflow_run delegates to getRun with the run id", async () => {
    const { tools } = createToolServer();
    vi.mocked(workflowsHandlers.getRun).mockResolvedValue(
      successResponse({ id: RUN_ID }, { requestId: "req_tool" })
    );

    await tools.get("get_workflow_run")!.handler({ runId: RUN_ID }, { http: { authInfo } });

    expect(workflowsHandlers.getRun).toHaveBeenCalledWith({
      ctx: { __ctx: true },
      params: { runId: RUN_ID },
    });
  });

  describe("get_workflow_run respondent-derived fields", () => {
    // A failure's text can quote what a step sent: an SMTP rejection names the respondent's address.
    const run = {
      id: RUN_ID,
      status: "failed",
      error: "550 mailbox a@b.c unavailable",
      triggerPayload: { responseId: "resp_1", answers: { q1: "my email is a@b.c" } },
      data: { q1: "my email is a@b.c" },
      steps: [{ stepId: "s2", status: "failed", detail: { to: "a@b.c", subject: "Your answer" } }],
      logs: [
        { id: "log_1", stepId: "s1", status: "succeeded", input: { q1: "secret" }, output: { sent: true } },
        {
          id: "log_2",
          stepId: "s2",
          status: "failed",
          input: { to: "a@b.c" },
          output: null,
          error: "550 mailbox a@b.c unavailable",
        },
      ],
    };
    const redacted = {
      ...run,
      error: null,
      triggerPayload: null,
      data: null,
      steps: null,
      logs: [
        { id: "log_1", stepId: "s1", status: "succeeded", input: null, output: null, error: null },
        { id: "log_2", stepId: "s2", status: "failed", input: null, output: null, error: null },
      ],
    };
    const callWith = async (callerAuthInfo: unknown) => {
      const { tools } = createToolServer();
      vi.mocked(workflowsHandlers.getRun).mockResolvedValue(successResponse(run, { requestId: "req_tool" }));
      return tools
        .get("get_workflow_run")!
        .handler({ runId: RUN_ID }, { http: { authInfo: callerAuthInfo } });
    };
    test("keeps the tool for a grant without Responses: Read, leaving those fields out", async () => {
      // The token holds responses:read: only the grant can leave them out.
      const result = await callWith(runsOnlyGrantAuthInfo);

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toEqual({ data: redacted, requestId: "req_tool" });
      expect(JSON.parse(result.content[0].text)).toEqual({ data: redacted, requestId: "req_tool" });
    });

    test("leaves them out when the grant gives Responses: Read but the token lacks responses:read", async () => {
      const result = await callWith(readOnlyAuthInfo);

      expect(result.structuredContent).toEqual({ data: redacted, requestId: "req_tool" });
    });

    test("returns them whole when both the token and the grant give Responses: Read", async () => {
      const result = await callWith(sessionAuthInfo);

      expect(result.structuredContent).toEqual({ data: run, requestId: "req_tool" });
    });

    test("returns them whole to an API key holding responses:read, which has no grant", async () => {
      const result = await callWith({ ...authInfo, scopes: ["workflows:read", "responses:read"] });

      expect(result.structuredContent).toEqual({ data: run, requestId: "req_tool" });
    });

    test("passes an error through untouched", async () => {
      const { tools } = createToolServer();
      vi.mocked(workflowsHandlers.getRun).mockResolvedValue(
        problemForbidden("req_tool", "You are not authorized to access this resource")
      );

      const result = await tools
        .get("get_workflow_run")!
        .handler({ runId: RUN_ID }, { http: { authInfo: runsOnlyGrantAuthInfo } });

      expect(workflowsHandlers.getRun).toHaveBeenCalledTimes(1);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error: { status: 403 } });
    });
  });

  test("test_workflow delegates to testWorkflow with the workflow id", async () => {
    const { tools } = createToolServer();
    vi.mocked(workflowsHandlers.testWorkflow).mockResolvedValue(
      successResponse({ ok: true, problems: [] }, { requestId: "req_tool" })
    );

    await tools.get("test_workflow")!.handler({ workflowId: WORKFLOW_ID }, { http: { authInfo } });

    expect(workflowsHandlers.testWorkflow).toHaveBeenCalledWith({
      ctx: { __ctx: true },
      params: { workflowId: WORKFLOW_ID },
    });
  });

  test("maps v3 problem responses to MCP tool errors without leaking existence", async () => {
    const { tools } = createToolServer();
    vi.mocked(workflowsHandlers.get).mockResolvedValue(
      problemForbidden("req_forbidden", "You are not authorized to access this resource", "/api/mcp")
    );

    const result = await tools
      .get("get_workflow")!
      .handler({ workflowId: WORKFLOW_ID }, { http: { authInfo } });

    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({
      status: 403,
      code: "forbidden",
      requestId: "req_forbidden",
    });
  });

  test("create_workflow sends a body request and queues a success audit log", async () => {
    const { tools } = createToolServer();
    const auditLog: Partial<TV3AuditLog> = { status: "failure" };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(workflowsHandlers.create).mockResolvedValue(
      createdResponse({ id: WORKFLOW_ID }, { requestId: "req_tool", location: "/wf" })
    );
    const body = { workspaceId: WORKSPACE_ID, name: "WF", definition: { nodes: [], edges: [] } };

    const result = await tools.get("create_workflow")!.handler(body, { http: { authInfo } });

    expect(buildV3AuditLog).toHaveBeenCalledWith(apiKeyAuth, "created", "workflow", ABSOLUTE_MCP_AUDIT_URL);
    expect(buildWorkflowApiContext).toHaveBeenCalledWith(apiKeyAuth, "req_tool", "/api/mcp", auditLog);
    const callArg = vi.mocked(workflowsHandlers.create).mock.calls[0][0];
    expect(callArg.ctx).toEqual({ __ctx: true });
    expect(JSON.parse(await callArg.req.text())).toMatchObject({ workspaceId: WORKSPACE_ID, name: "WF" });
    expect(auditLog.status).toBe("success");
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
    expect(result.structuredContent).toEqual({ data: { id: WORKFLOW_ID }, requestId: "req_tool" });
  });

  test("enable_workflow delegates by id and queues an updated audit log", async () => {
    const { tools } = createToolServer();
    const auditLog: Partial<TV3AuditLog> = { status: "failure" };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(workflowsHandlers.enable).mockResolvedValue(
      successResponse({ id: WORKFLOW_ID, status: "enabled" }, { requestId: "req_tool" })
    );

    await tools.get("enable_workflow")!.handler({ workflowId: WORKFLOW_ID }, { http: { authInfo } });

    expect(buildV3AuditLog).toHaveBeenCalledWith(apiKeyAuth, "updated", "workflow", ABSOLUTE_MCP_AUDIT_URL);
    expect(workflowsHandlers.enable).toHaveBeenCalledWith({
      ctx: { __ctx: true },
      params: { workflowId: WORKFLOW_ID },
    });
    expect(auditLog.status).toBe("success");
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
  });
});
