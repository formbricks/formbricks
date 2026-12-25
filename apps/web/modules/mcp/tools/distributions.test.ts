import { beforeEach, describe, expect, test, vi } from "vitest";
import { ApiKeyPermission } from "@formbricks/database/prisma";
import { noContentResponse, successListResponse, successResponse } from "@/app/api/v3/lib/response";
import {
  createV3SurveyDistribution,
  deleteV3SurveyDistribution,
  getV3SurveyDistribution,
  listV3SurveyDistributions,
  moveV3SurveyDistribution,
  updateV3SurveyDistribution,
} from "@/app/api/v3/surveys/[surveyId]/distributions/lib/operations";
import { registerSurveyDistributionTools } from "./distributions";

vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

vi.mock("@/app/api/v3/surveys/[surveyId]/distributions/lib/operations", () => ({
  createV3SurveyDistribution: vi.fn(),
  deleteV3SurveyDistribution: vi.fn(),
  getV3SurveyDistribution: vi.fn(),
  listV3SurveyDistributions: vi.fn(),
  moveV3SurveyDistribution: vi.fn(),
  updateV3SurveyDistribution: vi.fn(),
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
const DISTRIBUTION_ID = "cldi000000000000000000001";

const distribution = {
  id: DISTRIBUTION_ID,
  surveyId: SURVEY_ID,
  name: "Newsletter",
  type: "link",
  status: "draft",
  isSurveyLink: false,
  link: `https://app.formbricks.com/s/${DISTRIBUTION_ID}`,
  access: "anyone",
  hasPin: false,
  isVerifyEmailEnabled: false,
  recaptcha: null,
  finishLater: null,
  shareCard: {},
  slug: null,
  stats: { opens: 0, responses: 0, completedResponses: 0, completionRate: 0, invites: 0 },
  createdAt: "2026-12-21T09:00:00.000Z",
  updatedAt: "2026-12-21T09:00:00.000Z",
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
  registerSurveyDistributionTools(server as never);
  return tools;
};

const contextOf = (authInfo: unknown) => ({ http: { authInfo }, mcpReq: { method: "tools/call" } }) as never;

const call = async (name: string, input: unknown, authInfo: unknown) => {
  const tool = createToolServer().get(name);
  if (!tool) throw new Error(`${name} is not registered`);
  return await tool.handler(input, contextOf(authInfo));
};

const ids = { surveyId: SURVEY_ID, distributionId: DISTRIBUTION_ID };
const MOVES = ["publish", "pause", "resume", "archive", "unarchive"] as const;

const ALL_INPUTS: Record<string, Record<string, unknown>> = {
  list_survey_distributions: { surveyId: SURVEY_ID },
  get_survey_distribution: ids,
  create_survey_distribution: { surveyId: SURVEY_ID, name: "Newsletter", type: "link" },
  update_survey_distribution: { ...ids, name: "Footer" },
  delete_survey_distribution: { ...ids, confirm: true },
  ...Object.fromEntries(MOVES.map((move) => [`${move}_survey_distribution`, ids])),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listV3SurveyDistributions).mockResolvedValue(
    successListResponse([distribution], { limit: 20, nextCursor: null, totalCount: null }, { requestId: "r" })
  );
  vi.mocked(getV3SurveyDistribution).mockResolvedValue(successResponse(distribution, { requestId: "r" }));
  vi.mocked(createV3SurveyDistribution).mockResolvedValue(
    successResponse(distribution, { requestId: "r", status: 201 })
  );
  vi.mocked(updateV3SurveyDistribution).mockResolvedValue(successResponse(distribution, { requestId: "r" }));
  vi.mocked(moveV3SurveyDistribution).mockResolvedValue(successResponse(distribution, { requestId: "r" }));
  vi.mocked(deleteV3SurveyDistribution).mockResolvedValue(noContentResponse({ requestId: "r" }));
});

describe("the registered surface", () => {
  test("is exactly one tool per v3 distribution operation", () => {
    expect([...createToolServer().keys()].sort()).toEqual(Object.keys(ALL_INPUTS).sort());
  });
});

describe("the permission gate", () => {
  test("a token without the surveys scope reaches no distribution tool", async () => {
    for (const [name, input] of Object.entries(ALL_INPUTS)) {
      const result = await call(name, input, apiKeyAuthInfo(["responses:read", "responses:write"]));
      expect(result.isError, `${name} answered a responses-scoped token`).toBe(true);
    }
    expect(listV3SurveyDistributions).not.toHaveBeenCalled();
  });

  test("a grant with Surveys at Read reads but changes nothing", async () => {
    const readOnly = oauthAuthInfo(["surveys:read", "surveys:write"], { surveys: "read" });

    for (const name of ["list_survey_distributions", "get_survey_distribution"]) {
      expect((await call(name, ALL_INPUTS[name], readOnly)).isError, name).toBeFalsy();
    }
    for (const [name, input] of Object.entries(ALL_INPUTS)) {
      if (name.startsWith("list_") || name.startsWith("get_")) continue;
      expect((await call(name, input, readOnly)).isError, `${name} answered a read grant`).toBe(true);
    }
    expect(createV3SurveyDistribution).not.toHaveBeenCalled();
    expect(updateV3SurveyDistribution).not.toHaveBeenCalled();
    expect(moveV3SurveyDistribution).not.toHaveBeenCalled();
    expect(deleteV3SurveyDistribution).not.toHaveBeenCalled();
  });
});

describe("the tools reach the operations", () => {
  const write = apiKeyAuthInfo(["surveys:read", "surveys:write"]);

  test("list filters reach the v3 query in its bracket spelling", async () => {
    await call(
      "list_survey_distributions",
      {
        surveyId: SURVEY_ID,
        status: ["active", "paused"],
        type: ["link"],
        includeTotalCount: true,
        limit: 20,
        sortBy: "createdAt",
      },
      write
    );
    const search = vi.mocked(listV3SurveyDistributions).mock.calls[0][0].searchParams;
    expect(search.get("filter[status][in]")).toBe("active,paused");
    expect(search.get("filter[type][in]")).toBe("link");
    expect(search.get("includeTotalCount")).toBe("true");
    expect(search.get("limit")).toBe("20");
    expect(search.get("sortBy")).toBe("createdAt");
  });

  test("create and update pass the body without the ids", async () => {
    await call(
      "create_survey_distribution",
      { ...ALL_INPUTS.create_survey_distribution, pin: "1234" },
      write
    );
    const finishLater = { enabled: true, duration: "24h" };
    await call("update_survey_distribution", { ...ids, finishLater }, write);

    expect(createV3SurveyDistribution).toHaveBeenCalledWith(
      expect.objectContaining({
        surveyId: SURVEY_ID,
        body: { name: "Newsletter", type: "link", pin: "1234" },
      })
    );
    expect(updateV3SurveyDistribution).toHaveBeenCalledWith(
      expect.objectContaining({ ...ids, body: { finishLater } })
    );
  });

  test("each move tool runs its own move", async () => {
    for (const move of MOVES) {
      await call(`${move}_survey_distribution`, ids, write);
    }
    expect(vi.mocked(moveV3SurveyDistribution).mock.calls.map(([args]) => args.action)).toEqual([...MOVES]);
  });

  test("delete asks first when the client can, and runs with confirm where it can't", async () => {
    const canAsk = {
      http: { authInfo: oauthAuthInfo(["surveys:read", "surveys:write"], { surveys: "write" }) },
      mcpReq: {
        method: "tools/call",
        envelope: { "io.modelcontextprotocol/clientCapabilities": { elicitation: {} } },
      },
    } as never;
    const asked = await createToolServer()
      .get("delete_survey_distribution")
      ?.handler({ ...ids, confirm: true }, canAsk);
    expect(asked).not.toHaveProperty("structuredContent.data");
    expect(deleteV3SurveyDistribution).not.toHaveBeenCalled();

    await call("delete_survey_distribution", ALL_INPUTS.delete_survey_distribution, write);
    expect(deleteV3SurveyDistribution).toHaveBeenCalledWith(expect.objectContaining(ids));
  });
});
