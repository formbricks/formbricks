import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { POST } from "./route";

/** The Send email step Preview (ENG-7915): authentication, edit rights on the workflow, what is rendered. */
const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  authenticateRequest: vi.fn(),
  applyRateLimit: vi.fn(),
  requireV3WorkspaceAccess: vi.fn(),
  getIsWorkflowsEnabled: vi.fn(),
  workflowFindUnique: vi.fn(),
  renderWorkflowEmailPreview: vi.fn(),
  getUserLocale: vi.fn(),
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
vi.mock("@formbricks/database", () => ({ prisma: { workflow: { findUnique: mocks.workflowFindUnique } } }));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: vi.fn().mockResolvedValue("org_1"),
}));
vi.mock("@/modules/ee/workflows/lib/email-preview", () => ({
  renderWorkflowEmailPreview: mocks.renderWorkflowEmailPreview,
}));
vi.mock("@/modules/survey/editor/lib/user", () => ({ getUserLocale: mocks.getUserLocale }));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: vi.fn() }));
vi.mock("@formbricks/logger", () => {
  const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  return { logger: { ...log, withContext: vi.fn(() => log) } };
});

const WORKFLOW_ID = "cm9zr4t2b000208l8h2m1aq3c";
const WORKSPACE_ID = "cm9zr4mps000008l8btfy1vtz";
const KIT_ID = "clkitpicked00000000000001";

const post = (body: unknown) =>
  POST(
    new NextRequest(`http://localhost/api/internal/workflows/${WORKFLOW_ID}/email-previews`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({ workflowId: WORKFLOW_ID }) }
  );

const validBody = {
  subject: "Hi #recall:q1/fallback:#",
  body: "<p>Thanks</p>",
  brandKitId: KIT_ID,
  labels: [{ id: "q1", label: "First name" }],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: "cm9zr52kh000508l8e3q7bw9j" }, expires: "2099-01-01" });
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.requireV3WorkspaceAccess.mockResolvedValue({ workspaceId: WORKSPACE_ID, organizationId: "org_1" });
  mocks.getIsWorkflowsEnabled.mockResolvedValue(true);
  mocks.workflowFindUnique.mockResolvedValue({ id: WORKFLOW_ID, workspaceId: WORKSPACE_ID, status: "draft" });
  mocks.renderWorkflowEmailPreview.mockResolvedValue({
    subject: "Hi [First name]",
    html: "<html>kit</html>",
  });
  mocks.getUserLocale.mockResolvedValue("de-DE");
});

describe("POST /api/internal/workflows/{workflowId}/email-previews", () => {
  test("renders the step's subject and body in its kit, in the workflow's workspace and the viewer's language", async () => {
    const response = await post(validBody);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ subject: "Hi [First name]", html: "<html>kit</html>" });
    expect(mocks.renderWorkflowEmailPreview).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      brandKitId: KIT_ID,
      subject: validBody.subject,
      body: validBody.body,
      labels: new Map([["q1", "First name"]]),
      locale: "de-DE",
    });
  });

  test("needs edit rights on the workflow", async () => {
    mocks.requireV3WorkspaceAccess.mockResolvedValue(
      Response.json(
        { code: "forbidden" },
        { status: 403, headers: { "Content-Type": "application/problem+json" } }
      )
    );

    expect((await post(validBody)).status).toBe(403);
    expect(mocks.requireV3WorkspaceAccess.mock.calls[0][2]).toBe("readWrite");
    expect(mocks.renderWorkflowEmailPreview).not.toHaveBeenCalled();
  });

  test("refuses a workflow of a workspace the caller has no access to, checking that workspace", async () => {
    const FOREIGN_WORKSPACE_ID = "cm9zr4mps000108l8foreign1";
    // The caller may edit their own workspace only.
    mocks.requireV3WorkspaceAccess.mockImplementation((_authentication, workspaceId: string) =>
      Promise.resolve(
        workspaceId === WORKSPACE_ID
          ? { workspaceId, organizationId: "org_1" }
          : Response.json(
              { code: "forbidden" },
              { status: 403, headers: { "Content-Type": "application/problem+json" } }
            )
      )
    );
    mocks.workflowFindUnique.mockResolvedValue({
      id: WORKFLOW_ID,
      workspaceId: FOREIGN_WORKSPACE_ID,
      status: "draft",
    });

    expect((await post(validBody)).status).toBe(403);
    expect(mocks.requireV3WorkspaceAccess).toHaveBeenCalledTimes(1);
    expect(mocks.requireV3WorkspaceAccess.mock.calls[0].slice(1, 3)).toEqual([
      FOREIGN_WORKSPACE_ID,
      "readWrite",
    ]);
    expect(mocks.renderWorkflowEmailPreview).not.toHaveBeenCalled();
  });

  test("answers an unknown workflow like a forbidden one", async () => {
    mocks.workflowFindUnique.mockResolvedValue(null);

    expect((await post(validBody)).status).toBe(403);
    expect(mocks.renderWorkflowEmailPreview).not.toHaveBeenCalled();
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

    expect((await post(validBody)).status).toBe(401);
  });

  test.each([
    ["a subject over the step's limit", { ...validBody, subject: "x".repeat(999) }],
    ["a kit id that is not an id", { ...validBody, brandKitId: "../kit" }],
    ["an unknown field", { ...validBody, responseId: "cm9zr4t2b000208l8h2m1aq3c" }],
    [
      "too many names",
      { ...validBody, labels: Array.from({ length: 501 }, (_, i) => ({ id: `q${i}`, label: "Q" })) },
    ],
  ])("refuses %s with 400", async (_case, body) => {
    expect((await post(body)).status).toBe(400);
    expect(mocks.renderWorkflowEmailPreview).not.toHaveBeenCalled();
  });
});
