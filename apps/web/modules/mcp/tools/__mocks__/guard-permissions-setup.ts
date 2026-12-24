import type { AuthInfo, CallToolResult } from "@modelcontextprotocol/server";
import { beforeEach, vi } from "vitest";
import { buildV3AuditLog, queueV3AuditLog } from "@/app/api/v3/lib/audit";
import { registerMcpTool } from "../guard-permissions";
import { FULL_MCP_GRANT } from "../test-utils";

vi.mock("@formbricks/logger", () => ({
  logger: { withContext: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) },
}));
vi.mock("@/app/api/v3/lib/audit", () => ({
  buildV3AuditLog: vi.fn(),
  queueV3AuditLog: vi.fn(),
}));
vi.mock("@/modules/auth/lib/oauth-urls", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth/lib/oauth-urls")>()),
  getMcpResourceUrl: () => "https://app.test/api/mcp",
}));

// The insufficient-scope shape the guard puts on structuredContent — narrowed from `unknown`.
export type ScopeErrorContent = {
  error: { status: number; code: string; detail: string; requestId: string };
};

/** The stand-in server and a mocked handler, as `registerMcpTool` takes them. */
export const asServer = (server: unknown) => server as Parameters<typeof registerMcpTool>[0];
export const asHandler = (handler: unknown) => handler as Parameters<typeof registerMcpTool>[4];

// A minimal stand-in for McpServer that captures what registerMcpTool registers.
export function createToolServer() {
  const tools = new Map<
    string,
    { config: Record<string, unknown>; handler: (input: unknown, extra: unknown) => Promise<CallToolResult> }
  >();
  const server = {
    registerTool: vi.fn(
      (
        name: string,
        config: Record<string, unknown>,
        handler: (input: unknown, extra: unknown) => Promise<CallToolResult>
      ) => {
        tools.set(name, { config, handler });
      }
    ),
  };
  return { server, tools };
}

/** An API-key principal as `authenticateMcpRequest` attaches it — what `getMcpAuthentication` reads. */
export const API_KEY_AUTH = { apiKeyId: "key_ro", organizationId: "org_1", workspacePermissions: [] };

export function authInfoWithScopes(
  scopes: string[],
  requestId = "req_guard",
  authentication?: unknown
): AuthInfo {
  return {
    token: "tok",
    clientId: "client",
    scopes,
    extra: {
      requestId,
      grant: FULL_MCP_GRANT,
      ...(authentication ? { formbricksAuthentication: authentication } : {}),
    },
  };
}

export const CONFIG = {
  title: "Do thing",
  description: "A guarded tool",
  annotations: { readOnlyHint: false },
};

beforeEach(() => {
  vi.clearAllMocks();
  // Mirrors the real builder's one branch that matters here: no principal, no event.
  vi.mocked(buildV3AuditLog).mockImplementation(((
    authentication: unknown,
    action: string,
    targetType: string
  ) => (authentication ? { action, targetType, status: "failure" } : undefined)) as never);
  vi.mocked(queueV3AuditLog).mockResolvedValue(undefined);
});
