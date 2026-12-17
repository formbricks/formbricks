import { beforeEach, describe, expect, test, vi } from "vitest";
import { buildV3AuditLog, queueV3AuditLog } from "@/app/api/v3/lib/audit";
import { problemForbidden, successListResponse, successResponse } from "@/app/api/v3/lib/response";
import { getV3WorkspaceCustomCss, patchV3WorkspaceCustomCss } from "@/app/api/v3/workspaces/lib/custom-css";
import { listV3Workspaces } from "@/app/api/v3/workspaces/lib/operations";
import { MCP_READ_SCOPES } from "@/modules/auth/lib/oauth-urls";
import { ZMcpListWorkspacesInput, ZMcpPatchWorkspaceCustomCssInput } from "./schemas";
import { FULL_MCP_GRANT, type TToolHandler } from "./test-utils";
import { ZMcpWorkspaceCustomCssOutput, registerWorkspaceTools } from "./workspaces";

vi.mock("@/app/api/v3/workspaces/lib/operations", () => ({
  listV3Workspaces: vi.fn(),
}));

vi.mock("@/app/api/v3/workspaces/lib/custom-css", () => ({
  getV3WorkspaceCustomCss: vi.fn(),
  patchV3WorkspaceCustomCss: vi.fn(),
}));

vi.mock("@/app/api/v3/lib/audit", () => ({
  buildV3AuditLog: vi.fn(),
  queueV3AuditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn() })) },
}));

const oauthSession = {
  user: { id: "user_1", email: "person@example.com", name: "Person" },
  expires: "2026-07-01T00:00:00.000Z",
};

const readAuthInfo = {
  token: "oauth:user_1:client_1",
  clientId: "client_1",
  scopes: ["surveys:read"],
  extra: {
    formbricksAuthentication: oauthSession,
    requestId: "req_tool",
    authMethod: "oauth",
    grant: FULL_MCP_GRANT,
  },
};

const writeOnlyAuthInfo = { ...readAuthInfo, scopes: ["surveys:write"] };
const feedbackReadAuthInfo = { ...readAuthInfo, scopes: ["feedbackRecords:read"] };
const workflowReadAuthInfo = { ...readAuthInfo, scopes: ["workflows:read"] };
const dashboardsReadAuthInfo = { ...readAuthInfo, scopes: ["dashboards:read"] };

function createToolServer() {
  const tools = new Map<string, { config: Record<string, unknown>; handler: TToolHandler }>();
  const server = {
    registerTool: vi.fn((name: string, config: Record<string, unknown>, handler: TToolHandler) => {
      tools.set(name, { config, handler });
    }),
  };
  registerWorkspaceTools(server as unknown as Parameters<typeof registerWorkspaceTools>[0]);
  return { server, tools };
}

describe("registerWorkspaceTools", () => {
  beforeEach(() => vi.clearAllMocks());

  test("registers list_workspaces as a read-only tool", () => {
    const { tools } = createToolServer();
    const tool = tools.get("list_workspaces");
    expect(tool).toBeDefined();
    expect(tool!.config.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });

  test("calls the v3 list-workspaces operation and returns structured content, contact directory included", async () => {
    const { tools } = createToolServer();
    vi.mocked(listV3Workspaces).mockResolvedValue(
      successListResponse(
        [{ id: "w1", name: "Alpha", organizationId: "org_1", contactDirectoryId: "dir_1" }],
        { limit: 20, nextCursor: "next" },
        { requestId: "req_tool" }
      )
    );

    const result = await tools
      .get("list_workspaces")!
      .handler({ limit: 20, cursor: "prev" }, { http: { authInfo: readAuthInfo } });

    expect(listV3Workspaces).toHaveBeenCalledWith(
      expect.objectContaining({
        authentication: oauthSession,
        query: { limit: 20, cursor: "prev" },
        requestId: "req_tool",
        instance: "/api/mcp",
      })
    );
    expect(result.structuredContent).toEqual({
      data: [{ id: "w1", name: "Alpha", organizationId: "org_1", contactDirectoryId: "dir_1" }],
      meta: { limit: 20, nextCursor: "next" },
      requestId: "req_tool",
    });
  });

  test("takes only a page: a zero-argument call defaults it, and an unknown key or oversized page is refused", () => {
    expect(ZMcpListWorkspacesInput.parse({})).toEqual({ limit: 50 });
    expect(ZMcpListWorkspacesInput.safeParse({ workspaceId: "w1" }).success).toBe(false);
    expect(ZMcpListWorkspacesInput.safeParse({ limit: 101 }).success).toBe(false);
  });

  test("returns an insufficient-scope error without any read scope (and skips the operation)", async () => {
    const { tools } = createToolServer();

    const result = await tools.get("list_workspaces")!.handler({}, { http: { authInfo: writeOnlyAuthInfo } });

    expect(listV3Workspaces).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({ status: 403 });
  });

  // Workspace discovery is the prerequisite for the feedback-record tools too, so a token scoped only
  // to feedbackRecords:read must be able to resolve its workspaceId.
  test("allows a feedbackRecords-only token to discover workspaces", async () => {
    const { tools } = createToolServer();
    vi.mocked(listV3Workspaces).mockResolvedValue(
      successListResponse([], { limit: 50, nextCursor: null }, { requestId: "req_tool" })
    );

    const result = await tools
      .get("list_workspaces")!
      .handler({}, { http: { authInfo: feedbackReadAuthInfo } });

    expect(listV3Workspaces).toHaveBeenCalled();
    expect(result.isError).toBeUndefined();
  });

  // Same for the workflow tools: auth.ts admits a token holding only workflows:read, so it must be
  // able to resolve the workspaceId every workflow tool requires.
  test("allows a workflows-only token to discover workspaces", async () => {
    const { tools } = createToolServer();
    vi.mocked(listV3Workspaces).mockResolvedValue(
      successListResponse([], { limit: 50, nextCursor: null }, { requestId: "req_tool" })
    );

    const result = await tools
      .get("list_workspaces")!
      .handler({}, { http: { authInfo: workflowReadAuthInfo } });

    expect(listV3Workspaces).toHaveBeenCalled();
    expect(result.isError).toBeUndefined();
  });

  // ENG-6581: an app granted only dashboard access still needs a workspaceId for every chart and
  // dashboard tool.
  test("allows a dashboards-only token to discover workspaces", async () => {
    const { tools } = createToolServer();
    vi.mocked(listV3Workspaces).mockResolvedValue(
      successListResponse([], { limit: 50, nextCursor: null }, { requestId: "req_tool" })
    );

    const result = await tools
      .get("list_workspaces")!
      .handler({}, { http: { authInfo: dashboardsReadAuthInfo } });

    expect(listV3Workspaces).toHaveBeenCalled();
    expect(result.isError).toBeUndefined();
  });

  // list_workspaces declares one permission per scope family by hand. This walks every family's read
  // scope, so a new family fails here until discovery declares a permission for it.
  test.each([...MCP_READ_SCOPES])("allows a token holding only %s to discover workspaces", async (scope) => {
    const { tools } = createToolServer();
    vi.mocked(listV3Workspaces).mockResolvedValue(
      successListResponse([], { limit: 50, nextCursor: null }, { requestId: "req_tool" })
    );

    const result = await tools
      .get("list_workspaces")!
      .handler({}, { http: { authInfo: { ...readAuthInfo, scopes: [scope] } } });

    expect(listV3Workspaces).toHaveBeenCalled();
    expect(result.isError).toBeUndefined();
  });

  // ENG-7151: each Audience permission is a usable grant on its own (an agent given only Segments: Read
  // still needs a workspaceId), so discovery lists all four, not one per family.
  test.each(["contacts", "contactAttributes", "segments", "actionClasses"] as const)(
    "allows a grant giving only %s: Read to discover workspaces",
    async (permission) => {
      const { tools } = createToolServer();
      vi.mocked(listV3Workspaces).mockResolvedValue(
        successListResponse([], { limit: 50, nextCursor: null }, { requestId: "req_tool" })
      );
      const authInfo = {
        ...readAuthInfo,
        scopes: ["audience:read"],
        extra: { ...readAuthInfo.extra, grant: { access: "all", permissions: { [permission]: "read" } } },
      };

      const result = await tools.get("list_workspaces")!.handler({}, { http: { authInfo } });

      expect(listV3Workspaces).toHaveBeenCalled();
      expect(result.isError).toBeUndefined();
    }
  );
});

describe("workspace custom CSS tools (ENG-3641)", () => {
  const workspaceId = "tz4a98xxat96iws9zmbrgj3a";
  const resource = {
    workspaceId,
    customCss: { light: "a{}", dark: null },
    previous: null,
    status: "ok",
    canEdit: true,
    planAllowed: true,
  };
  const warning = {
    code: "import_removed",
    scope: "workspace",
    appearance: "light",
    line: 1,
    column: 1,
    reason: "@import is not supported",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(buildV3AuditLog).mockReturnValue({ status: "failure" } as never);
  });

  test("registers the narrow custom CSS tools beside workspace discovery", () => {
    const { tools } = createToolServer();

    expect([...tools.keys()]).toEqual([
      "list_workspaces",
      "get_workspace_custom_css",
      "patch_workspace_custom_css",
    ]);
    expect(tools.get("get_workspace_custom_css")!.config.annotations).toMatchObject({ readOnlyHint: true });
    expect(tools.get("patch_workspace_custom_css")!.config.annotations).toMatchObject({
      readOnlyHint: false,
    });
    expect(tools.get("get_workspace_custom_css")!.config.outputSchema).toBe(ZMcpWorkspaceCustomCssOutput);
  });

  test("both are deprecated in favour of the brand kit tools, warning the CSS may be shared (ENG-7674)", () => {
    const { tools } = createToolServer();
    for (const name of ["get_workspace_custom_css", "patch_workspace_custom_css"]) {
      const description = tools.get(name)!.config.description as string;
      expect(description, name).toMatch(/^Deprecated: use (get|patch)_brand_kit/);
      expect(description, name).toContain("default brand kit");
      expect(description, name).toContain("shared with other workspaces");
    }
  });

  test("get_workspace_custom_css reads through the v3 operation with surveys:read", async () => {
    vi.mocked(getV3WorkspaceCustomCss).mockResolvedValue(
      successResponse(resource, { requestId: "req_tool" })
    );
    const { tools } = createToolServer();

    const result = await tools
      .get("get_workspace_custom_css")!
      .handler({ workspaceId }, { http: { authInfo: readAuthInfo } });

    expect(getV3WorkspaceCustomCss).toHaveBeenCalledWith({
      workspaceId,
      authentication: oauthSession,
      requestId: "req_tool",
      instance: "/api/mcp",
    });
    expect(result.structuredContent).toEqual({ data: resource, requestId: "req_tool" });
    expect(ZMcpWorkspaceCustomCssOutput.safeParse(result.structuredContent).success).toBe(true);
  });

  test("get_workspace_custom_css refuses a token without surveys:read", async () => {
    const { tools } = createToolServer();

    const result = await tools
      .get("get_workspace_custom_css")!
      .handler({ workspaceId }, { http: { authInfo: writeOnlyAuthInfo } });

    expect(getV3WorkspaceCustomCss).not.toHaveBeenCalled();
    expect(result.structuredContent.error).toMatchObject({ status: 403 });
  });

  test("patch_workspace_custom_css saves through the v3 operation, audited, and relays the warnings", async () => {
    vi.mocked(patchV3WorkspaceCustomCss).mockResolvedValue(
      successResponse(resource, { requestId: "req_tool", extensions: { warnings: [warning] } })
    );
    const { tools } = createToolServer();

    const result = await tools
      .get("patch_workspace_custom_css")!
      .handler(
        { workspaceId, customCss: { light: "a{}", dark: null } },
        { http: { authInfo: writeOnlyAuthInfo } }
      );

    expect(patchV3WorkspaceCustomCss).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId,
        body: { customCss: { light: "a{}", dark: null } },
        authentication: oauthSession,
        instance: "/api/mcp",
      })
    );
    expect(result.structuredContent).toEqual({ data: resource, warnings: [warning], requestId: "req_tool" });
    expect(ZMcpWorkspaceCustomCssOutput.safeParse(result.structuredContent).success).toBe(true);
    expect(buildV3AuditLog).toHaveBeenCalledWith(oauthSession, "updated", "workspace", expect.any(String));
    expect(queueV3AuditLog).toHaveBeenCalled();
  });

  test("patch_workspace_custom_css refuses a read-only token and records the refused attempt", async () => {
    const { tools } = createToolServer();

    const result = await tools
      .get("patch_workspace_custom_css")!
      .handler({ workspaceId, customCss: null }, { http: { authInfo: readAuthInfo } });

    expect(patchV3WorkspaceCustomCss).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({ status: 403 });
    expect(queueV3AuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ targetId: workspaceId }),
      "req_tool",
      expect.anything()
    );
  });

  test("the operation's own refusal (a member, not an owner or manager) comes back as a structured error", async () => {
    vi.mocked(patchV3WorkspaceCustomCss).mockResolvedValue(
      problemForbidden(
        "req_tool",
        "Only organization owners and managers can change workspace custom CSS.",
        "/api/mcp"
      )
    );
    const { tools } = createToolServer();

    const result = await tools
      .get("patch_workspace_custom_css")!
      .handler({ workspaceId, customCss: null }, { http: { authInfo: writeOnlyAuthInfo } });

    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({ status: 403, code: "forbidden" });
  });

  test("the input schema is strict and source-only", () => {
    expect(ZMcpPatchWorkspaceCustomCssInput.safeParse({ workspaceId, customCss: null }).success).toBe(true);
    for (const input of [
      { workspaceId, customCss: { light: "a{}", dark: null, compiled: "x" } },
      { workspaceId, customCss: { light: "a{}" } },
      { workspaceId },
      { workspaceId, customCss: null, organizationId: "org_1" },
    ]) {
      expect(ZMcpPatchWorkspaceCustomCssInput.safeParse(input).success).toBe(false);
    }
  });
});
