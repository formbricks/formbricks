import { beforeEach, describe, expect, test, vi } from "vitest";
import { ApiKeyPermission } from "@formbricks/database/prisma";
import { noContentResponse, successListResponse, successResponse } from "@/app/api/v3/lib/response";
import {
  createV3SurveyInvites,
  deleteV3SurveyInvite,
  getV3SurveyInvite,
  listV3SurveyInvites,
  revokeV3SurveyInvite,
  updateV3SurveyInvite,
} from "@/app/api/v3/surveys/[surveyId]/invites/lib/operations";
import { SURVEY_INVITES_MAX_ROWS_PER_MCP_CREATE } from "@/modules/survey-invites/lib/limits";
import { registerSurveyInviteTools } from "./invites";

vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

vi.mock("@/app/api/v3/surveys/[surveyId]/invites/lib/operations", () => ({
  createV3SurveyInvites: vi.fn(),
  deleteV3SurveyInvite: vi.fn(),
  getV3SurveyInvite: vi.fn(),
  listV3SurveyInvites: vi.fn(),
  revokeV3SurveyInvite: vi.fn(),
  updateV3SurveyInvite: vi.fn(),
}));
vi.mock("@/app/api/v3/lib/audit", () => ({
  buildV3AuditLog: vi.fn(),
  queueV3AuditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })) },
}));

const WORKSPACE_ID = "clws000000000000000000001";
const SURVEY_ID = "clsv000000000000000000001";
const INVITE_ID = "clin000000000000000000001";
const LINK_ID = "clli000000000000000000001";

const invite = {
  id: INVITE_ID,
  surveyId: SURVEY_ID,
  distributionId: LINK_ID,
  status: "created",
  link: "https://app.formbricks.com/i/Q8xT2mVb7LpZ4nRc9KdWfA",
  externalReference: "order-1",
  embeddedData: { agent: "Dana" },
  contactId: null,
  expiresAt: null,
  openedAt: null,
  startedAt: null,
  completedAt: null,
  revokedAt: null,
  source: "api",
  workflowId: null,
  createdAt: "2026-12-04T09:00:00.000Z",
  updatedAt: "2026-12-04T09:00:00.000Z",
};

const apiKeyAuthInfo = (scopes: string[]) => ({
  token: "key_1",
  clientId: "key_1",
  scopes,
  extra: {
    formbricksAuthentication: {
      type: "apiKey" as const,
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: false, write: false } },
      workspacePermissions: [
        { workspaceId: WORKSPACE_ID, workspaceName: "W", permission: ApiKeyPermission.write },
      ],
    },
    requestId: "req_tool",
    authMethod: "apiKey",
  },
});

/** An OAuth caller, which unlike an API key has a grant to withhold a permission with. */
const oauthAuthInfo = (scopes: string[], permissions: Record<string, string>) => ({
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

type TRegisteredTool = {
  config: Record<string, unknown>;
  handler: (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
};

const createToolServer = () => {
  const tools = new Map<string, TRegisteredTool>();
  const server = {
    registerTool: vi.fn((name: string, config: Record<string, unknown>, handler: never) => {
      tools.set(name, { config, handler });
    }),
  };
  registerSurveyInviteTools(server as never);
  return tools;
};

const contextOf = (authInfo: unknown) => ({ http: { authInfo }, mcpReq: { method: "tools/call" } }) as never;

const call = async (name: string, input: unknown, authInfo: unknown) => {
  const tool = createToolServer().get(name);
  if (!tool) throw new Error(`${name} is not registered`);
  return await tool.handler(input, contextOf(authInfo));
};

const ALL_INPUTS: Record<string, Record<string, unknown>> = {
  list_survey_invites: { surveyId: SURVEY_ID },
  get_survey_invite: { surveyId: SURVEY_ID, inviteId: INVITE_ID },
  create_survey_invites: { surveyId: SURVEY_ID, distributionId: LINK_ID, invites: [{}] },
  update_survey_invite: { surveyId: SURVEY_ID, inviteId: INVITE_ID, expiresAt: null },
  revoke_survey_invite: { surveyId: SURVEY_ID, inviteId: INVITE_ID, confirm: true },
  delete_survey_invite: { surveyId: SURVEY_ID, inviteId: INVITE_ID, confirm: true },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listV3SurveyInvites).mockResolvedValue(
    successListResponse([invite], { limit: 20, nextCursor: null, totalCount: null }, { requestId: "req" })
  );
  vi.mocked(getV3SurveyInvite).mockResolvedValue(successResponse(invite, { requestId: "req" }));
  vi.mocked(createV3SurveyInvites).mockResolvedValue(
    successResponse([{ ...invite, created: true }], { requestId: "req", status: 201 })
  );
  vi.mocked(updateV3SurveyInvite).mockResolvedValue(successResponse(invite, { requestId: "req" }));
  vi.mocked(revokeV3SurveyInvite).mockResolvedValue(successResponse(invite, { requestId: "req" }));
  vi.mocked(deleteV3SurveyInvite).mockResolvedValue(noContentResponse({ requestId: "req" }));
});

describe("the registered surface", () => {
  test("is exactly one tool per v3 survey invite operation", () => {
    expect([...createToolServer().keys()].sort()).toEqual(
      [
        "create_survey_invites",
        "delete_survey_invite",
        "get_survey_invite",
        "list_survey_invites",
        "revoke_survey_invite",
        "update_survey_invite",
      ].sort()
    );
  });

  test("the tools that return a link warn that it lets its holder answer for the invitee", () => {
    const tools = createToolServer();
    for (const name of ["create_survey_invites", "get_survey_invite"]) {
      expect(String(tools.get(name)?.config.description), name).toMatch(/answer once in the invitee's place/);
    }
  });
});

describe("the permission gate", () => {
  test("a token without the surveys scope reaches no invite tool", async () => {
    for (const [name, input] of Object.entries(ALL_INPUTS)) {
      const result = await call(name, input, apiKeyAuthInfo(["responses:read", "responses:write"]));
      expect(result.isError, `${name} answered a responses-scoped token`).toBe(true);
    }
    expect(listV3SurveyInvites).not.toHaveBeenCalled();
    expect(getV3SurveyInvite).not.toHaveBeenCalled();
  });

  test("a grant with Invites at Read reads but can't make, change, revoke or delete", async () => {
    const readOnly = oauthAuthInfo(["surveys:read", "surveys:write"], { invites: "read" });

    expect((await call("list_survey_invites", ALL_INPUTS.list_survey_invites, readOnly)).isError).toBeFalsy();
    expect((await call("get_survey_invite", ALL_INPUTS.get_survey_invite, readOnly)).isError).toBeFalsy();
    for (const name of [
      "create_survey_invites",
      "update_survey_invite",
      "revoke_survey_invite",
      "delete_survey_invite",
    ]) {
      const result = await call(name, ALL_INPUTS[name], readOnly);
      expect(result.isError, `${name} answered a read grant`).toBe(true);
    }

    expect(createV3SurveyInvites).not.toHaveBeenCalled();
    expect(updateV3SurveyInvite).not.toHaveBeenCalled();
    expect(revokeV3SurveyInvite).not.toHaveBeenCalled();
    expect(deleteV3SurveyInvite).not.toHaveBeenCalled();
  });

  test("a grant with Surveys but not Invites reaches no invite tool", async () => {
    const surveysOnly = oauthAuthInfo(["surveys:read", "surveys:write"], { surveys: "write" });
    for (const [name, input] of Object.entries(ALL_INPUTS)) {
      expect((await call(name, input, surveysOnly)).isError, name).toBe(true);
    }
  });
});

describe("the link only with Invites at Write", () => {
  const dataOf = (result: Record<string, unknown>) => (result.structuredContent as { data: unknown }).data;

  test("a read grant gets every field and link: null, from get and from list", async () => {
    const readOnly = oauthAuthInfo(["surveys:read"], { invites: "read" });

    expect(dataOf(await call("get_survey_invite", ALL_INPUTS.get_survey_invite, readOnly))).toEqual({
      ...invite,
      link: null,
    });
    expect(dataOf(await call("list_survey_invites", ALL_INPUTS.list_survey_invites, readOnly))).toEqual([
      { ...invite, link: null },
    ]);
  });

  test("a write grant gets the link the operation returned", async () => {
    const write = oauthAuthInfo(["surveys:read", "surveys:write"], { invites: "write" });
    expect(dataOf(await call("get_survey_invite", ALL_INPUTS.get_survey_invite, write))).toEqual(invite);
  });
});

describe("the tools reach the operations", () => {
  const write = apiKeyAuthInfo(["surveys:read", "surveys:write"]);

  test("create takes the MCP row limit and the body, and makes the invite with source api", async () => {
    await call(
      "create_survey_invites",
      { ...ALL_INPUTS.create_survey_invites, onContactNotFound: "reject" },
      write
    );
    expect(createV3SurveyInvites).toHaveBeenCalledWith(
      expect.objectContaining({
        surveyId: SURVEY_ID,
        body: { distributionId: LINK_ID, invites: [{}], onContactNotFound: "reject" },
        maxRows: SURVEY_INVITES_MAX_ROWS_PER_MCP_CREATE,
      })
    );
  });

  test("list filters reach the v3 query in its bracket spelling, one key per reference", async () => {
    await call(
      "list_survey_invites",
      {
        surveyId: SURVEY_ID,
        status: ["opened", "expired"],
        externalReference: ["a,b", "c"],
        distributionId: LINK_ID,
        includeTotalCount: true,
        limit: 20,
        sortBy: "-createdAt",
      },
      write
    );
    const search = vi.mocked(listV3SurveyInvites).mock.calls[0][0].searchParams;
    expect(search.get("filter[status][in]")).toBe("opened,expired");
    expect(search.getAll("filter[externalReference][in]")).toEqual(["a,b", "c"]);
    expect(search.get("distributionId")).toBe(LINK_ID);
    expect(search.get("includeTotalCount")).toBe("true");
    expect(search.get("limit")).toBe("20");
  });

  test("revoke and delete ask first when the client can, and run with confirm where it can't", async () => {
    const canAsk = {
      http: { authInfo: oauthAuthInfo(["surveys:read", "surveys:write"], { invites: "write" }) },
      mcpReq: {
        method: "tools/call",
        envelope: { "io.modelcontextprotocol/clientCapabilities": { elicitation: {} } },
      },
    } as never;
    const tools = createToolServer();
    for (const name of ["revoke_survey_invite", "delete_survey_invite"]) {
      const asked = await tools.get(name)?.handler({ ...ALL_INPUTS[name], confirm: true }, canAsk);
      expect(asked, name).not.toHaveProperty("structuredContent.data");
    }
    expect(revokeV3SurveyInvite).not.toHaveBeenCalled();
    expect(deleteV3SurveyInvite).not.toHaveBeenCalled();

    await call("revoke_survey_invite", ALL_INPUTS.revoke_survey_invite, write);
    await call("delete_survey_invite", ALL_INPUTS.delete_survey_invite, write);
    expect(revokeV3SurveyInvite).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId: SURVEY_ID, inviteId: INVITE_ID })
    );
    expect(deleteV3SurveyInvite).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId: SURVEY_ID, inviteId: INVITE_ID })
    );
  });
});
