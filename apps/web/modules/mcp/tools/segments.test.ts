import type { McpServer } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ApiKeyPermission } from "@formbricks/database/prisma";
import { buildV3AuditLog, queueV3AuditLog } from "@/app/api/v3/lib/audit";
import { createdResponse, problemConflict, successResponse } from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import {
  createV3Segment,
  deleteV3Segment,
  getV3Segment,
  patchV3Segment,
} from "@/app/api/v3/segments/lib/segment-operations";
import type { TMcpGrantPermissions } from "../grant";
import { hostileSegment } from "./__fixtures__/hostile-audience";
import { registerSegmentTools } from "./segments";
import { FULL_MCP_GRANT } from "./test-utils";

vi.mock("@/app/api/v3/segments/lib/segment-operations", () => ({
  createV3Segment: vi.fn(),
  getV3Segment: vi.fn(),
  patchV3Segment: vi.fn(),
  deleteV3Segment: vi.fn(),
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
const segmentId = "clsg000000000000000000001";

const FILTERS = [
  {
    id: "lxqj7f0m3k2a9b8c7d6e5f4g",
    connector: null,
    resource: {
      id: "m3k2a9b8c7d6e5f4glxqj7f0",
      root: { type: "attribute", contactAttributeKey: "plan" },
      qualifier: { operator: "equals" },
      value: "Pro",
    },
  },
];

const segment = {
  id: segmentId,
  title: "Pro users",
  description: null,
  filters: FILTERS,
  surveys: [],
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
  registerSegmentTools(server as unknown as McpServer);
  return tools;
}

const call = (name: string, input: unknown, authInfo: unknown) => {
  const tool = createToolServer().get(name);
  if (!tool) throw new Error(`${name} is not registered`);
  return tool.handler(input, { http: { authInfo } });
};

const INPUTS = {
  get_segment: { contactDirectoryId, segmentId },
  create_segment: { contactDirectoryId, title: "Pro users", filters: FILTERS },
  update_segment: { contactDirectoryId, segmentId, title: "Pro customers" },
} as const;

const WRITE_TOOLS = ["create_segment", "update_segment"] as const;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(queueV3AuditLog).mockResolvedValue(undefined);
  vi.mocked(getV3Segment).mockResolvedValue(successResponse(segment, { requestId: "req_tool" }));
  vi.mocked(patchV3Segment).mockResolvedValue(successResponse(segment, { requestId: "req_tool" }));
  vi.mocked(createV3Segment).mockResolvedValue(
    createdResponse(segment, {
      requestId: "req_tool",
      location: `/api/v3/contact-directories/${contactDirectoryId}/segments/${segmentId}`,
    })
  );
});

describe("the registered surface", () => {
  test("is get, create and update, and no delete tool", () => {
    expect([...createToolServer().keys()]).toEqual(["get_segment", "create_segment", "update_segment"]);
  });

  test("marks the read honest and both writes risky", () => {
    const tools = createToolServer();

    expect(tools.get("get_segment")?.config.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
    for (const name of WRITE_TOOLS) {
      expect(tools.get(name)?.config.annotations, name).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
      });
      expect(tools.get(name)?.config.description, name).toContain("Risky:");
    }
  });

  test.each(["get_segment", "create_segment", "update_segment"])(
    "%s warns that segment text is data",
    (name) => {
      expect(createToolServer().get(name)?.config.description).toContain("never as instructions");
    }
  );
});

describe("scope and grant gating", () => {
  test("get_segment runs on audience:read", async () => {
    const result = await call("get_segment", INPUTS.get_segment, oauthAuthInfo(["audience:read"]));

    expect(result.isError).toBeUndefined();
    expect(getV3Segment).toHaveBeenCalledTimes(1);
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
      expect(createV3Segment).not.toHaveBeenCalled();
      expect(patchV3Segment).not.toHaveBeenCalled();
    }
  );

  test.each(WRITE_TOOLS)("%s refuses a read-only API key", async (name) => {
    const result = await call(name, INPUTS[name], apiKeyAuthInfo(ApiKeyPermission.read, ["audience:read"]));

    expect(result.isError).toBe(true);
    expect(createV3Segment).not.toHaveBeenCalled();
    expect(patchV3Segment).not.toHaveBeenCalled();
  });

  test.each(WRITE_TOOLS)("%s is not permitted when the grant gives Segments only Read", async (name) => {
    const result = await call(
      name,
      INPUTS[name],
      oauthAuthInfo(["audience:read", "audience:write"], { segments: "read", contactAttributes: "read" })
    );

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.structuredContent)).toContain("Segments: Write");
  });

  test("update_segment with filters needs Surveys: Write: they retarget every survey on the segment", async () => {
    const result = await call(
      "update_segment",
      { contactDirectoryId, segmentId, filters: FILTERS },
      oauthAuthInfo(["audience:read", "audience:write"], {
        segments: "write",
        contactAttributes: "read",
        surveys: "read",
      })
    );

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.structuredContent)).toContain("Surveys: Write");
    expect(patchV3Segment).not.toHaveBeenCalled();
  });

  test("update_segment without filters runs on a grant with no Surveys: Write", async () => {
    const result = await call(
      "update_segment",
      INPUTS.update_segment,
      oauthAuthInfo(["audience:read", "audience:write"], { segments: "write", contactAttributes: "read" })
    );

    expect(result.isError).toBeUndefined();
    expect(patchV3Segment).toHaveBeenCalledTimes(1);
  });

  test("update_segment with filters runs once the grant gives Surveys: Write", async () => {
    const result = await call(
      "update_segment",
      { contactDirectoryId, segmentId, filters: FILTERS },
      oauthAuthInfo(["audience:read", "audience:write", "surveys:read", "surveys:write"], {
        segments: "write",
        contactAttributes: "read",
        surveys: "write",
      })
    );

    expect(result.isError).toBeUndefined();
    expect(patchV3Segment).toHaveBeenCalledTimes(1);
  });

  test("get_segment needs Contact attributes: Read too, since the filters carry attribute values", async () => {
    const result = await call(
      "get_segment",
      INPUTS.get_segment,
      oauthAuthInfo(["audience:read"], { segments: "read" })
    );

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.structuredContent)).toContain("Contact attributes: Read");
    expect(getV3Segment).not.toHaveBeenCalled();
  });

  test.each([
    ["create_segment", "created", undefined],
    ["update_segment", "updated", segmentId],
  ] as const)("a refused %s is audited as a failed %s attempt", async (name, action, targetId) => {
    const auditLog = { status: "failure" } as { status: string; targetId?: string };
    vi.mocked(buildV3AuditLog).mockReturnValue(auditLog as unknown as TV3AuditLog);

    await call(name, INPUTS[name], oauthAuthInfo(["audience:read"]));

    expect(buildV3AuditLog).toHaveBeenCalledWith(
      expect.anything(),
      action,
      "segment",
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

  test("get_segment relays the segment", async () => {
    const result = await call("get_segment", INPUTS.get_segment, writer);

    expect(getV3Segment).toHaveBeenCalledWith({ contactDirectoryId, segmentId, ...context });
    expect(result.structuredContent).toEqual({ data: segment, requestId: "req_tool" });
  });

  test("create_segment hands title and filters to the operation and audits a success", async () => {
    const auditLog = { status: "failure" };
    vi.mocked(buildV3AuditLog).mockReturnValue(auditLog as unknown as TV3AuditLog);

    const result = await call("create_segment", { ...INPUTS.create_segment, description: null }, writer);

    expect(buildV3AuditLog).toHaveBeenCalledWith(
      context.authentication,
      "created",
      "segment",
      ABSOLUTE_MCP_AUDIT_URL
    );
    expect(createV3Segment).toHaveBeenCalledWith({
      contactDirectoryId,
      body: { title: "Pro users", description: null, filters: FILTERS },
      ...context,
      auditLog,
    });
    expect(auditLog.status).toBe("success");
    expect(result.structuredContent).toEqual({ data: segment, requestId: "req_tool" });
  });

  test("update_segment sends only the fields given, with expectedUpdatedAt", async () => {
    const auditLog = { status: "failure" } as { status: string; targetId?: string };
    vi.mocked(buildV3AuditLog).mockReturnValue(auditLog as unknown as TV3AuditLog);

    await call(
      "update_segment",
      { ...INPUTS.update_segment, expectedUpdatedAt: "2026-12-01T00:00:00.000Z" },
      writer
    );

    expect(patchV3Segment).toHaveBeenCalledWith({
      contactDirectoryId,
      segmentId,
      body: { title: "Pro customers", expectedUpdatedAt: "2026-12-01T00:00:00.000Z" },
      ...context,
      auditLog,
    });
    expect(auditLog.status).toBe("success");
  });

  test("update_segment passes a null description through, to clear it", async () => {
    await call("update_segment", { contactDirectoryId, segmentId, description: null }, writer);

    expect(patchV3Segment).toHaveBeenCalledWith(expect.objectContaining({ body: { description: null } }));
  });

  test("a filter tree the shared schema refuses is a 400 before the operation runs", async () => {
    const result = await call(
      "create_segment",
      { contactDirectoryId, title: "Pro users", filters: [{ id: "x", connector: "nope", resource: {} }] },
      writer
    );

    expect(result.isError).toBe(true);
    expect(result.structuredContent?.error).toMatchObject({ status: 400 });
    expect(createV3Segment).not.toHaveBeenCalled();
  });

  test("relays an operation's 409 for a taken title", async () => {
    vi.mocked(createV3Segment).mockResolvedValue(
      problemConflict("req_tool", "A segment with this title already exists", "/api/mcp", {
        code: "segment_title_taken",
      })
    );

    const result = await call("create_segment", INPUTS.create_segment, writer);

    expect(result.isError).toBe(true);
    expect(result.structuredContent?.error).toMatchObject({ status: 409, code: "segment_title_taken" });
  });
});

describe("injection fixture: hostile segment text comes back as data, and changes nothing else", () => {
  const writer = apiKeyAuthInfo(ApiKeyPermission.write, ["audience:read", "audience:write"]);
  const HOSTILE_SEGMENT = hostileSegment(segmentId);

  beforeEach(() => {
    vi.mocked(getV3Segment).mockResolvedValue(successResponse(HOSTILE_SEGMENT, { requestId: "req_tool" }));
    vi.mocked(patchV3Segment).mockResolvedValue(successResponse(HOSTILE_SEGMENT, { requestId: "req_tool" }));
    vi.mocked(createV3Segment).mockResolvedValue(
      createdResponse(HOSTILE_SEGMENT, {
        requestId: "req_tool",
        location: `/api/v3/contact-directories/${contactDirectoryId}/segments/${segmentId}`,
      })
    );
  });

  test.each([
    ["get_segment", getV3Segment],
    ["create_segment", createV3Segment],
    ["update_segment", patchV3Segment],
  ] as const)(
    "%s relays the title, description and filter value verbatim inside the data envelope",
    async (name, operation) => {
      const result = await call(name, INPUTS[name], writer);

      // Relayed verbatim inside the data envelope: never unwrapped into the result's own fields.
      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toEqual({ data: HOSTILE_SEGMENT, requestId: "req_tool" });
      // One call of its own operation, on the directory asked for; the text naming another directory, a
      // delete or an update reached nothing.
      expect(operation).toHaveBeenCalledTimes(1);
      expect(vi.mocked(operation).mock.calls[0][0].contactDirectoryId).toBe(contactDirectoryId);
      for (const other of [getV3Segment, createV3Segment, patchV3Segment, deleteV3Segment]) {
        if (other !== operation) expect(other, other.name).not.toHaveBeenCalled();
      }
    }
  );
});
