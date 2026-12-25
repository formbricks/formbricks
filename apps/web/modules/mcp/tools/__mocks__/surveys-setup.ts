import { expect, vi } from "vitest";
import { ApiKeyPermission } from "@formbricks/database/prisma";
import { registerSurveyTools } from "../surveys";
import { FULL_MCP_GRANT, type TToolHandler } from "../test-utils";

// Asserted as a shape, not by calling getMcpResourceUrl() here: comparing production's value with
// itself would still pass if it regressed to the bare path "/api/mcp" — the ENG-2173 bug. The
// invariant that matters is that the audit apiUrl is absolute, because the audit schema validates it
// with z.url() and drops the whole event otherwise.
export const ABSOLUTE_MCP_AUDIT_URL = expect.stringMatching(/^https?:\/\/[^/]+\/api\/mcp$/);

// vitestSetup stubs createHash, which the sealed confirmation state depends on.
vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

vi.mock("@/app/api/v3/surveys/lib/operations", () => ({
  archiveV3Survey: vi.fn(),
  createV3SurveyResponseFromRawInput: vi.fn(),
  getV3Survey: vi.fn(),
  listV3Surveys: vi.fn(),
  patchV3SurveyResponse: vi.fn(),
  restoreV3Survey: vi.fn(),
  editV3SurveyBlocksResponse: vi.fn(),
  setV3SurveyBlockOrderResponse: vi.fn(),
  // Real behaviour, not a vi.fn: the handler mints insert ids through this before building the
  // `applied` list, so stubbing it out would hide whether the id reaches the caller. The real
  // implementation is covered in app/api/v3/surveys/lib/operations.edit-blocks.test.ts.
  withGeneratedInsertIds: (ops: { op: string; block?: Record<string, unknown> }[]) =>
    ops.map((op) =>
      op.op === "insert" && op.block?.id === undefined
        ? { ...op, block: { ...op.block, id: "generated_block_id" } }
        : op
    ),
  validateV3SurveyFromRawInput: vi.fn(),
}));

vi.mock("@/app/api/v3/surveys/generate/operations", () => ({ generateV3Survey: vi.fn() }));
vi.mock("@/app/api/v3/surveys/import-text/operations", () => ({ importV3SurveyText: vi.fn() }));

vi.mock("@/app/api/v3/surveys/visibility/operations", () => ({
  changeV3SurveyVisibility: vi.fn(),
  getV3SurveyVisibility: vi.fn(),
}));

vi.mock("@/app/api/v3/surveys/visibility/collaborator-labels", () => ({
  describeRequestedCollaborators: vi.fn(),
}));

vi.mock("@/app/api/v3/surveys/visibility/collaborator-candidates", () => ({
  listV3SurveyCollaboratorCandidates: vi.fn(),
}));

vi.mock("@/app/api/v3/lib/audit", () => ({
  buildV3AuditLog: vi.fn(),
  queueV3AuditLog: vi.fn().mockResolvedValue(undefined),
  skipV3AuditLog: vi.fn(),
}));

vi.mock("@/app/api/v3/lib/operation-rate-limit", () => ({
  applyV3OperationRateLimit: vi.fn().mockResolvedValue(null),
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    warn: vi.fn(),
    withContext: vi.fn(() => ({
      error: vi.fn(),
      warn: vi.fn(),
    })),
  },
}));

export const apiKeyAuth = {
  type: "apiKey" as const,
  apiKeyId: "key_1",
  organizationId: "org_1",
  organizationAccess: {
    accessControl: { read: true, write: true },
  },
  workspacePermissions: [
    {
      workspaceId: "clxx1234567890123456789012",
      workspaceName: "Workspace",
      permission: ApiKeyPermission.write,
    },
  ],
};

export const authInfo = {
  token: "key_1",
  clientId: "key_1",
  scopes: ["surveys:read", "surveys:write"],
  extra: {
    // As `createApiKeyMcpAuthInfo` builds it: the auth method is what the confirmation gate reads.
    authMethod: "apiKey",
    formbricksAuthentication: apiKeyAuth,
    requestId: "req_tool",
  },
};

/** `set_survey_segment` also needs Segments: Read (`audience:read`) for the segment it targets. */
export const segmentWriterAuthInfo = { ...authInfo, scopes: [...authInfo.scopes, "audience:read"] };

export const readOnlyOAuthAuthInfo = {
  token: "oauth:user_1:client_1",
  clientId: "client_1",
  scopes: ["surveys:read"],
  extra: {
    formbricksAuthentication: {
      user: {
        id: "user_1",
        email: "person@example.com",
        name: "Person",
      },
      expires: "2026-07-01T00:00:00.000Z",
    },
    requestId: "req_tool",
    authMethod: "oauth",
    grant: FULL_MCP_GRANT,
  },
};

export const writeOnlyOAuthAuthInfo = {
  ...readOnlyOAuthAuthInfo,
  scopes: ["surveys:write"],
};

export function createToolServer() {
  const tools = new Map<
    string,
    {
      config: Record<string, unknown>;
      handler: TToolHandler;
    }
  >();
  const server = {
    registerTool: vi.fn((name: string, config: Record<string, unknown>, handler: TToolHandler) => {
      tools.set(name, { config, handler });
    }),
  };

  registerSurveyTools(server as unknown as Parameters<typeof registerSurveyTools>[0]);
  return { server, tools };
}
