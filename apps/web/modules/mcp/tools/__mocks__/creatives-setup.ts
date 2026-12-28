import type { McpServer } from "@modelcontextprotocol/server";
import { vi } from "vitest";
import { ApiKeyPermission } from "@formbricks/database/prisma";
import { registerCreativeTools } from "../creatives";

// vitestSetup stubs createHash, which the sealed confirmation state depends on.
vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

vi.mock("@/app/api/v3/creatives/lib/operations", () => ({
  archiveV3Creative: vi.fn(),
  createV3Creative: vi.fn(),
  deleteV3Creative: vi.fn(),
  duplicateV3Creative: vi.fn(),
  getV3Creative: vi.fn(),
  getV3CreativeStats: vi.fn(),
  listV3Creatives: vi.fn(),
  patchV3Creative: vi.fn(),
  restoreV3Creative: vi.fn(),
}));

vi.mock("@/app/api/v3/lib/audit", () => ({
  buildV3AuditLog: vi.fn(),
  queueV3AuditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    withContext: vi.fn(() => ({
      error: vi.fn(),
      warn: vi.fn(),
    })),
  },
}));

export const workspaceId = "clxx1234567890123456789012";
export const creativeId = "clcr1234567890123456789012";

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
  scopes: ["surveys:read", "surveys:write"],
  extra: { formbricksAuthentication: apiKeyAuth, requestId: "req_tool" },
};

type TToolResult = { isError?: boolean; structuredContent: Record<string, unknown> };
type TToolHandler = (input: unknown, extra: unknown) => Promise<TToolResult>;

export function createToolServer() {
  const tools = new Map<string, { config: Record<string, unknown>; handler: TToolHandler }>();
  const server = {
    registerTool: vi.fn((name: string, config: Record<string, unknown>, handler: TToolHandler) => {
      tools.set(name, { config, handler });
    }),
  };

  registerCreativeTools(server as unknown as McpServer);
  return { server, tools };
}

const feedbackButtonContent = { label: { "en-US": "Feedback" }, icon: null };
export const createBody = {
  workspaceId,
  name: "Feedback tab",
  type: "feedbackButton" as const,
  status: "draft" as const,
  defaultLanguage: "en-US",
  content: feedbackButtonContent,
};
