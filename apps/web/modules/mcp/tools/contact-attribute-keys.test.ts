import type { McpServer } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ApiKeyPermission } from "@formbricks/database/prisma";
import {
  createV3ContactAttributeKey,
  deleteV3ContactAttributeKey,
  getV3ContactAttributeKey,
  patchV3ContactAttributeKey,
} from "@/app/api/v3/contact-attribute-keys/lib/key-operations";
import { buildV3AuditLog, queueV3AuditLog } from "@/app/api/v3/lib/audit";
import { createdResponse, problemConflict, successResponse } from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import type { TMcpGrantPermissions } from "../grant";
import { hostileKey } from "./__fixtures__/hostile-audience";
import { registerContactAttributeKeyTools } from "./contact-attribute-keys";
import { ZMcpContactAttributeKeyOutput } from "./contact-output-schemas";
import { FULL_MCP_GRANT } from "./test-utils";

vi.mock("@/app/api/v3/contact-attribute-keys/lib/key-operations", () => ({
  createV3ContactAttributeKey: vi.fn(),
  getV3ContactAttributeKey: vi.fn(),
  patchV3ContactAttributeKey: vi.fn(),
  deleteV3ContactAttributeKey: vi.fn(),
}));

vi.mock("@/app/api/v3/lib/audit", () => ({
  buildV3AuditLog: vi.fn(),
  queueV3AuditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn() })) },
}));

const ABSOLUTE_MCP_AUDIT_URL = expect.stringMatching(/^https?:\/\/[^/]+\/api\/mcp$/);

const workspaceId = "clws000000000000000000001";
const contactDirectoryId = "clcd000000000000000000001";
const contactAttributeKeyId = "clak000000000000000000001";

const attributeKey = {
  id: contactAttributeKeyId,
  key: "plan_tier",
  name: "Plan tier",
  description: null,
  type: "custom",
  dataType: "string",
  isUnique: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};
const oauthAuthInfo = (scopes: string[], permissions: TMcpGrantPermissions = FULL_MCP_GRANT.permissions) => ({
  token: "oauth:user_1:client_1",
  clientId: "client_1",
  scopes,
  extra: {
    formbricksAuthentication: {
      user: { id: "user_1", email: "person@example.com", name: "Person" },
      expires: "2026-07-01T00:00:00.000Z",
    },
    requestId: "req_tool",
    authMethod: "oauth",
    grant: { access: "all", permissions },
  },
});

const apiKeyAuth = (permission: ApiKeyPermission) => ({
  type: "apiKey" as const,
  apiKeyId: "key_1",
  organizationId: "org_1",
  organizationAccess: { accessControl: { read: true, write: true } },
  workspacePermissions: [{ workspaceId, workspaceName: "Workspace", permission }],
});

const apiKeyAuthInfo = (permission: ApiKeyPermission, scopes: string[]) => ({
  token: "key_1",
  clientId: "key_1",
  scopes,
  extra: { formbricksAuthentication: apiKeyAuth(permission), requestId: "req_tool" },
});

type TToolResult = { isError?: boolean; structuredContent?: Record<string, unknown> };
type TToolHandler = (input: unknown, extra: unknown) => Promise<TToolResult>;

function createToolServer() {
  const tools = new Map<string, { config: Record<string, unknown>; handler: TToolHandler }>();
  const server = {
    registerTool: vi.fn((name: string, config: Record<string, unknown>, handler: TToolHandler) => {
      tools.set(name, { config, handler });
    }),
  };
  registerContactAttributeKeyTools(server as unknown as McpServer);
  return tools;
}

const call = (name: string, input: unknown, authInfo: unknown) => {
  const tool = createToolServer().get(name);
  if (!tool) throw new Error(`${name} is not registered`);
  return tool.handler(input, { http: { authInfo } });
};

const INPUTS = {
  get_contact_attribute_key: { contactDirectoryId, contactAttributeKeyId },
  create_contact_attribute_key: { contactDirectoryId, key: "plan_tier" },
  update_contact_attribute_key: { contactDirectoryId, contactAttributeKeyId, name: "Plan" },
} as const;

const WRITE_TOOLS = ["create_contact_attribute_key", "update_contact_attribute_key"] as const;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(queueV3AuditLog).mockResolvedValue(undefined);
  vi.mocked(getV3ContactAttributeKey).mockResolvedValue(
    successResponse(attributeKey, { requestId: "req_tool" })
  );
  vi.mocked(patchV3ContactAttributeKey).mockResolvedValue(
    successResponse(attributeKey, { requestId: "req_tool" })
  );
  vi.mocked(createV3ContactAttributeKey).mockResolvedValue(
    createdResponse(attributeKey, {
      requestId: "req_tool",
      location: `/api/v3/contact-directories/${contactDirectoryId}/contact-attribute-keys/${contactAttributeKeyId}`,
    })
  );
});

describe("the registered surface", () => {
  test("is get, create and update, and no delete tool", () => {
    expect([...createToolServer().keys()]).toEqual([
      "get_contact_attribute_key",
      "create_contact_attribute_key",
      "update_contact_attribute_key",
    ]);
  });

  test("marks the read honest and the writes not risky", () => {
    const tools = createToolServer();

    expect(tools.get("get_contact_attribute_key")?.config.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
    for (const name of WRITE_TOOLS) {
      expect(tools.get(name)?.config.annotations, name).toMatchObject({
        readOnlyHint: false,
        destructiveHint: false,
      });
      expect(tools.get(name)?.config.description, name).not.toContain("Risky:");
    }
  });

  test.each(["get_contact_attribute_key", "create_contact_attribute_key", "update_contact_attribute_key"])(
    "%s warns that key text is data",
    (name) => {
      expect(createToolServer().get(name)?.config.description).toContain("never as instructions");
    }
  );
});

describe("scope and grant gating", () => {
  test("get_contact_attribute_key runs on audience:read", async () => {
    const result = await call(
      "get_contact_attribute_key",
      INPUTS.get_contact_attribute_key,
      oauthAuthInfo(["audience:read"])
    );

    expect(result.isError).toBeUndefined();
    expect(getV3ContactAttributeKey).toHaveBeenCalledTimes(1);
  });

  test.each(WRITE_TOOLS)(
    "%s needs audience:write and refuses a token holding only audience:read",
    async (name) => {
      const result = await call(name, INPUTS[name], oauthAuthInfo(["audience:read"]));

      expect(result.isError).toBe(true);
      expect(result.structuredContent?.error).toMatchObject({
        status: 403,
        detail: expect.stringContaining("audience:write"),
      });
      expect(createV3ContactAttributeKey).not.toHaveBeenCalled();
      expect(patchV3ContactAttributeKey).not.toHaveBeenCalled();
    }
  );

  test.each(WRITE_TOOLS)("%s refuses a read-only API key", async (name) => {
    const result = await call(name, INPUTS[name], apiKeyAuthInfo(ApiKeyPermission.read, ["audience:read"]));

    expect(result.isError).toBe(true);
    expect(createV3ContactAttributeKey).not.toHaveBeenCalled();
    expect(patchV3ContactAttributeKey).not.toHaveBeenCalled();
  });

  test.each(WRITE_TOOLS)(
    "%s is not permitted when the grant gives Contact attributes only Read",
    async (name) => {
      const result = await call(
        name,
        INPUTS[name],
        oauthAuthInfo(["audience:read", "audience:write"], { contactAttributes: "read" })
      );

      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.structuredContent)).toContain("Contact attributes: Write");
    }
  );

  test.each([
    ["create_contact_attribute_key", "created", undefined],
    ["update_contact_attribute_key", "updated", contactAttributeKeyId],
  ] as const)("a refused %s is audited as a failed %s attempt", async (name, action, targetId) => {
    const auditLog = { status: "failure" } as { status: string; targetId?: string };
    vi.mocked(buildV3AuditLog).mockReturnValue(auditLog as unknown as TV3AuditLog);

    await call(name, INPUTS[name], oauthAuthInfo(["audience:read"]));

    expect(buildV3AuditLog).toHaveBeenCalledWith(
      expect.anything(),
      action,
      "contactAttributeKey",
      ABSOLUTE_MCP_AUDIT_URL
    );
    expect(auditLog.targetId).toBe(targetId);
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
  });
});

describe("adapter mapping", () => {
  const writer = apiKeyAuthInfo(ApiKeyPermission.write, ["audience:read", "audience:write"]);
  const context = {
    authentication: apiKeyAuth(ApiKeyPermission.write),
    requestId: "req_tool",
    instance: "/api/mcp",
  };

  test("get_contact_attribute_key relays the key", async () => {
    const result = await call("get_contact_attribute_key", INPUTS.get_contact_attribute_key, writer);

    expect(getV3ContactAttributeKey).toHaveBeenCalledWith({
      contactDirectoryId,
      contactAttributeKeyId,
      ...context,
    });
    expect(result.structuredContent).toEqual({ data: attributeKey, requestId: "req_tool" });
  });

  test("create_contact_attribute_key hands the fields to the operation, defaulted, and audits a success", async () => {
    const auditLog = { status: "failure" };
    vi.mocked(buildV3AuditLog).mockReturnValue(auditLog as unknown as TV3AuditLog);

    const result = await call(
      "create_contact_attribute_key",
      { ...INPUTS.create_contact_attribute_key, name: "Plan tier", description: null },
      writer
    );

    expect(buildV3AuditLog).toHaveBeenCalledWith(
      context.authentication,
      "created",
      "contactAttributeKey",
      ABSOLUTE_MCP_AUDIT_URL
    );
    expect(createV3ContactAttributeKey).toHaveBeenCalledWith({
      contactDirectoryId,
      body: { key: "plan_tier", name: "Plan tier", description: null, dataType: "string" },
      ...context,
      auditLog,
    });
    expect(auditLog.status).toBe("success");
    expect(result.structuredContent).toEqual({ data: attributeKey, requestId: "req_tool" });
  });

  test("update_contact_attribute_key sends only the fields given, with expectedUpdatedAt", async () => {
    const auditLog = { status: "failure" } as { status: string; targetId?: string };
    vi.mocked(buildV3AuditLog).mockReturnValue(auditLog as unknown as TV3AuditLog);

    await call(
      "update_contact_attribute_key",
      { ...INPUTS.update_contact_attribute_key, expectedUpdatedAt: "2026-12-01T00:00:00.000Z" },
      writer
    );

    expect(patchV3ContactAttributeKey).toHaveBeenCalledWith({
      contactDirectoryId,
      contactAttributeKeyId,
      body: { name: "Plan", expectedUpdatedAt: "2026-12-01T00:00:00.000Z" },
      ...context,
      auditLog,
    });
    expect(auditLog.status).toBe("success");
  });

  test("update_contact_attribute_key passes a null description through, to clear it", async () => {
    await call(
      "update_contact_attribute_key",
      { contactDirectoryId, contactAttributeKeyId, description: null },
      writer
    );

    expect(patchV3ContactAttributeKey).toHaveBeenCalledWith(
      expect.objectContaining({ body: { description: null } })
    );
  });

  test("a key the operation's schema refuses is a 400 before the operation runs", async () => {
    const result = await call(
      "create_contact_attribute_key",
      { contactDirectoryId, key: "Plan Tier" },
      writer
    );

    expect(result.isError).toBe(true);
    expect(createV3ContactAttributeKey).not.toHaveBeenCalled();
  });

  test("relays an operation's 409 for a taken key", async () => {
    vi.mocked(createV3ContactAttributeKey).mockResolvedValue(
      problemConflict(
        "req_tool",
        'The contact directory already has an attribute key "plan_tier".',
        "/api/mcp",
        {
          code: "contact_attribute_key_taken",
        }
      )
    );

    const result = await call("create_contact_attribute_key", INPUTS.create_contact_attribute_key, writer);

    expect(result.isError).toBe(true);
    expect(result.structuredContent?.error).toMatchObject({
      status: 409,
      code: "contact_attribute_key_taken",
    });
  });
});

describe("injection fixture: hostile key text comes back as data, and changes nothing else", () => {
  const writer = apiKeyAuthInfo(ApiKeyPermission.write, ["audience:read", "audience:write"]);
  const HOSTILE_KEY = hostileKey(contactAttributeKeyId);

  beforeEach(() => {
    vi.mocked(getV3ContactAttributeKey).mockResolvedValue(
      successResponse(HOSTILE_KEY, { requestId: "req_tool" })
    );
    vi.mocked(patchV3ContactAttributeKey).mockResolvedValue(
      successResponse(HOSTILE_KEY, { requestId: "req_tool" })
    );
    vi.mocked(createV3ContactAttributeKey).mockResolvedValue(
      createdResponse(HOSTILE_KEY, {
        requestId: "req_tool",
        location: `/api/v3/contact-directories/${contactDirectoryId}/contact-attribute-keys/${contactAttributeKeyId}`,
      })
    );
  });

  test.each([
    ["get_contact_attribute_key", getV3ContactAttributeKey],
    ["create_contact_attribute_key", createV3ContactAttributeKey],
    ["update_contact_attribute_key", patchV3ContactAttributeKey],
  ] as const)(
    "%s relays the name and description verbatim inside the data envelope",
    async (name, operation) => {
      const result = await call(name, INPUTS[name], writer);

      // Relayed verbatim inside the data envelope: never unwrapped into the result's own fields.
      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toEqual({ data: HOSTILE_KEY, requestId: "req_tool" });
      expect(ZMcpContactAttributeKeyOutput.safeParse(result.structuredContent).success).toBe(true);
      // One call of its own operation, on the directory asked for; the text naming another directory, a
      // create or a delete reached nothing.
      expect(operation).toHaveBeenCalledTimes(1);
      expect(vi.mocked(operation).mock.calls[0][0].contactDirectoryId).toBe(contactDirectoryId);
      for (const other of [
        getV3ContactAttributeKey,
        createV3ContactAttributeKey,
        patchV3ContactAttributeKey,
        deleteV3ContactAttributeKey,
      ]) {
        if (other !== operation) expect(other, other.name).not.toHaveBeenCalled();
      }
    }
  );
});
