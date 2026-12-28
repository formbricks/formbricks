import { beforeEach, vi } from "vitest";
import { ApiKeyPermission } from "@formbricks/database/prisma";
import { noContentResponse, successResponse } from "@/app/api/v3/lib/response";
import {
  batchDeleteV3Responses,
  batchSetV3ResponsesOutcome,
  countV3ResponsesOperation,
  createV3ResponseFromRawInput,
  deleteV3Response,
  getV3Response,
  listV3Responses,
  updateV3ResponseFromRawInput,
} from "@/app/api/v3/responses/lib/operations";
import { validateV3ResponseFromRawInput } from "@/app/api/v3/responses/lib/validate-operations";
import { registerResponseTools } from "../responses";

/**
 * Restore the real hashing.
 *
 * `vitestSetup.ts` stubs `createHash` globally to return the literal `"fake-hash"` — harmless for the
 * license checks it was added for, and silently fatal here: the batch confirmation is bound to a
 * digest of the id set, so under the stub every set hashes alike and the binding compares equal no
 * matter which responses the retry names. The guard would be inert and the suites would still be green.
 */
vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

vi.mock("@/app/api/v3/responses/lib/operations", () => ({
  batchDeleteV3Responses: vi.fn(),
  batchSetV3ResponsesOutcome: vi.fn(),
  countV3ResponsesOperation: vi.fn(),
  createV3ResponseFromRawInput: vi.fn(),
  deleteV3Response: vi.fn(),
  getV3Response: vi.fn(),
  listV3Responses: vi.fn(),
  updateV3ResponseFromRawInput: vi.fn(),
}));
vi.mock("@/app/api/v3/responses/lib/validate-operations", () => ({
  validateV3ResponseFromRawInput: vi.fn(),
}));
vi.mock("@/app/api/v3/lib/audit", () => ({
  buildV3AuditLog: vi.fn(),
  queueV3AuditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })) },
}));

export const WORKSPACE_ID = "clws000000000000000000001";
export const RESPONSE_ID = "clrs000000000000000000001";

export const authInfo = {
  token: "key_1",
  clientId: "key_1",
  scopes: ["responses:read", "responses:write"],
  extra: {
    formbricksAuthentication: {
      type: "apiKey" as const,
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: true, write: true } },
      workspacePermissions: [
        { workspaceId: WORKSPACE_ID, workspaceName: "W", permission: ApiKeyPermission.manage },
      ],
    },
    requestId: "req_tool",
  },
};

type TRegisteredTool = {
  config: Record<string, unknown>;
  scopes: unknown;
  handler: (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
};

export function createToolServer() {
  const tools = new Map<string, TRegisteredTool>();
  const server = {
    registerTool: vi.fn((name: string, config: Record<string, unknown>, handler: never) => {
      tools.set(name, { config, scopes: undefined, handler });
    }),
  };

  registerResponseTools(server as never);

  return tools;
}

/** A `tools/call` context: the verified auth plus the multi-round-trip fields the SDK would add. */
export const callContext = (over: Record<string, unknown> = {}) => ({
  http: { authInfo },
  mcpReq: { method: "tools/call", ...over },
});

export const call = async (name: string, input: unknown, ctx = callContext()) => {
  const tool = createToolServer().get(name);
  if (!tool) throw new Error(`${name} is not registered`);
  return await tool.handler(input, ctx);
};

beforeEach(() => {
  // Call history, not just implementations: several tests assert an operation was NOT reached, and
  // without this they would read a previous test's call as their own.
  vi.clearAllMocks();
  vi.mocked(listV3Responses).mockResolvedValue(successResponse({ data: [] }, { requestId: "req" }));
  vi.mocked(countV3ResponsesOperation).mockResolvedValue(
    successResponse({ count: 0, relation: "eq" }, { requestId: "req" })
  );
  vi.mocked(getV3Response).mockResolvedValue(successResponse({ data: {} }, { requestId: "req" }));
  vi.mocked(createV3ResponseFromRawInput).mockResolvedValue(
    successResponse({ data: {} }, { requestId: "req" })
  );
  vi.mocked(updateV3ResponseFromRawInput).mockResolvedValue(
    successResponse({ data: {} }, { requestId: "req" })
  );
  vi.mocked(validateV3ResponseFromRawInput).mockResolvedValue(
    successResponse({ data: { valid: true } }, { requestId: "req" })
  );
  vi.mocked(deleteV3Response).mockResolvedValue(noContentResponse({ requestId: "req" }));
  vi.mocked(batchDeleteV3Responses).mockResolvedValue(
    successResponse({ data: { deleted: 2 } }, { requestId: "req" })
  );
  vi.mocked(batchSetV3ResponsesOutcome).mockResolvedValue(
    successResponse({ updated: 2 }, { requestId: "req" })
  );
});
