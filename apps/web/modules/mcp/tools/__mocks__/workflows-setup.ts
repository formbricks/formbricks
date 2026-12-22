import { expect, vi } from "vitest";
import { ApiKeyPermission } from "@formbricks/database/prisma";
import { queueV3AuditLog } from "@/app/api/v3/lib/audit";
import { buildWorkflowApiContext } from "@/app/api/v3/workflows/lib/context";
import { FULL_MCP_GRANT, type TToolHandler } from "../test-utils";
import { registerWorkflowTools } from "../workflows";

// Asserted as a shape, not by calling getMcpResourceUrl() here: comparing production's value with
// itself would still pass if it regressed to the bare path "/api/mcp" — the ENG-2173 bug. The
// invariant that matters is that the audit apiUrl is absolute, because the audit schema validates it
// with z.url() and drops the whole event otherwise.
export const ABSOLUTE_MCP_AUDIT_URL = expect.stringMatching(/^https?:\/\/[^/]+\/api\/mcp$/);

// vitestSetup stubs createHash, which the sealed confirmation state depends on.
vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

vi.mock("@/app/api/v3/workflows/lib/context", () => ({
  buildWorkflowApiContext: vi.fn(() => ({ __ctx: true })),
  workflowsHandlers: {
    list: vi.fn(),
    get: vi.fn(),
    listRuns: vi.fn(),
    getRun: vi.fn(),
    testWorkflow: vi.fn(),
    create: vi.fn(),
    patch: vi.fn(),
    duplicate: vi.fn(),
    delete: vi.fn(),
    enable: vi.fn(),
    disable: vi.fn(),
    archive: vi.fn(),
    unarchive: vi.fn(),
  },
}));

vi.mock("@/app/api/v3/lib/audit", () => ({
  buildV3AuditLog: vi.fn(),
  queueV3AuditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn() })) },
}));

export const WORKSPACE_ID = "clxx1234567890123456789012";
export const WORKFLOW_ID = "wf1234567890123456789012ab";
export const RUN_ID = "run234567890123456789012ab";

export const apiKeyAuth = {
  type: "apiKey" as const,
  apiKeyId: "key_1",
  organizationId: "org_1",
  organizationAccess: { accessControl: { read: true, write: true } },
  workspacePermissions: [
    { workspaceId: WORKSPACE_ID, workspaceName: "Workspace", permission: ApiKeyPermission.write },
  ],
};

// Full-scope token used by the behavior tests.
export const authInfo = {
  token: "key_1",
  clientId: "key_1",
  scopes: ["workflows:read", "workflows:write"],
  extra: { formbricksAuthentication: apiKeyAuth, requestId: "req_tool" },
};

// A write-capable user's OAuth token that was only granted read scope — the ENG-1967 case: workspace
// permissions would allow the write, but the token scope must not.
export const readOnlyAuthInfo = {
  ...authInfo,
  token: "oauth:user_1:client_1",
  clientId: "client_1",
  scopes: ["workflows:read"],
  extra: {
    requestId: "req_tool",
    authMethod: "oauth",
    grant: FULL_MCP_GRANT,
    formbricksAuthentication: {
      user: { id: "user_1", email: "person@example.com", name: "Person" },
      expires: "2026-07-01T00:00:00.000Z",
    },
  },
};
/**
 * A session user's OAuth token (the grant applies; an API key has none) holding `responses:read`: what
 * Responses: Read decides on is then the grant alone.
 */
export const sessionAuthInfo = {
  ...readOnlyAuthInfo,
  scopes: ["workflows:read", "responses:read"],
};
/** {@link sessionAuthInfo} under a grant at Workflow runs: Read and nothing of Responses. */
export const runsOnlyGrantAuthInfo = {
  ...sessionAuthInfo,
  extra: { ...sessionAuthInfo.extra, grant: { access: "all", permissions: { workflowRuns: "read" } } },
};

export function createToolServer() {
  const tools = new Map<string, { config: Record<string, unknown>; handler: TToolHandler }>();
  const server = {
    registerTool: vi.fn((name: string, config: Record<string, unknown>, handler: TToolHandler) => {
      tools.set(name, { config, handler });
    }),
  };
  registerWorkflowTools(server as unknown as Parameters<typeof registerWorkflowTools>[0]);
  return { server, tools };
}

export const resetWorkflowsMocks = () => {
  vi.resetAllMocks();
  vi.mocked(buildWorkflowApiContext).mockReturnValue({ __ctx: true } as unknown as ReturnType<
    typeof buildWorkflowApiContext
  >);
  vi.mocked(queueV3AuditLog).mockResolvedValue(undefined);
};
