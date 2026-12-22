import {
  ABSOLUTE_MCP_AUDIT_URL,
  WORKFLOW_ID,
  WORKSPACE_ID,
  apiKeyAuth,
  authInfo,
  createToolServer,
  readOnlyAuthInfo,
} from "./__mocks__/workflows-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { z } from "zod";
import { buildV3AuditLog, queueV3AuditLog } from "@/app/api/v3/lib/audit";
import {
  createdResponse,
  noContentResponse,
  problemForbidden,
  successListResponse,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { buildWorkflowApiContext, workflowsHandlers } from "@/app/api/v3/workflows/lib/context";

const noScopeAuthInfo = { ...readOnlyAuthInfo, scopes: [] as string[] };

describe("registerWorkflowTools", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(buildWorkflowApiContext).mockReturnValue({ __ctx: true } as unknown as ReturnType<
      typeof buildWorkflowApiContext
    >);
    vi.mocked(queueV3AuditLog).mockResolvedValue(undefined);
  });

  test("delete_workflow queues a deleted audit log", async () => {
    const { tools } = createToolServer();
    const auditLog: Partial<TV3AuditLog> = { status: "failure" };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(workflowsHandlers.delete).mockResolvedValue(noContentResponse({ requestId: "req_tool" }));

    const result = await tools
      .get("delete_workflow")!
      .handler({ workflowId: WORKFLOW_ID, confirm: true }, { http: { authInfo } });

    expect(buildV3AuditLog).toHaveBeenCalledWith(apiKeyAuth, "deleted", "workflow", ABSOLUTE_MCP_AUDIT_URL);
    expect(auditLog.status).toBe("success");
    expect(result.structuredContent).toEqual({ requestId: "req_tool" });
  });

  test("a failed mutation marks the audit eventId and returns an error (no leak)", async () => {
    const { tools } = createToolServer();
    const auditLog: Partial<TV3AuditLog> = { status: "failure" };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(workflowsHandlers.enable).mockResolvedValue(
      problemForbidden("req_forbidden", "You are not authorized to access this resource", "/api/mcp")
    );

    const result = await tools
      .get("enable_workflow")!
      .handler({ workflowId: WORKFLOW_ID }, { http: { authInfo } });

    expect(result.isError).toBe(true);
    // Audit defaults to "failure" (buildAuditLogBaseObject); only success flips it, so a failed
    // mutation is queued with failure status + the requestId as eventId.
    expect(auditLog).toMatchObject({ status: "failure", eventId: "req_tool" });
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
  });

  test("a thrown mutation still queues the audit log and re-propagates the error", async () => {
    const { tools } = createToolServer();
    const auditLog: Partial<TV3AuditLog> = { status: "failure" };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    const boom = new Error("workflow operation exploded");
    vi.mocked(workflowsHandlers.create).mockRejectedValue(boom);
    const body = { workspaceId: WORKSPACE_ID, name: "WF", definition: { nodes: [], edges: [] } };

    // The shared runner must not swallow errors: it flags the audit eventId, queues it, then rethrows.
    await expect(tools.get("create_workflow")!.handler(body, { http: { authInfo } })).rejects.toThrow(boom);
    expect(auditLog).toMatchObject({ eventId: "req_tool" });
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
  });

  test("a null audit log is tolerated (still queues, no crash)", async () => {
    const { tools } = createToolServer();
    // buildV3AuditLog can return null (auditing disabled); the runner must not dereference it.
    vi.mocked(buildV3AuditLog).mockReturnValue(null as unknown as ReturnType<typeof buildV3AuditLog>);
    vi.mocked(workflowsHandlers.enable).mockResolvedValue(
      successResponse({ id: WORKFLOW_ID, status: "enabled" }, { requestId: "req_tool" })
    );

    const result = await tools
      .get("enable_workflow")!
      .handler({ workflowId: WORKFLOW_ID }, { http: { authInfo } });

    expect(queueV3AuditLog).toHaveBeenCalledWith(null, "req_tool", expect.any(Object));
    expect(result.structuredContent).toEqual({
      data: { id: WORKFLOW_ID, status: "enabled" },
      requestId: "req_tool",
    });
  });

  test("patch_workflow sends a body request with params and queues an updated audit log", async () => {
    const { tools } = createToolServer();
    const auditLog: Partial<TV3AuditLog> = { status: "failure" };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(workflowsHandlers.patch).mockResolvedValue(
      successResponse({ id: WORKFLOW_ID, name: "Renamed" }, { requestId: "req_tool" })
    );

    await tools
      .get("patch_workflow")!
      .handler({ workflowId: WORKFLOW_ID, data: { name: "Renamed" } }, { http: { authInfo } });

    expect(buildV3AuditLog).toHaveBeenCalledWith(apiKeyAuth, "updated", "workflow", ABSOLUTE_MCP_AUDIT_URL);
    const callArg = vi.mocked(workflowsHandlers.patch).mock.calls[0][0];
    expect(callArg.params).toEqual({ workflowId: WORKFLOW_ID });
    expect(JSON.parse(await callArg.req.text())).toEqual({ name: "Renamed" });
    expect(auditLog.status).toBe("success");
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
  });

  test("duplicate_workflow sends the optional name body and queues a created audit log", async () => {
    const { tools } = createToolServer();
    const auditLog: Partial<TV3AuditLog> = { status: "failure" };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(workflowsHandlers.duplicate).mockResolvedValue(
      createdResponse({ id: "wf2222222222222222222222ab" }, { requestId: "req_tool", location: "/wf" })
    );

    await tools
      .get("duplicate_workflow")!
      .handler({ workflowId: WORKFLOW_ID, name: "Copy" }, { http: { authInfo } });

    expect(buildV3AuditLog).toHaveBeenCalledWith(apiKeyAuth, "created", "workflow", ABSOLUTE_MCP_AUDIT_URL);
    const callArg = vi.mocked(workflowsHandlers.duplicate).mock.calls[0][0];
    expect(callArg.params).toEqual({ workflowId: WORKFLOW_ID });
    expect(JSON.parse(await callArg.req.text())).toEqual({ name: "Copy" });
    expect(auditLog.status).toBe("success");
  });

  test("archive_workflow delegates by id and queues an updated audit log", async () => {
    const { tools } = createToolServer();
    const auditLog: Partial<TV3AuditLog> = { status: "failure" };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(workflowsHandlers.archive).mockResolvedValue(
      successResponse({ id: WORKFLOW_ID, status: "archived" }, { requestId: "req_tool" })
    );

    await tools.get("archive_workflow")!.handler({ workflowId: WORKFLOW_ID }, { http: { authInfo } });

    expect(buildV3AuditLog).toHaveBeenCalledWith(apiKeyAuth, "updated", "workflow", ABSOLUTE_MCP_AUDIT_URL);
    expect(workflowsHandlers.archive).toHaveBeenCalledWith({
      ctx: { __ctx: true },
      params: { workflowId: WORKFLOW_ID },
    });
    expect(auditLog.status).toBe("success");
  });

  test("unarchive_workflow delegates by id and queues an updated audit log", async () => {
    const { tools } = createToolServer();
    const auditLog: Partial<TV3AuditLog> = { status: "failure" };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(workflowsHandlers.unarchive).mockResolvedValue(
      successResponse({ id: WORKFLOW_ID, status: "draft" }, { requestId: "req_tool" })
    );

    await tools.get("unarchive_workflow")!.handler({ workflowId: WORKFLOW_ID }, { http: { authInfo } });

    expect(buildV3AuditLog).toHaveBeenCalledWith(apiKeyAuth, "updated", "workflow", ABSOLUTE_MCP_AUDIT_URL);
    expect(workflowsHandlers.unarchive).toHaveBeenCalledWith({
      ctx: { __ctx: true },
      params: { workflowId: WORKFLOW_ID },
    });
    expect(auditLog.status).toBe("success");
  });
});

describe("save-time rules on MCP writes", () => {
  const surveyId = "cm9zr4q7i000108l84gozfggr";
  const email = (id: string) => ({
    id,
    type: "action",
    actionType: "send_email",
    config: {
      from: "noreply@example.com",
      to: "support@example.com",
      replyTo: [],
      subject: "Thanks",
      body: "Thanks.",
      attachResponseData: false,
    },
  });
  // 26 steps: over the limit of 25, which a workflow saved before the limit may still hold.
  const nodes = Array.from({ length: 26 }, (_, index) => email(`email-${index}`));
  const overLimit = {
    schemaVersion: 1,
    trigger: {
      id: "trigger",
      type: "trigger",
      triggerType: "response.completed",
      config: { surveyId, endingCardIds: [] },
    },
    nodes,
    edges: nodes.map((node, index) => ({
      id: `edge-${index}`,
      source: index === 0 ? "trigger" : `email-${index - 1}`,
      target: node.id,
    })),
    entryNodeId: "trigger",
  };

  test("create_workflow and patch_workflow refuse a definition over a save-time limit", () => {
    const { tools } = createToolServer();
    const create = tools.get("create_workflow")!.config.inputSchema as z.ZodType;
    const patch = tools.get("patch_workflow")!.config.inputSchema as z.ZodType;

    const created = create.safeParse({ workspaceId: WORKSPACE_ID, name: "WF", definition: overLimit });
    const patched = patch.safeParse({ workflowId: WORKFLOW_ID, data: { definition: overLimit } });

    expect(created.success).toBe(false);
    expect(JSON.stringify(created.error?.issues)).toMatch(/at most 25 steps/);
    expect(patched.success).toBe(false);
    expect(JSON.stringify(patched.error?.issues)).toMatch(/at most 25 steps/);
  });
});

describe("MCP scope enforcement (ENG-1967)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(buildWorkflowApiContext).mockReturnValue({ __ctx: true } as unknown as ReturnType<
      typeof buildWorkflowApiContext
    >);
    vi.mocked(queueV3AuditLog).mockResolvedValue(undefined);
  });

  // The detail names the scope the denied call needed, so each case asserts its own — a regression that
  // dropped or mislabelled the scope would slip past a generic prefix match.
  const insufficientScope = (scope: string) => ({
    status: 403,
    code: "forbidden",
    detail: expect.stringContaining(`its OAuth token lacks the scope ${scope}.`),
  });

  // Every mutating tool + a representative valid input for it.
  const writeTools: { name: string; handlerKey: keyof typeof workflowsHandlers; input: unknown }[] = [
    {
      name: "create_workflow",
      handlerKey: "create",
      input: { workspaceId: WORKSPACE_ID, name: "WF", definition: { nodes: [], edges: [] } },
    },
    { name: "patch_workflow", handlerKey: "patch", input: { workflowId: WORKFLOW_ID, data: { name: "x" } } },
    { name: "duplicate_workflow", handlerKey: "duplicate", input: { workflowId: WORKFLOW_ID } },
    { name: "delete_workflow", handlerKey: "delete", input: { workflowId: WORKFLOW_ID } },
    { name: "enable_workflow", handlerKey: "enable", input: { workflowId: WORKFLOW_ID } },
    { name: "disable_workflow", handlerKey: "disable", input: { workflowId: WORKFLOW_ID } },
    { name: "archive_workflow", handlerKey: "archive", input: { workflowId: WORKFLOW_ID } },
    { name: "unarchive_workflow", handlerKey: "unarchive", input: { workflowId: WORKFLOW_ID } },
  ];

  test.each(writeTools)(
    "$name is denied for a read-scoped token before the mutation runs",
    async ({ name, handlerKey, input }) => {
      const { tools } = createToolServer();

      const result = await tools.get(name)!.handler(input, { http: { authInfo: readOnlyAuthInfo } });

      // The mutation never runs, and no audit log is queued for a request that was blocked at the gate.
      expect(workflowsHandlers[handlerKey]).not.toHaveBeenCalled();
      expect(queueV3AuditLog).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
      expect(result.structuredContent.error).toMatchObject({
        ...insufficientScope("workflows:write"),
        requestId: "req_tool",
      });
    }
  );

  test("write tools succeed once the token carries workflows:write", async () => {
    const { tools } = createToolServer();
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
    vi.mocked(workflowsHandlers.enable).mockResolvedValue(
      successResponse({ id: WORKFLOW_ID, status: "enabled" }, { requestId: "req_tool" })
    );

    await tools.get("enable_workflow")!.handler({ workflowId: WORKFLOW_ID }, { http: { authInfo } });

    expect(workflowsHandlers.enable).toHaveBeenCalledTimes(1);
  });

  test("read tools require workflows:read", async () => {
    const { tools } = createToolServer();

    const result = await tools
      .get("list_workflows")!
      .handler({ workspaceId: WORKSPACE_ID, limit: 20 }, { http: { authInfo: noScopeAuthInfo } });

    expect(workflowsHandlers.list).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({
      ...insufficientScope("workflows:read"),
      requestId: "req_tool",
    });
  });

  test("read tools succeed for a read-only token", async () => {
    const { tools } = createToolServer();
    vi.mocked(workflowsHandlers.list).mockResolvedValue(
      successListResponse([{ id: WORKFLOW_ID }], { limit: 20, nextCursor: null }, { requestId: "req_tool" })
    );

    await tools
      .get("list_workflows")!
      .handler({ workspaceId: WORKSPACE_ID, limit: 20 }, { http: { authInfo: readOnlyAuthInfo } });

    expect(workflowsHandlers.list).toHaveBeenCalledTimes(1);
  });
});
