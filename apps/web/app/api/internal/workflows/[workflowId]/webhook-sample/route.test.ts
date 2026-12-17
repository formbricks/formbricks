import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { DELETE } from "./route";

/** Reset payload behind the route: authentication, write access, the trigger check, the delete, the audit. */
const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  authenticateRequest: vi.fn(),
  applyRateLimit: vi.fn(),
  requireV3WorkspaceAccess: vi.fn(),
  getIsWorkflowsEnabled: vi.fn(),
  workflowFindUnique: vi.fn(),
  sampleDeleteMany: vi.fn(),
  queueAuditEvent: vi.fn(),
}));

vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: mocks.authenticateRequest }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/app/api/v3/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/api/v3/lib/auth")>()),
  requireV3WorkspaceAccess: mocks.requireV3WorkspaceAccess,
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsWorkflowsEnabled: mocks.getIsWorkflowsEnabled,
}));
vi.mock("@formbricks/database", () => ({
  prisma: {
    workflow: { findUnique: mocks.workflowFindUnique },
    workflowSample: { deleteMany: mocks.sampleDeleteMany },
  },
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: vi.fn().mockResolvedValue("org_1"),
}));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: vi.fn() }));
vi.mock("@formbricks/logger", () => {
  const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  return { logger: { ...log, withContext: vi.fn(() => log) } };
});

const WORKFLOW_ID = "cm9zr4t2b000208l8h2m1aq3c";
const WORKSPACE_ID = "cm9zr4mps000008l8btfy1vtz";

const definition = (triggerType: string) => ({
  schemaVersion: 1,
  entryNodeId: "trigger",
  trigger: {
    id: "trigger",
    type: "trigger",
    triggerType,
    config: triggerType === "webhook" ? {} : { surveyId: "cm9zr4mps000008l8btfy1vtx", endingCardIds: [] },
  },
  nodes: [],
  edges: [],
});

const workflowRow = (overrides: Record<string, unknown> = {}) => ({
  id: WORKFLOW_ID,
  workspaceId: WORKSPACE_ID,
  status: "draft",
  definition: definition("webhook"),
  ...overrides,
});

const del = () =>
  DELETE(
    new NextRequest(`http://localhost/api/internal/workflows/${WORKFLOW_ID}/webhook-sample`, {
      method: "DELETE",
      headers: SAME_ORIGIN_HEADERS,
    }),
    { params: Promise.resolve({ workflowId: WORKFLOW_ID }) }
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: "cm9zr52kh000508l8e3q7bw9j" }, expires: "2099-01-01" });
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.requireV3WorkspaceAccess.mockResolvedValue({ workspaceId: WORKSPACE_ID, organizationId: "org_1" });
  mocks.getIsWorkflowsEnabled.mockResolvedValue(true);
  mocks.workflowFindUnique.mockResolvedValue(workflowRow());
  mocks.sampleDeleteMany.mockResolvedValue({ count: 2 });
});

describe("DELETE /api/internal/workflows/{workflowId}/webhook-sample", () => {
  test("removes the expected payload and the last call, and answers 204", async () => {
    const response = await del();

    expect(response.status).toBe(204);
    expect(mocks.sampleDeleteMany).toHaveBeenCalledWith({
      where: {
        workflowId: WORKFLOW_ID,
        workspaceId: WORKSPACE_ID,
        source: { in: ["trigger", "trigger_last_call"] },
        workflow: { status: { not: "archived" } },
      },
    });
  });

  test("refuses a workflow archived after it was loaded, without deleting its samples", async () => {
    mocks.workflowFindUnique
      .mockResolvedValueOnce(workflowRow())
      .mockResolvedValueOnce(workflowRow({ status: "archived" }));
    // The delete's own status filter matched nothing: the archive landed first.
    mocks.sampleDeleteMany.mockResolvedValue({ count: 0 });

    expect((await del()).status).toBe(422);
    expect(mocks.queueAuditEvent).not.toHaveBeenCalledWith(expect.objectContaining({ status: "success" }));
  });

  test("a draft with no samples left still answers 204", async () => {
    mocks.sampleDeleteMany.mockResolvedValue({ count: 0 });

    expect((await del()).status).toBe(204);
  });

  test("audits which sample was reset, never its content", async () => {
    await del();

    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        targetType: "workflow",
        targetId: WORKFLOW_ID,
        status: "success",
        newObject: { sample: "trigger", reset: true },
      })
    );
  });

  test("refuses a workflow without a Webhook trigger", async () => {
    mocks.workflowFindUnique.mockResolvedValue(workflowRow({ definition: definition("response.completed") }));

    expect((await del()).status).toBe(422);
    expect(mocks.sampleDeleteMany).not.toHaveBeenCalled();
  });

  test("refuses an archived workflow", async () => {
    mocks.workflowFindUnique.mockResolvedValue(workflowRow({ status: "archived" }));

    expect((await del()).status).toBe(422);
    expect(mocks.sampleDeleteMany).not.toHaveBeenCalled();
  });

  test("needs write access to the workflow's own workspace", async () => {
    // A workflow in another workspace than the caller's: authorization is asked about that row's workspace.
    const otherWorkspaceId = "cm9zr4mps000008l8btfy1vzz";
    mocks.workflowFindUnique.mockResolvedValue(workflowRow({ workspaceId: otherWorkspaceId }));
    mocks.requireV3WorkspaceAccess.mockResolvedValue(
      Response.json(
        { code: "forbidden" },
        { status: 403, headers: { "Content-Type": "application/problem+json" } }
      )
    );

    expect((await del()).status).toBe(403);
    expect(mocks.requireV3WorkspaceAccess.mock.calls[0][1]).toBe(otherWorkspaceId);
    expect(mocks.requireV3WorkspaceAccess.mock.calls[0][2]).toBe("readWrite");
    expect(mocks.sampleDeleteMany).not.toHaveBeenCalled();
  });

  test("is session-only: an API key is refused with 401", async () => {
    mocks.getSession.mockResolvedValue(null);
    mocks.authenticateRequest.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: true, write: true } },
      workspacePermissions: [{ workspaceId: WORKSPACE_ID, workspaceName: "W", permission: "write" }],
    });

    expect((await del()).status).toBe(401);
    expect(mocks.sampleDeleteMany).not.toHaveBeenCalled();
  });
});
