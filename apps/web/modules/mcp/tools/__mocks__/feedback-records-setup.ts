import { beforeEach, expect, vi } from "vitest";
import { ApiKeyPermission } from "@formbricks/database/prisma";
import { registerFeedbackRecordTools } from "../feedback-records";
import { type TToolHandler } from "../test-utils";

// Asserted as a shape, not by calling getMcpResourceUrl() here: comparing production's value with
// itself would still pass if it regressed to the bare path "/api/mcp" — the ENG-2173 bug. The
// invariant that matters is that the audit apiUrl is absolute, because the audit schema validates it
// with z.url() and drops the whole event otherwise.
export const ABSOLUTE_MCP_AUDIT_URL = expect.stringMatching(/^https?:\/\/[^/]+\/api\/mcp$/);

// vitestSetup stubs createHash, which the sealed confirmation state depends on.
vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

// Real behaviour, wrapped so one test can make building the result fail after the write committed.
vi.mock("../../errors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../errors")>();
  return { ...actual, responseToMcpToolResult: vi.fn(actual.responseToMcpToolResult) };
});

vi.mock("@/app/api/v3/feedbackRecords/lib/operations", () => ({
  countV3FeedbackRecords: vi.fn(),
  createV3FeedbackRecord: vi.fn(),
  createV3FeedbackRecords: vi.fn(),
  deleteV3FeedbackRecord: vi.fn(),
  findSimilarV3FeedbackRecords: vi.fn(),
  getV3FeedbackRecord: vi.fn(),
  listV3FeedbackDatasets: vi.fn(),
  listV3FeedbackRecords: vi.fn(),
  searchV3FeedbackRecords: vi.fn(),
  updateV3FeedbackRecord: vi.fn(),
}));

vi.mock("@/app/api/v3/lib/audit", () => ({
  buildV3AuditLog: vi.fn(),
  queueV3AuditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@formbricks/logger", () => ({
  logger: { warn: vi.fn(), withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })) },
}));

export const recordId = "019fa338-f494-7384-b34e-01739783d280";

export const workspaceId = "clxx1234567890123456789012";
export const directoryId = "clfd1234567890123456789012";

export const apiKeyAuth = {
  type: "apiKey" as const,
  apiKeyId: "key_1",
  organizationId: "org_1",
  organizationAccess: { accessControl: { read: true, write: true } },
  workspacePermissions: [{ workspaceId, workspaceName: "Workspace", permission: ApiKeyPermission.write }],
};

export const authInfo = {
  token: "key_1",
  clientId: "key_1",
  scopes: ["feedbackRecords:read", "feedbackRecords:write"],
  extra: { formbricksAuthentication: apiKeyAuth, requestId: "req_tool" },
};

export const readOnlyAuthInfo = { ...authInfo, scopes: ["feedbackRecords:read"] };

export function createToolServer() {
  const tools = new Map<string, { config: Record<string, unknown>; handler: TToolHandler }>();
  const server = {
    registerTool: vi.fn((name: string, config: Record<string, unknown>, handler: TToolHandler) => {
      tools.set(name, { config, handler });
    }),
  };
  registerFeedbackRecordTools(server as unknown as Parameters<typeof registerFeedbackRecordTools>[0]);
  return { server, tools };
}

beforeEach(() => {
  vi.clearAllMocks();
});
