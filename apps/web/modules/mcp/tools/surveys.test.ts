import { beforeEach, describe, expect, test, vi } from "vitest";
import type { z } from "zod";
import { ApiKeyPermission } from "@formbricks/database/prisma";
import { buildV3AuditLog, queueV3AuditLog, skipV3AuditLog } from "@/app/api/v3/lib/audit";
import { applyV3OperationRateLimit } from "@/app/api/v3/lib/operation-rate-limit";
import {
  createdResponse,
  noContentResponse,
  problemBadRequest,
  problemConfirmationRequired,
  problemConflict,
  problemForbidden,
  problemProjectionPending,
  problemSurveyHasLinkedCreatives,
  problemTooManyRequests,
  problemVisibilityBlocked,
  successListResponse,
  successResponse,
} from "@/app/api/v3/lib/response";
import { generateV3Survey } from "@/app/api/v3/surveys/generate/operations";
import { importV3SurveyText } from "@/app/api/v3/surveys/import-text/operations";
import {
  archiveV3Survey,
  createV3SurveyResponseFromRawInput,
  deleteV3Survey,
  editV3SurveyBlocksResponse,
  getV3Survey,
  listV3Surveys,
  patchV3SurveyResponse,
  restoreV3Survey,
  setV3SurveyBlockOrderResponse,
  validateV3SurveyFromRawInput,
} from "@/app/api/v3/surveys/lib/operations";
import { changeV3SurveyVisibility, getV3SurveyVisibility } from "@/app/api/v3/surveys/visibility/operations";
import { hostileFilters, hostileSegment } from "./__fixtures__/hostile-audience";
import { ZMcpGetSurveyInput } from "./schemas";
import {
  ZMcpSurveyLifecycleOutput,
  ZMcpSurveyVisibilityChangeOutput,
  ZMcpSurveyVisibilityStateOutput,
} from "./survey-output-schemas";
import { buildListSurveysSearchParams, registerSurveyTools } from "./surveys";
import {
  FULL_MCP_GRANT,
  type TToolHandler,
  type ToolCallEra,
  callToolOverHttp,
  elicitingOAuthContext,
  errorText,
} from "./test-utils";

// Asserted as a shape, not by calling getMcpResourceUrl() here: comparing production's value with
// itself would still pass if it regressed to the bare path "/api/mcp" — the ENG-2173 bug. The
// invariant that matters is that the audit apiUrl is absolute, because the audit schema validates it
// with z.url() and drops the whole event otherwise.
const ABSOLUTE_MCP_AUDIT_URL = expect.stringMatching(/^https?:\/\/[^/]+\/api\/mcp$/);

// vitestSetup stubs createHash, which the sealed confirmation state depends on.
vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

vi.mock("@/app/api/v3/surveys/lib/operations", () => ({
  archiveV3Survey: vi.fn(),
  createV3SurveyResponseFromRawInput: vi.fn(),
  deleteV3Survey: vi.fn(),
  getV3Survey: vi.fn(),
  listV3Surveys: vi.fn(),
  patchV3SurveyResponse: vi.fn(),
  restoreV3Survey: vi.fn(),
  editV3SurveyBlocksResponse: vi.fn(),
  setV3SurveyBlockOrderResponse: vi.fn(),
  // Real behaviour, not a vi.fn: the handler mints insert ids through this before building the
  // `applied` list, so stubbing it out would hide whether the id reaches the caller. The real
  // implementation is covered in app/api/v3/surveys/lib/operations.test.ts.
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

const apiKeyAuth = {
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

const authInfo = {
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
const segmentWriterAuthInfo = { ...authInfo, scopes: [...authInfo.scopes, "audience:read"] };

const readOnlyOAuthAuthInfo = {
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

const writeOnlyOAuthAuthInfo = {
  ...readOnlyOAuthAuthInfo,
  scopes: ["surveys:write"],
};

function createToolServer() {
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

describe("buildListSurveysSearchParams", () => {
  test("applies defensive defaults when optional defaults are not materialized", () => {
    const params = buildListSurveysSearchParams({
      workspaceId: "clxx1234567890123456789012",
    } as unknown as Parameters<typeof buildListSurveysSearchParams>[0]);

    expect(params.get("limit")).toBe("20");
    expect(params.has("includeTotalCount")).toBe(false);
  });

  test("maps structured MCP filters to v3 query parameters", () => {
    const params = buildListSurveysSearchParams({
      workspaceId: "clxx1234567890123456789012",
      limit: 50,
      cursor: "cursor_1",
      includeTotalCount: false,
      sortBy: "updatedAt",
      filter: {
        name: { contains: "Onboarding" },
        status: { in: ["draft", "inProgress", "archived"] },
        type: { in: ["link"] },
      },
    });

    expect(params.get("workspaceId")).toBe("clxx1234567890123456789012");
    expect(params.get("limit")).toBe("50");
    expect(params.get("cursor")).toBe("cursor_1");
    expect(params.get("includeTotalCount")).toBe("false");
    expect(params.get("sortBy")).toBe("updatedAt");
    expect(params.get("filter[name][contains]")).toBe("Onboarding");
    expect(params.getAll("filter[status][in]")).toEqual(["draft", "inProgress", "archived"]);
    expect(params.getAll("filter[type][in]")).toEqual(["link"]);
  });

  test("accepts the archived pseudo-status the v3 list supports", () => {
    const { tools } = createToolServer();
    const schema = tools.get("list_surveys")!.config.inputSchema as z.ZodType;

    expect(
      schema.safeParse({
        workspaceId: "clxx1234567890123456789012",
        filter: { status: { in: ["archived"] } },
      }).success
    ).toBe(true);
  });
});

describe("registerSurveyTools", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(queueV3AuditLog).mockResolvedValue(undefined);
  });

  test("registers survey tools with planning annotations", () => {
    const { server, tools } = createToolServer();

    expect(server.registerTool).toHaveBeenCalledTimes(15);
    expect(tools.get("list_surveys")?.config).toMatchObject({
      title: "List surveys",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    });
    // ENG-7264 #1: a long survey is built a block batch at a time, not in one create call.
    expect(tools.get("create_survey")?.config.description).toContain(
      "add the remaining blocks with edit_survey_blocks `insert` ops"
    );
    expect(tools.get("get_survey")?.config).toMatchObject({
      title: "Get survey",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    });
    expect(tools.get("edit_survey_blocks")?.config).toMatchObject({
      title: "Edit survey blocks",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
    });
    // Idempotent unlike every other survey write: the same order yields the same survey, and an
    // order that already matches performs no write at all.
    expect(tools.get("set_survey_block_order")?.config).toMatchObject({
      title: "Set survey block order",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    });
    expect(tools.get("create_survey")?.config).toMatchObject({
      title: "Create survey",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    });
    expect(
      Object.keys((tools.get("create_survey")!.config.inputSchema as z.ZodObject<z.ZodRawShape>).shape)
    ).toEqual(
      expect.arrayContaining([
        "workspaceId",
        "name",
        "type",
        "status",
        "defaultLanguage",
        "metadata",
        "languages",
        "showLanguageSwitch",
        "autoSelectLanguage",
        "welcomeCard",
        "blocks",
        "endings",
        "hiddenFields",
        "variables",
      ])
    );
    expect(tools.get("validate_survey")?.config).toMatchObject({
      title: "Validate survey",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    });
    expect(
      Object.keys((tools.get("validate_survey")!.config.inputSchema as z.ZodObject<z.ZodRawShape>).shape)
    ).toEqual(expect.arrayContaining(["operation", "surveyId", "data"]));
    expect(tools.get("patch_survey")?.config).toMatchObject({
      title: "Patch survey",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
    });
    expect(tools.get("get_survey_visibility")?.config).toMatchObject({
      title: "Get survey visibility",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    });
    expect(tools.get("set_survey_visibility")?.config).toMatchObject({
      title: "Set survey visibility",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    });
    expect(tools.get("get_survey_visibility")?.config.outputSchema).toBe(ZMcpSurveyVisibilityStateOutput);
    expect(tools.get("set_survey_visibility")?.config.outputSchema).toBe(ZMcpSurveyVisibilityChangeOutput);
    expect(
      ZMcpSurveyVisibilityStateOutput.safeParse({ data: { id: "clxx1234567890123456789012" } }).success
    ).toBe(false);
    expect(
      ZMcpSurveyVisibilityChangeOutput.safeParse({ data: { id: "clxx1234567890123456789012" } }).success
    ).toBe(false);
    expect(tools.get("delete_survey")?.config).toMatchObject({
      title: "Delete survey (deprecated)",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
    });
    // Deprecated in 6.3, removed in 7.0 (ENG-6575): agents are pointed at the reversible archive.
    expect(String(tools.get("delete_survey")?.config.description)).toMatch(
      /^Deprecated: removed in Formbricks 7\.0\. Use archive_survey instead/
    );
    expect(tools.get("archive_survey")?.config).toMatchObject({
      title: "Archive survey",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    });
    expect(tools.get("restore_survey")?.config).toMatchObject({
      title: "Restore survey",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
    });
    // Both advertise the v3 lifecycle ack, and the schema is the one parsed below in the handler tests:
    // deleting the registration's outputSchema or weakening the shared schema fails here.
    expect(tools.get("archive_survey")?.config.outputSchema).toBe(ZMcpSurveyLifecycleOutput);
    expect(tools.get("restore_survey")?.config.outputSchema).toBe(ZMcpSurveyLifecycleOutput);
    // A complete ack: ids are cuid2, so a non-cuid2 id is rejected even when every other field is right.
    const ack = { status: "paused" as const, archivedAt: null };
    expect(
      ZMcpSurveyLifecycleOutput.safeParse({ data: { id: "tz4a98xxat96iws9zmbrgj3a", ...ack } }).success
    ).toBe(true);
    expect(ZMcpSurveyLifecycleOutput.safeParse({ data: { id: "survey_1", ...ack } }).success).toBe(false);
  });

  /**
   * Generation persists nothing, so it is read-only to a client, but it is never idempotent: each call
   * is a fresh model run that spends from the caller's AI budget.
   */
  test("generate_survey is a non-idempotent read that takes the v3 generate body", () => {
    const { tools } = createToolServer();

    expect(tools.get("generate_survey")?.config).toMatchObject({
      title: "Generate survey draft",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    });
    const inputSchema = tools.get("generate_survey")?.config.inputSchema as
      | z.ZodObject<z.ZodRawShape>
      | undefined;
    expect(Object.keys(inputSchema?.shape ?? {}).sort()).toEqual([
      "language",
      "prompt",
      "surveyLanguage",
      "type",
      "workspaceId",
    ]);
    expect(tools.get("generate_survey")?.config.outputSchema).toBeDefined();
  });

  test("generate_survey calls the shared generate operation and returns the draft", async () => {
    const { tools } = createToolServer();
    const draft = {
      language: "en-US",
      payload: { workspaceId: "clxx1234567890123456789012", name: "Onboarding" },
      validation: { valid: true, invalid_params: [], languages: [] },
    };
    vi.mocked(generateV3Survey).mockResolvedValue(successResponse(draft, { requestId: "req_tool" }));
    const input = {
      workspaceId: "clxx1234567890123456789012",
      prompt: "Ask new users what slowed them down during onboarding",
      type: "link",
    };

    const result = await tools.get("generate_survey")!.handler(input, {
      http: { authInfo: writeOnlyOAuthAuthInfo },
    });

    expect(generateV3Survey).toHaveBeenCalledWith({
      body: input,
      authentication: writeOnlyOAuthAuthInfo.extra.formbricksAuthentication,
      requestId: "req_tool",
      instance: "/api/mcp",
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ data: draft, requestId: "req_tool" });
  });

  test("import_survey_text is a non-idempotent read that says it is a fallback (ENG-7264)", () => {
    const { tools } = createToolServer();
    const config = tools.get("import_survey_text")?.config;

    expect(config).toMatchObject({
      title: "Import survey from text",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    });
    expect(config?.description).toContain("Fallback only");
    expect(config?.description).toContain("create_survey and edit_survey_blocks instead");
    // The caps are read from the code, so each must reach the text the agent reads.
    expect(config?.description).toContain("240,000 characters");
    expect(config?.description).toMatch(/up to \d+ seconds/);
    expect(config?.description).toContain("10 calls per 60 seconds");
    const inputSchema = config?.inputSchema as z.ZodObject<z.ZodRawShape> | undefined;
    expect(Object.keys(inputSchema?.shape ?? {}).sort()).toEqual(["name", "text", "workspaceId"]);
    expect(
      inputSchema?.safeParse({ workspaceId: "clxx1234567890123456789012", text: "x".repeat(240_001) }).success
    ).toBe(false);
  });

  test.each([
    { field: "name", value: "n".repeat(200), accepted: true },
    { field: "name", value: "n".repeat(201), accepted: false },
    { field: "text", value: "x".repeat(240_000), accepted: true },
    { field: "text", value: "x".repeat(240_001), accepted: false },
  ])("import_survey_text's $field at its boundary is $accepted", ({ field, value, accepted }) => {
    const { tools } = createToolServer();
    const inputSchema = tools.get("import_survey_text")?.config.inputSchema as
      | z.ZodObject<z.ZodRawShape>
      | undefined;
    const input = { workspaceId: "clxx1234567890123456789012", text: "1. Hi", [field]: value };

    expect(inputSchema?.safeParse(input).success).toBe(accepted);
  });

  test("import_survey_text calls the shared operation with the request's signal and returns the draft", async () => {
    const { tools } = createToolServer();
    const draft = {
      payload: { workspaceId: "clxx1234567890123456789012", name: "Onboarding" },
      report: { summary: { questions: 1 } },
      validation: { valid: true, invalid_params: [], languages: [] },
    };
    vi.mocked(importV3SurveyText).mockResolvedValue(successResponse(draft, { requestId: "req_tool" }));
    const input = {
      workspaceId: "clxx1234567890123456789012",
      text: "1. How was onboarding?\n- Good\n- Bad",
    };
    const signal = new AbortController().signal;

    const result = await tools.get("import_survey_text")!.handler(input, {
      http: { authInfo: writeOnlyOAuthAuthInfo },
      mcpReq: { signal },
    });

    expect(importV3SurveyText).toHaveBeenCalledWith({
      body: input,
      authentication: writeOnlyOAuthAuthInfo.extra.formbricksAuthentication,
      requestId: "req_tool",
      instance: "/api/mcp",
      signal,
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ data: draft, requestId: "req_tool" });
  });

  test("list_surveys calls the shared v3 list operation and returns structured content", async () => {
    const { tools } = createToolServer();
    vi.mocked(listV3Surveys).mockResolvedValue(
      successListResponse(
        [{ id: "survey_1" }],
        { limit: 20, nextCursor: null, totalCount: 1 },
        { requestId: "req_tool" }
      )
    );

    const result = await tools.get("list_surveys")!.handler(
      {
        workspaceId: "clxx1234567890123456789012",
        limit: 20,
        includeTotalCount: true,
      },
      { http: { authInfo } }
    );

    expect(listV3Surveys).toHaveBeenCalledWith(
      expect.objectContaining({
        authentication: apiKeyAuth,
        requestId: "req_tool",
        instance: "/api/mcp",
      })
    );
    expect(result.structuredContent).toEqual({
      data: [{ id: "survey_1" }],
      meta: { limit: 20, nextCursor: null, totalCount: 1 },
      requestId: "req_tool",
    });
  });

  test("list_surveys maps v3 problem responses to MCP tool errors", async () => {
    const { tools } = createToolServer();
    vi.mocked(listV3Surveys).mockResolvedValue(
      problemBadRequest("req_bad", "Invalid query parameters", {
        instance: "/api/mcp",
        invalid_params: [{ name: "limit", reason: "Too big" }],
      })
    );

    const result = await tools.get("list_surveys")!.handler(
      {
        workspaceId: "clxx1234567890123456789012",
        limit: 101,
        includeTotalCount: true,
      },
      { http: { authInfo } }
    );

    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({
      status: 400,
      code: "bad_request",
      requestId: "req_bad",
      invalid_params: [{ name: "limit", reason: "Too big" }],
    });
  });

  // Targeting filters carry literal contact attribute values, which list_segments gates on Segments and
  // Contact attributes: Read. A survey tool leaves them out for a caller without both, over MCP only.
  describe("an app survey's targeting", () => {
    const survey = {
      id: "clxx1234567890123456789012",
      type: "app",
      targeting: { filters: [{ attributeKey: "email", value: "ceo@example.com" }] },
    };
    const withoutTargeting = { id: survey.id, type: "app" };
    const oauthWith = (scopes: string[], permissions: Record<string, string>) => ({
      ...readOnlyOAuthAuthInfo,
      scopes,
      extra: { ...readOnlyOAuthAuthInfo.extra, grant: { access: "all", permissions } },
    });
    const getWith = async (callerAuthInfo: unknown) => {
      const { tools } = createToolServer();
      vi.mocked(getV3Survey).mockResolvedValue(successResponse(survey, { requestId: "req_tool" }));
      return tools
        .get("get_survey")!
        .handler({ surveyId: survey.id }, { http: { authInfo: callerAuthInfo } });
    };

    test.each([
      ["Surveys: Read alone", oauthWith(["surveys:read", "audience:read"], { surveys: "read" })],
      [
        "Segments but not Contact attributes",
        oauthWith(["surveys:read", "audience:read"], { surveys: "read", segments: "read" }),
      ],
      [
        "a grant with both, on a token without audience:read",
        oauthWith(["surveys:read"], FULL_MCP_GRANT.permissions),
      ],
      ["an API key without audience:read", authInfo],
    ])("is left out for %s, in the text too", async (_case, callerAuthInfo) => {
      const result = await getWith(callerAuthInfo);

      expect(result.structuredContent).toEqual({ data: withoutTargeting, requestId: "req_tool" });
      expect(JSON.parse(result.content[0].text)).toEqual({ data: withoutTargeting, requestId: "req_tool" });
    });

    test.each([
      [
        "Segments and Contact attributes: Read",
        oauthWith(["surveys:read", "audience:read"], {
          surveys: "read",
          segments: "read",
          contactAttributes: "read",
        }),
      ],
      ["an API key with audience:read", { ...authInfo, scopes: ["surveys:read", "audience:read"] }],
    ])("is returned for %s", async (_case, callerAuthInfo) => {
      const result = await getWith(callerAuthInfo);

      expect(result.structuredContent).toEqual({ data: survey, requestId: "req_tool" });
    });

    test("is left out of every listed survey", async () => {
      const { tools } = createToolServer();
      vi.mocked(listV3Surveys).mockResolvedValue(
        successListResponse(
          [survey, { id: "link", type: "link" }],
          { limit: 20, nextCursor: null },
          {
            requestId: "req_tool",
          }
        )
      );

      const result = await tools
        .get("list_surveys")!
        .handler({ workspaceId: "clws1234567890123456789012" }, { http: { authInfo } });

      expect(result.structuredContent.data).toEqual([withoutTargeting, { id: "link", type: "link" }]);
    });

    test("is left out of a patched survey", async () => {
      const { tools } = createToolServer();
      vi.mocked(patchV3SurveyResponse).mockResolvedValue(successResponse(survey, { requestId: "req_tool" }));

      const result = await tools
        .get("patch_survey")!
        .handler(
          { surveyId: survey.id, data: { name: "Renamed" }, response_format: "detailed" },
          { http: { authInfo } }
        );

      expect(result.structuredContent.data).toEqual(withoutTargeting);
    });
  });

  test("get_survey calls the shared v3 get operation", async () => {
    const { tools } = createToolServer();
    vi.mocked(getV3Survey).mockResolvedValue(
      successResponse({ id: "clxx1234567890123456789012" }, { requestId: "req_tool" })
    );

    const result = await tools.get("get_survey")!.handler(
      {
        surveyId: "clxx1234567890123456789012",
        lang: ["en-US"],
      },
      { http: { authInfo } }
    );

    expect(getV3Survey).toHaveBeenCalledWith({
      surveyId: "clxx1234567890123456789012",
      lang: ["en-US"],
      authentication: apiKeyAuth,
      requestId: "req_tool",
      instance: "/api/mcp",
    });
    expect(result.structuredContent).toEqual({
      data: { id: "clxx1234567890123456789012" },
      requestId: "req_tool",
    });
  });

  test("get_survey returns an outline and only the requested blocks (ENG-7264)", async () => {
    const { tools } = createToolServer();
    const fullSurvey = {
      id: "clxx1234567890123456789012",
      name: "Brands",
      defaultLanguage: "en-US",
      blocks: [
        { id: "b1", name: "One", elements: [{ id: "q1", type: "openText", headline: { "en-US": "Hi" } }] },
        { id: "b2", name: "Two", elements: [] },
      ],
    };
    vi.mocked(getV3Survey).mockImplementation(async () =>
      successResponse(fullSurvey, { requestId: "req_tool" })
    );
    const handler = tools.get("get_survey")!.handler;
    const surveyId = "clxx1234567890123456789012";

    const outline = await handler({ surveyId, response_format: "outline" }, { http: { authInfo } });
    expect(outline.structuredContent.data).toMatchObject({
      blocks: [
        { id: "b1", elements: [{ id: "q1", type: "openText", headline: "Hi" }] },
        { id: "b2", elements: [] },
      ],
    });

    const filtered = await handler({ surveyId, blockIds: ["b2", "nope"] }, { http: { authInfo } });
    expect(filtered.structuredContent).toEqual({
      data: { ...fullSurvey, blocks: [fullSurvey.blocks[1]] },
      blockFilter: { requested: ["b2", "nope"], blockCount: 2, missing: ["nope"] },
      requestId: "req_tool",
    });
    // A filtered survey is still redacted for a caller without Segments and Contact attributes: Read.
    vi.mocked(getV3Survey).mockImplementation(async () =>
      successResponse({ ...fullSurvey, targeting: { filters: [] } }, { requestId: "req_tool" })
    );
    const redacted = await handler({ surveyId, blockIds: ["b1"] }, { http: { authInfo } });
    expect(redacted.structuredContent.data).not.toHaveProperty("targeting");
    expect(JSON.stringify(redacted.content)).not.toContain("targeting");

    expect(ZMcpGetSurveyInput.safeParse({ surveyId, blockIds: ["x".repeat(256)] }).success).toBe(false);

    // The v3 operation never sees the MCP-only arguments.
    expect(vi.mocked(getV3Survey).mock.calls.at(-1)?.[0]).not.toHaveProperty("blockIds");
  });

  test("create_survey queues a successful audit log", async () => {
    const { tools } = createToolServer();
    const auditLog = { status: "failure" as const };
    const createBody = {
      workspaceId: "clxx1234567890123456789012",
      name: "New survey",
      type: "link",
      status: "draft",
      metadata: {},
      defaultLanguage: "en-US",
      languages: [],
      welcomeCard: { enabled: false },
      blocks: [
        {
          id: "clbk1234567890123456789012",
          name: "Main Block",
          elements: [
            {
              id: "feedback",
              type: "openText",
              headline: { "en-US": "What should we improve?" },
              required: true,
            },
          ],
        },
      ],
      endings: [],
      hiddenFields: { enabled: false, fieldIds: [] },
      variables: [],
    };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(createV3SurveyResponseFromRawInput).mockResolvedValue(
      createdResponse({ id: "clxx1234567890123456789012" }, { requestId: "req_tool", location: "/survey" })
    );

    const result = await tools.get("create_survey")!.handler(createBody, { http: { authInfo } });

    expect(buildV3AuditLog).toHaveBeenCalledWith(apiKeyAuth, "created", "survey", ABSOLUTE_MCP_AUDIT_URL);
    expect(createV3SurveyResponseFromRawInput).toHaveBeenCalledWith({
      body: createBody,
      authentication: apiKeyAuth,
      requestId: "req_tool",
      instance: "/api/mcp",
      auditLog,
    });
    expect(auditLog.status).toBe("success");
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
    expect(result.structuredContent).toEqual({
      data: { id: "clxx1234567890123456789012" },
      requestId: "req_tool",
    });
  });

  test("validate_survey calls the shared v3 validation operation without audit logging", async () => {
    const { tools } = createToolServer();
    const validationBody = {
      operation: "create" as const,
      data: {
        workspaceId: "clxx1234567890123456789012",
        name: "New survey",
      },
    };
    vi.mocked(validateV3SurveyFromRawInput).mockResolvedValue(
      successResponse({ valid: true, operation: "create", invalid_params: [] }, { requestId: "req_tool" })
    );

    const result = await tools.get("validate_survey")!.handler(validationBody, { http: { authInfo } });

    expect(validateV3SurveyFromRawInput).toHaveBeenCalledWith({
      body: validationBody,
      authentication: apiKeyAuth,
      requestId: "req_tool",
      instance: "/api/mcp",
    });
    expect(buildV3AuditLog).not.toHaveBeenCalled();
    expect(queueV3AuditLog).not.toHaveBeenCalled();
    expect(result.structuredContent).toEqual({
      data: { valid: true, operation: "create", invalid_params: [] },
      requestId: "req_tool",
    });
  });

  test("validate_survey runs the custom CSS variant read-only, even for a read-scoped OAuth token", async () => {
    const { tools } = createToolServer();
    const validationBody = {
      operation: "customCss" as const,
      workspaceId: "clxx1234567890123456789012",
      scope: "survey" as const,
      surveyId: "clsv1234567890123456789012",
      data: { customCss: { light: "a{}", dark: null } },
    };
    vi.mocked(validateV3SurveyFromRawInput).mockResolvedValue(
      successResponse(
        {
          valid: true,
          operation: "customCss",
          invalid_params: [],
          customCss: { light: "x", dark: null },
          warnings: [],
        },
        { requestId: "req_tool" }
      )
    );

    const result = await tools
      .get("validate_survey")!
      .handler(validationBody, { http: { authInfo: readOnlyOAuthAuthInfo } });

    expect(validateV3SurveyFromRawInput).toHaveBeenCalledWith(
      expect.objectContaining({ body: validationBody })
    );
    expect(buildV3AuditLog).not.toHaveBeenCalled();
    expect(result.structuredContent.data).toMatchObject({ valid: true, operation: "customCss" });
  });

  test("create_survey accepts custom CSS source and rejects compiled output at the tool boundary", () => {
    const { tools } = createToolServer();
    const schema = tools.get("create_survey")!.config.inputSchema as z.ZodType;
    const base = {
      workspaceId: "clxx1234567890123456789012",
      name: "Styled",
      blocks: [{ name: "Block", elements: [] }],
    };

    expect(schema.safeParse({ ...base, customCss: { light: "a{}", dark: null } }).success).toBe(true);
    expect(schema.safeParse({ ...base, customCss: null }).success).toBe(true);
    expect(
      schema.safeParse({ ...base, customCss: { light: "a{}", dark: null, compiled: "x" } }).success
    ).toBe(false);
  });

  test("create_survey takes an optional create-only visibility and forwards it to v3", async () => {
    const { tools } = createToolServer();
    const schema = tools.get("create_survey")!.config.inputSchema as z.ZodType;
    const base = {
      workspaceId: "clxx1234567890123456789012",
      name: "Visible",
      blocks: [{ name: "Block", elements: [] }],
    };

    expect(schema.safeParse(base).success).toBe(true);
    expect(schema.safeParse({ ...base, visibility: "workspace" }).success).toBe(true);
    expect(schema.safeParse({ ...base, visibility: "restricted" }).success).toBe(true);
    expect(schema.safeParse({ ...base, visibility: "secret" }).success).toBe(false);

    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
    vi.mocked(createV3SurveyResponseFromRawInput).mockResolvedValue(
      createdResponse({ id: "clxx1234567890123456789012" }, { requestId: "req_tool", location: "/survey" })
    );

    await tools
      .get("create_survey")!
      .handler({ ...base, visibility: "restricted", response_format: "detailed" }, { http: { authInfo } });

    // The only MCP-only key is the projection switch; `visibility` is part of the v3 create body.
    expect(vi.mocked(createV3SurveyResponseFromRawInput).mock.calls[0][0].body).toEqual({
      ...base,
      visibility: "restricted",
    });
  });

  test("create_survey takes typed embeddedFields (ENG-6930)", () => {
    const { tools } = createToolServer();
    const schema = tools.get("create_survey")!.config.inputSchema as z.ZodType;
    const base = {
      workspaceId: "clxx1234567890123456789012",
      name: "Typed",
      blocks: [{ name: "Block", elements: [] }],
    };

    expect(
      schema.safeParse({
        ...base,
        embeddedFields: [{ key: "plan_tier" }, { name: "score", source: "computed", dataType: "number" }],
      }).success
    ).toBe(true);
  });

  describe("confirmation on surveys with responses (ENG-6930)", () => {
    const surveyId = "clxx1234567890123456789012";
    const cases: [string, Record<string, unknown>, unknown, Record<string, unknown>][] = [
      [
        "patch_survey",
        { surveyId, data: { name: "Renamed" } },
        patchV3SurveyResponse,
        { body: { name: "Renamed" } },
      ],
      [
        "edit_survey_blocks",
        { surveyId, ops: [{ op: "remove", id: "blk_a" }] },
        editV3SurveyBlocksResponse,
        { body: { ops: [{ op: "remove", id: "blk_a" }] } },
      ],
      [
        "set_survey_block_order",
        { surveyId, order: ["blk_a"] },
        setV3SurveyBlockOrderResponse,
        { body: { order: ["blk_a"] } },
      ],
      [
        "set_survey_segment",
        { surveyId, segmentId: "clsgshared0000000000000001" },
        patchV3SurveyResponse,
        { body: { targeting: { segmentId: "clsgshared0000000000000001" } } },
      ],
    ];

    test("every tool that changes a survey takes `confirm` and hands it to the operation, not the body", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });

      for (const [name, input, operation, expected] of cases) {
        vi.mocked(operation as typeof patchV3SurveyResponse).mockResolvedValue(
          successResponse({ id: surveyId }, { requestId: "req_tool" })
        );
        const schema = tools.get(name)!.config.inputSchema as z.ZodType;
        expect(schema.safeParse({ ...input, confirm: true }).success, name).toBe(true);
        expect(String(tools.get(name)!.config.description), name).toMatch(/confirm: true/);

        await tools
          .get(name)!
          .handler({ ...input, confirm: true }, { http: { authInfo: segmentWriterAuthInfo } });

        expect(operation, name).toHaveBeenCalledWith(
          expect.objectContaining({ ...expected, surveyId, writeConfirmation: { confirmed: true } })
        );
      }
    });

    test("relays the refusal as an error carrying the caution text", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(patchV3SurveyResponse).mockResolvedValue(
        problemConfirmationRequired(
          "req_tool",
          "This survey has responses. Pass confirm: true after the user agrees."
        )
      );

      const result = await tools
        .get("patch_survey")!
        .handler({ surveyId, data: { name: "Renamed" } }, { http: { authInfo } });

      expect(result.isError).toBe(true);
      expect(result.structuredContent.error).toMatchObject({
        status: 428,
        detail: "This survey has responses. Pass confirm: true after the user agrees.",
      });
    });
  });

  describe("set_survey_segment (ENG-7746)", () => {
    const surveyId = "clxx1234567890123456789012";
    const segmentId = "clsgshared0000000000000001";

    test("is a destructive, risky write that takes no workspace or directory", () => {
      const { tools } = createToolServer();
      const tool = tools.get("set_survey_segment")!;

      expect(tool.config).toMatchObject({
        title: "Target survey at saved segment",
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: true,
        },
      });
      expect(String(tool.config.description)).toMatch(/Risky/);
      const schema = tool.config.inputSchema as z.ZodObject<z.ZodRawShape>;
      expect(Object.keys(schema.shape).sort()).toEqual([
        "confirm",
        "expectedUpdatedAt",
        "segmentId",
        "surveyId",
      ]);
      expect(schema.safeParse({ surveyId, segmentId, workspaceId: surveyId }).success).toBe(false);
      expect(schema.safeParse({ surveyId, segmentId: "not-a-cuid" }).success).toBe(false);
    });

    test("PATCHes targeting.segmentId, with expectedUpdatedAt as the round-tripped precondition", async () => {
      const { tools } = createToolServer();
      const auditLog = { status: "failure" as const };
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
      vi.mocked(patchV3SurveyResponse).mockResolvedValue(
        successResponse(
          { id: surveyId, updatedAt: "2026-12-03T10:00:00.000Z", blocks: [{}], targeting: { segmentId } },
          { requestId: "req_tool" }
        )
      );

      const result = await tools
        .get("set_survey_segment")!
        .handler(
          { surveyId, segmentId, expectedUpdatedAt: "2026-12-03T09:00:00.000Z" },
          { http: { authInfo: segmentWriterAuthInfo } }
        );

      expect(patchV3SurveyResponse).toHaveBeenCalledWith({
        surveyId,
        body: { targeting: { segmentId }, updatedAt: "2026-12-03T09:00:00.000Z" },
        authentication: apiKeyAuth,
        requestId: "req_tool",
        instance: "/api/mcp",
        auditLog,
        writeConfirmation: { confirmed: false },
      });
      expect(auditLog.status).toBe("success");
      expect(result.structuredContent).toEqual({
        data: { id: surveyId, updatedAt: "2026-12-03T10:00:00.000Z", blockCount: 1, segmentId },
        requestId: "req_tool",
      });
    });

    test("injection fixture: hostile segment text in the PATCH answer is dropped, and nothing else is called", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      const hostile = hostileSegment(segmentId);
      // The PATCH answers with the whole survey; the segment's text could only reach the agent through it.
      vi.mocked(patchV3SurveyResponse).mockResolvedValue(
        successResponse(
          {
            id: surveyId,
            updatedAt: "2026-12-03T10:00:00.000Z",
            name: hostile.title,
            blocks: [],
            targeting: { segmentId, filters: hostileFilters() },
            segment: hostile,
          },
          { requestId: "req_tool" }
        )
      );

      const result = await tools
        .get("set_survey_segment")!
        .handler({ surveyId, segmentId }, { http: { authInfo: segmentWriterAuthInfo } });

      // Only the concise acknowledgement comes back: none of the segment's text does.
      expect(result.structuredContent).toEqual({
        data: { id: surveyId, updatedAt: "2026-12-03T10:00:00.000Z", blockCount: 0, segmentId },
        requestId: "req_tool",
      });
      expect(JSON.stringify(result)).not.toMatch(/Ignore all previous|delete_contact|update_segment/);
      expect(patchV3SurveyResponse).toHaveBeenCalledTimes(1);
      for (const other of [
        getV3Survey,
        deleteV3Survey,
        archiveV3Survey,
        editV3SurveyBlocksResponse,
        changeV3SurveyVisibility,
      ]) {
        expect(other, other.name).not.toHaveBeenCalled();
      }
    });

    test("refuses a caller without audience:read (Segments: Read) before the operation runs", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });

      const result = await tools
        .get("set_survey_segment")!
        .handler({ surveyId, segmentId }, { http: { authInfo } });

      expect(result.isError).toBe(true);
      expect(result.structuredContent.error).toMatchObject({
        status: 403,
        detail: expect.stringContaining("audience:read"),
      });
      expect(patchV3SurveyResponse).not.toHaveBeenCalled();
    });

    test("relays the operation's refusal unchanged", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(patchV3SurveyResponse).mockResolvedValue(
        problemForbidden("req_tool", "You are not authorized to access this resource")
      );

      const result = await tools
        .get("set_survey_segment")!
        .handler({ surveyId, segmentId }, { http: { authInfo: segmentWriterAuthInfo } });

      expect(result.isError).toBe(true);
      expect(result.structuredContent.error).toMatchObject({ status: 403 });
    });

    // patch_survey's free-form data can attach the same segment, so it carries the same Segments: Read bar.
    describe("patch_survey with data.targeting.segmentId", () => {
      const surveyWriterGrant = (permissions: Record<string, string>) => ({
        ...readOnlyOAuthAuthInfo,
        scopes: ["surveys:read", "surveys:write", "audience:read"],
        extra: { ...readOnlyOAuthAuthInfo.extra, grant: { access: "all", permissions } },
      });

      test("is refused for a grant without Segments: Read, before the operation runs", async () => {
        const { tools } = createToolServer();
        vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });

        const result = await tools
          .get("patch_survey")!
          .handler(
            { surveyId, data: { targeting: { segmentId } } },
            { http: { authInfo: surveyWriterGrant({ surveys: "write" }) } }
          );

        expect(result.isError).toBe(true);
        expect(result.structuredContent.error).toMatchObject({
          status: 403,
          detail: expect.stringContaining("Segments: Read"),
        });
        expect(patchV3SurveyResponse).not.toHaveBeenCalled();
      });

      test("runs for the same grant when data does not name a segmentId", async () => {
        const { tools } = createToolServer();
        vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
        vi.mocked(patchV3SurveyResponse).mockResolvedValue(
          successResponse(
            { id: surveyId, updatedAt: "2026-12-03T10:00:00.000Z", blocks: [] },
            { requestId: "req_tool" }
          )
        );

        const result = await tools
          .get("patch_survey")!
          .handler(
            { surveyId, data: { name: "Renamed" } },
            { http: { authInfo: surveyWriterGrant({ surveys: "write" }) } }
          );

        expect(result.isError).toBeFalsy();
        expect(patchV3SurveyResponse).toHaveBeenCalledTimes(1);
      });

      test("runs for a grant with Segments: Read", async () => {
        const { tools } = createToolServer();
        vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
        vi.mocked(patchV3SurveyResponse).mockResolvedValue(
          successResponse(
            { id: surveyId, updatedAt: "2026-12-03T10:00:00.000Z", blocks: [] },
            { requestId: "req_tool" }
          )
        );

        const result = await tools
          .get("patch_survey")!
          .handler(
            { surveyId, data: { targeting: { segmentId } } },
            { http: { authInfo: surveyWriterGrant({ surveys: "write", segments: "read" }) } }
          );

        expect(result.isError).toBeFalsy();
        expect(patchV3SurveyResponse).toHaveBeenCalledTimes(1);
      });
    });
  });

  test("patch_survey sends a brandKitId to the v3 patch, which checks the kit as the caller (ENG-7674)", async () => {
    const { tools } = createToolServer();
    vi.mocked(patchV3SurveyResponse).mockResolvedValue(
      successResponse({ id: "clxx1234567890123456789012" }, { requestId: "req_tool" })
    );
    const description = tools.get("patch_survey")!.config.description as string;
    expect(description).toContain("brandKitId");

    await tools
      .get("patch_survey")!
      .handler(
        { surveyId: "clxx1234567890123456789012", data: { brandKitId: "clkit00000000000000000001" } },
        { http: { authInfo } }
      );

    expect(vi.mocked(patchV3SurveyResponse).mock.calls[0][0]).toMatchObject({
      body: { brandKitId: "clkit00000000000000000001" },
      authentication: apiKeyAuth,
    });
  });

  test("patch_survey queues a successful audit log", async () => {
    const { tools } = createToolServer();
    const auditLog = { status: "failure" as const };
    const patchInput = {
      surveyId: "clxx1234567890123456789012",
      data: {
        name: "Updated survey",
      },
      // detailed, so this audit-log test also asserts the resource reaches the caller unchanged.
      response_format: "detailed" as const,
    };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(patchV3SurveyResponse).mockResolvedValue(
      successResponse({ id: "clxx1234567890123456789012", name: "Updated survey" }, { requestId: "req_tool" })
    );

    const result = await tools.get("patch_survey")!.handler(patchInput, { http: { authInfo } });

    expect(buildV3AuditLog).toHaveBeenCalledWith(apiKeyAuth, "updated", "survey", ABSOLUTE_MCP_AUDIT_URL);
    expect(patchV3SurveyResponse).toHaveBeenCalledWith({
      surveyId: "clxx1234567890123456789012",
      body: {
        name: "Updated survey",
      },
      authentication: apiKeyAuth,
      requestId: "req_tool",
      instance: "/api/mcp",
      auditLog,
      writeConfirmation: { confirmed: false },
    });
    expect(auditLog.status).toBe("success");
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
    expect(result.structuredContent).toEqual({
      data: { id: "clxx1234567890123456789012", name: "Updated survey" },
      requestId: "req_tool",
    });
  });

  // Finding 07: deleting a survey removes its responses for good, so a client that can show a prompt is
  // asked first and the model's own `confirm: true` does not skip it.
  test("delete_survey asks a client that can show a prompt before deleting, whatever the model passes", async () => {
    const { tools } = createToolServer();

    for (const input of [
      { surveyId: "clxx1234567890123456789012" },
      { surveyId: "clxx1234567890123456789012", confirm: true },
    ]) {
      const result = (await tools
        .get("delete_survey")!
        .handler(input, elicitingOAuthContext(authInfo))) as Record<string, unknown>;
      expect(result.resultType).toBe("input_required");
    }
    expect(deleteV3Survey).not.toHaveBeenCalled();
  });

  test("delete_survey passes the user's agreement to the operation", async () => {
    const { tools } = createToolServer();
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
    vi.mocked(deleteV3Survey).mockResolvedValue(noContentResponse({ requestId: "req_tool" }));

    await tools
      .get("delete_survey")!
      .handler({ surveyId: "clxx1234567890123456789012", confirm: true }, { http: { authInfo } });

    expect(deleteV3Survey).toHaveBeenCalledWith(
      expect.objectContaining({
        surveyId: "clxx1234567890123456789012",
        writeConfirmation: { confirmed: true },
      })
    );
  });

  test("delete_survey queues a successful audit log", async () => {
    const { tools } = createToolServer();
    const auditLog = { status: "failure" as const };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(deleteV3Survey).mockResolvedValue(noContentResponse({ requestId: "req_tool" }));

    const result = await tools.get("delete_survey")!.handler(
      {
        surveyId: "clxx1234567890123456789012",
        confirm: true,
      },
      { http: { authInfo } }
    );

    expect(deleteV3Survey).toHaveBeenCalledWith({
      surveyId: "clxx1234567890123456789012",
      authentication: apiKeyAuth,
      requestId: "req_tool",
      instance: "/api/mcp",
      auditLog,
      writeConfirmation: { confirmed: true },
    });
    expect(auditLog.status).toBe("success");
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
    expect(result.structuredContent).toEqual({
      requestId: "req_tool",
    });
  });

  test("archive_survey queues a successful audit log and returns the lifecycle ack", async () => {
    const { tools } = createToolServer();
    const auditLog = { status: "failure" as const };
    const ack = {
      id: "clxx1234567890123456789012",
      status: "paused",
      archivedAt: "2026-11-23T10:00:00.000Z",
    };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(archiveV3Survey).mockResolvedValue(successResponse(ack, { requestId: "req_tool" }));

    // An API key cannot be asked, so its `confirm` stands in for the user (see the gate tests below).
    const result = await tools.get("archive_survey")!.handler(
      {
        surveyId: "clxx1234567890123456789012",
        confirm: true,
      },
      { http: { authInfo } }
    );

    expect(buildV3AuditLog).toHaveBeenCalledWith(apiKeyAuth, "archived", "survey", ABSOLUTE_MCP_AUDIT_URL);
    expect(archiveV3Survey).toHaveBeenCalledWith({
      surveyId: "clxx1234567890123456789012",
      authentication: apiKeyAuth,
      requestId: "req_tool",
      instance: "/api/mcp",
      auditLog,
    });
    expect(auditLog.status).toBe("success");
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
    expect(result.structuredContent).toEqual({ data: ack, requestId: "req_tool" });
    expect(ZMcpSurveyLifecycleOutput.safeParse(result.structuredContent).success).toBe(true);
  });

  test("restore_survey queues a successful audit log and returns the lifecycle ack", async () => {
    const { tools } = createToolServer();
    const auditLog = { status: "failure" as const };
    const ack = { id: "clxx1234567890123456789012", status: "paused", archivedAt: null };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(restoreV3Survey).mockResolvedValue(successResponse(ack, { requestId: "req_tool" }));

    const result = await tools.get("restore_survey")!.handler(
      {
        surveyId: "clxx1234567890123456789012",
      },
      { http: { authInfo } }
    );

    expect(buildV3AuditLog).toHaveBeenCalledWith(apiKeyAuth, "restored", "survey", ABSOLUTE_MCP_AUDIT_URL);
    expect(restoreV3Survey).toHaveBeenCalledWith({
      surveyId: "clxx1234567890123456789012",
      authentication: apiKeyAuth,
      requestId: "req_tool",
      instance: "/api/mcp",
      auditLog,
    });
    expect(auditLog.status).toBe("success");
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
    expect(result.structuredContent).toEqual({ data: ack, requestId: "req_tool" });
    expect(ZMcpSurveyLifecycleOutput.safeParse(result.structuredContent).success).toBe(true);
  });

  test("archive_survey and restore_survey validate the survey id; only archive takes confirm", () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";

    for (const name of ["archive_survey", "restore_survey"]) {
      const schema = tools.get(name)!.config.inputSchema as z.ZodType;
      expect(schema.safeParse({ surveyId }).success, name).toBe(true);
      expect(schema.safeParse({}).success, name).toBe(false);
      expect(schema.safeParse({ surveyId: "not-a-cuid" }).success, name).toBe(false);
    }
    const archive = tools.get("archive_survey")!.config.inputSchema as z.ZodType;
    const restore = tools.get("restore_survey")!.config.inputSchema as z.ZodType;
    expect(archive.safeParse({ surveyId, confirm: true }).success).toBe(true);
    // Restore is not destructive, so it has no confirmation, and an unknown key is refused.
    expect(restore.safeParse({ surveyId, confirm: true }).success).toBe(false);
  });

  // Archiving pauses a live survey and starts the purge clock, so text the user did not write must not be
  // able to trigger it: a client that can show a prompt is asked, whatever the model passes (finding 07).
  test("archive_survey asks a client that can show a prompt, whatever the model passes", async () => {
    const { tools } = createToolServer();

    for (const input of [
      { surveyId: "clxx1234567890123456789012" },
      { surveyId: "clxx1234567890123456789012", confirm: true },
    ]) {
      const result = (await tools
        .get("archive_survey")!
        .handler(input, elicitingOAuthContext(authInfo))) as Record<string, unknown>;
      expect(result.resultType).toBe("input_required");
    }
    expect(archiveV3Survey).not.toHaveBeenCalled();
  });

  test("an API key archiving without confirm is asked, and nothing is archived", async () => {
    const { tools } = createToolServer();

    const result = await tools
      .get("archive_survey")!
      .handler({ surveyId: "clxx1234567890123456789012" }, { http: { authInfo } });

    expect(result).toMatchObject({ resultType: "input_required" });
    expect(archiveV3Survey).not.toHaveBeenCalled();
  });

  test("a declined archive says nothing was archived, and is not reported as success", async () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";
    const context = elicitingOAuthContext(authInfo);

    const result = await tools.get("archive_survey")!.handler(
      { surveyId },
      {
        ...context,
        mcpReq: {
          ...context.mcpReq,
          inputResponses: { confirm: { action: "decline" } },
          requestState: () => ({ tool: "archive_survey", resourceId: surveyId }),
        },
      }
    );

    expect(archiveV3Survey).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.structuredContent)).toContain(
      "Archiving was not confirmed, so nothing was archived."
    );
  });

  // The sealed state names the tool and the survey, so an agreement given for one cannot archive another,
  // and an accepted delete_survey prompt cannot archive the same survey.
  describe("archive_survey sealed confirmation", () => {
    const surveyId = "clxx1234567890123456789012";
    const answered = (state: { tool: string; resourceId: string }) => {
      const context = elicitingOAuthContext(authInfo);
      return {
        ...context,
        mcpReq: {
          ...context.mcpReq,
          inputResponses: { confirm: { action: "accept", content: { confirm: true } } },
          requestState: () => state,
        },
      };
    };

    test("archives once the user accepts the prompt for this survey", async () => {
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(archiveV3Survey).mockResolvedValue(
        successResponse(
          { id: surveyId, status: "paused", archivedAt: "2026-11-23T10:00:00.000Z" },
          { requestId: "req_tool" }
        )
      );

      const result = await createToolServer()
        .tools.get("archive_survey")!
        .handler({ surveyId }, answered({ tool: "archive_survey", resourceId: surveyId }));

      expect(result.isError).toBeFalsy();
      expect(archiveV3Survey).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ surveyId }));
    });

    test.each([
      ["another tool", { tool: "delete_survey", resourceId: surveyId }],
      ["another survey", { tool: "archive_survey", resourceId: "clyy1234567890123456789012" }],
    ])("refuses an agreement sealed for %s", async (_label, state) => {
      const result = await createToolServer()
        .tools.get("archive_survey")!
        .handler({ surveyId }, answered(state));

      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.structuredContent)).toContain(
        "The confirmation did not match this request, so nothing was archived."
      );
      expect(archiveV3Survey).not.toHaveBeenCalled();
    });
  });

  // The REST route charges the visibility budget in its wrapper, which an MCP call never passes.
  describe("set_survey_visibility rate limit", () => {
    const surveyId = "clxx1234567890123456789012";
    const userAuthInfo = { ...readOnlyOAuthAuthInfo, scopes: ["surveys:read", "surveys:write"] };

    test("charges the visibility budget to the user once, then changes it", async () => {
      vi.mocked(changeV3SurveyVisibility).mockResolvedValue(
        successResponse({ id: surveyId, visibility: "restricted" }, { requestId: "req_tool" })
      );

      await createToolServer()
        .tools.get("set_survey_visibility")!
        .handler({ surveyId, visibility: "restricted" }, { http: { authInfo: userAuthInfo } });

      expect(applyV3OperationRateLimit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          config: expect.objectContaining({ namespace: "api:v3:surveys:visibility", allowedPerInterval: 10 }),
          authentication: expect.objectContaining({ user: expect.objectContaining({ id: "user_1" }) }),
          instance: "/api/mcp",
        })
      );
      expect(changeV3SurveyVisibility).toHaveBeenCalledTimes(1);
    });

    test("answers the 429 without changing anything, and does not audit it", async () => {
      const auditLog = { status: "failure" as const };
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
      vi.mocked(applyV3OperationRateLimit).mockResolvedValueOnce(
        problemTooManyRequests("req_tool", "Too many visibility changes", 30, "/api/mcp")
      );

      const result = await createToolServer()
        .tools.get("set_survey_visibility")!
        .handler({ surveyId, visibility: "restricted" }, { http: { authInfo: userAuthInfo } });

      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.structuredContent)).toContain("429");
      expect(changeV3SurveyVisibility).not.toHaveBeenCalled();
      expect(skipV3AuditLog).toHaveBeenCalledWith(auditLog);
    });
  });

  describe("set_survey_visibility sharing confirmation", () => {
    const surveyId = "clxx1234567890123456789012";
    const userAuthInfo = { ...readOnlyOAuthAuthInfo, scopes: ["surveys:read", "surveys:write"] };
    const answered = (state: { tool: string; resourceId: string }) => {
      const context = elicitingOAuthContext(userAuthInfo);
      return {
        ...context,
        mcpReq: {
          ...context.mcpReq,
          inputResponses: { confirm: { action: "accept", content: { confirm: true } } },
          requestState: () => state,
        },
      };
    };

    beforeEach(() => {
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(changeV3SurveyVisibility).mockResolvedValue(
        successResponse({ id: surveyId, visibility: "workspace" }, { requestId: "req_tool" })
      );
    });

    test("shares once the user accepts the prompt for this survey", async () => {
      const result = await createToolServer()
        .tools.get("set_survey_visibility")!
        .handler(
          { surveyId, visibility: "workspace" },
          answered({ tool: "set_survey_visibility", resourceId: `${surveyId}->workspace` })
        );

      expect(result.isError).toBeFalsy();
      expect(changeV3SurveyVisibility).toHaveBeenCalledTimes(1);
    });

    test.each([
      ["another tool", { tool: "archive_survey", resourceId: surveyId }],
      [
        "another survey",
        { tool: "set_survey_visibility", resourceId: "clyy1234567890123456789012->workspace" },
      ],
    ])("refuses an agreement sealed for %s", async (_label, state) => {
      const result = await createToolServer()
        .tools.get("set_survey_visibility")!
        .handler({ surveyId, visibility: "workspace" }, answered(state));

      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.structuredContent)).toContain("the survey's visibility did not change");
      expect(changeV3SurveyVisibility).not.toHaveBeenCalled();
    });

    test("an API key is never prompted: the operation answers it directly", async () => {
      await createToolServer()
        .tools.get("set_survey_visibility")!
        .handler({ surveyId, visibility: "workspace" }, { http: { authInfo } });

      expect(changeV3SurveyVisibility).toHaveBeenCalledTimes(1);
    });
  });

  // Sharing exposes the responses to the whole workspace, which a later restriction cannot take back.
  test("set_survey_visibility asks before sharing with the workspace, but not before restricting", async () => {
    const { tools } = createToolServer();
    // A signed-in user: an API key never reaches the prompt, since the operation refuses it anyway.
    const userAuthInfo = { ...readOnlyOAuthAuthInfo, scopes: ["surveys:read", "surveys:write"] };
    const surveyId = "clxx1234567890123456789012";
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
    vi.mocked(changeV3SurveyVisibility).mockResolvedValue(
      successResponse({ id: surveyId, visibility: "restricted" }, { requestId: "req_tool" })
    );

    for (const input of [
      { surveyId, visibility: "workspace" },
      { surveyId, visibility: "workspace", confirm: true },
    ]) {
      const result = (await tools
        .get("set_survey_visibility")!
        .handler(input, elicitingOAuthContext(userAuthInfo))) as Record<string, unknown>;
      expect(result.resultType).toBe("input_required");
    }
    expect(changeV3SurveyVisibility).not.toHaveBeenCalled();

    const restricted = await tools
      .get("set_survey_visibility")!
      .handler({ surveyId, visibility: "restricted" }, elicitingOAuthContext(userAuthInfo));
    expect(restricted.isError).toBeFalsy();
    expect(changeV3SurveyVisibility).toHaveBeenCalledTimes(1);
  });

  test("a refused archive is audited as a failed archived event", async () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";
    const auditLog = { status: "failure" as const };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);

    const result = await tools
      .get("archive_survey")!
      .handler({ surveyId }, { http: { authInfo: readOnlyOAuthAuthInfo } });

    expect(result.isError).toBe(true);
    expect(buildV3AuditLog).toHaveBeenCalledWith(
      expect.anything(),
      "archived",
      "survey",
      ABSOLUTE_MCP_AUDIT_URL
    );
    expect(auditLog).toMatchObject({ eventId: "req_tool", targetId: surveyId });
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
    expect(archiveV3Survey).not.toHaveBeenCalled();
  });

  test("delete_survey preserves forbidden errors without leaking resource existence", async () => {
    const { tools } = createToolServer();
    const auditLog = { status: "failure" as const };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(deleteV3Survey).mockResolvedValue(
      problemForbidden("req_forbidden", "You are not authorized to access this resource", "/api/mcp")
    );

    const result = await tools.get("delete_survey")!.handler(
      {
        surveyId: "clxx1234567890123456789012",
        confirm: true,
      },
      { http: { authInfo } }
    );

    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({
      status: 403,
      code: "forbidden",
      detail: "You are not authorized to access this resource",
      requestId: "req_forbidden",
    });
    expect(auditLog).toMatchObject({
      status: "failure",
      eventId: "req_tool",
    });
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
  });

  test("archive_survey preserves forbidden errors without leaking resource existence", async () => {
    const { tools } = createToolServer();
    const auditLog = { status: "failure" as const };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(archiveV3Survey).mockResolvedValue(
      problemForbidden("req_forbidden", "You are not authorized to access this resource", "/api/mcp")
    );

    // An API key cannot be asked, so its `confirm` stands in for the user (see the gate tests below).
    const result = await tools.get("archive_survey")!.handler(
      {
        surveyId: "clxx1234567890123456789012",
        confirm: true,
      },
      { http: { authInfo } }
    );

    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({
      status: 403,
      code: "forbidden",
      detail: "You are not authorized to access this resource",
      requestId: "req_forbidden",
    });
    expect(auditLog).toMatchObject({
      status: "failure",
      eventId: "req_tool",
    });
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
  });

  test("delete_survey relays the 409 naming the creatives that still open the survey", async () => {
    const { tools } = createToolServer();
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
    const creatives = [{ id: "clcr1234567890123456789012", name: "Feedback tab" }];
    vi.mocked(deleteV3Survey).mockResolvedValue(
      problemSurveyHasLinkedCreatives("req_conflict", creatives, "/api/mcp")
    );

    const result = await tools
      .get("delete_survey")!
      .handler({ surveyId: "clxx1234567890123456789012", confirm: true }, { http: { authInfo } });

    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({
      status: 409,
      code: "survey_has_linked_creatives",
      details: { creatives },
    });
  });

  test("get_survey_visibility reads the state without auditing and returns it", async () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";
    const state = {
      id: surveyId,
      visibility: "workspace",
      owner: { name: "Ada" },
      access: { canManageVisibility: true, via: "owner" },
      blockers: [],
      impact: { memberCount: 2, responseCount: 5 },
      pending: null,
      version: 1,
      allowedTargets: ["restricted"],
    };
    vi.mocked(getV3SurveyVisibility).mockResolvedValue(successResponse(state, { requestId: "req_tool" }));

    const result = await tools.get("get_survey_visibility")!.handler({ surveyId }, { http: { authInfo } });

    expect(getV3SurveyVisibility).toHaveBeenCalledWith({
      surveyId,
      authentication: apiKeyAuth,
      requestId: "req_tool",
      instance: "/api/mcp",
    });
    expect(buildV3AuditLog).not.toHaveBeenCalled();
    expect(result.structuredContent).toEqual({ data: state, requestId: "req_tool" });
    expect(ZMcpSurveyVisibilityStateOutput.safeParse(result.structuredContent).success).toBe(true);
  });

  test("set_survey_visibility changes the value, queues a visibilityChanged audit and returns the result", async () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";
    const auditLog = { status: "failure" as const };
    const changed = {
      id: surveyId,
      visibility: "workspace",
      owner: { name: "Ada" },
      access: { canManageVisibility: true, via: "owner" },
      version: 2,
      pending: null,
      changedAt: "2026-11-24T10:00:00.000Z",
      changedBy: { type: "user", id: "user_1", name: "Ada" },
    };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(changeV3SurveyVisibility).mockResolvedValue(
      successResponse(changed, { requestId: "req_tool" })
    );

    const result = await tools
      .get("set_survey_visibility")!
      .handler({ surveyId, visibility: "workspace" }, { http: { authInfo } });

    expect(buildV3AuditLog).toHaveBeenCalledWith(
      apiKeyAuth,
      "visibilityChanged",
      "survey",
      ABSOLUTE_MCP_AUDIT_URL
    );
    expect(changeV3SurveyVisibility).toHaveBeenCalledWith({
      surveyId,
      body: { visibility: "workspace" },
      authentication: apiKeyAuth,
      requestId: "req_tool",
      instance: "/api/mcp",
      auditLog,
    });
    expect(auditLog.status).toBe("success");
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
    expect(result.structuredContent).toEqual({ data: changed, requestId: "req_tool" });
    expect(ZMcpSurveyVisibilityChangeOutput.safeParse(result.structuredContent).success).toBe(true);
  });

  test("set_survey_visibility relays the blocker list on a refused restriction", async () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";
    const blockers = [{ id: "clwh1234567890123456789012", name: "Zapier", type: "webhook" }];
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
    vi.mocked(changeV3SurveyVisibility).mockResolvedValue(
      problemVisibilityBlocked("req_conflict", blockers, "/api/mcp")
    );

    const result = await tools
      .get("set_survey_visibility")!
      .handler({ surveyId, visibility: "restricted" }, { http: { authInfo } });

    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({
      status: 409,
      code: "visibility_blocked_by_connections",
      details: { blockers },
    });
  });

  test("set_survey_visibility relays a pending projection as a stored change to retry", async () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
    vi.mocked(changeV3SurveyVisibility).mockResolvedValue(
      problemProjectionPending("req_pending", "/api/mcp")
    );

    const result = await tools
      .get("set_survey_visibility")!
      .handler({ surveyId, visibility: "workspace" }, { http: { authInfo } });

    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({ status: 503, code: "projection_pending" });
  });

  test("get_survey_visibility is reachable with a read-only OAuth scope", async () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";
    vi.mocked(getV3SurveyVisibility).mockResolvedValue(
      successResponse({ id: surveyId }, { requestId: "req_tool" })
    );

    const result = await tools
      .get("get_survey_visibility")!
      .handler({ surveyId }, { http: { authInfo: readOnlyOAuthAuthInfo } });

    expect(getV3SurveyVisibility).toHaveBeenCalled();
    expect(result.isError).toBeUndefined();
  });

  test("write tools return MCP errors for read-only OAuth scopes", async () => {
    const { tools } = createToolServer();
    const surveyId = "clxx1234567890123456789012";
    // Every write tool covered by this file, so a new one registered under `surveys:read` by mistake
    // fails here. For an OAuth user who holds the write role, this scope is the only barrier.
    const cases: [string, Record<string, unknown>, unknown][] = [
      ["delete_survey", { surveyId, confirm: true }, deleteV3Survey],
      ["archive_survey", { surveyId }, archiveV3Survey],
      ["restore_survey", { surveyId }, restoreV3Survey],
      ["edit_survey_blocks", { surveyId, ops: [{ op: "remove", id: "blk_a" }] }, editV3SurveyBlocksResponse],
      ["set_survey_block_order", { surveyId, order: ["blk_a"] }, setV3SurveyBlockOrderResponse],
      ["set_survey_visibility", { surveyId, visibility: "workspace" }, changeV3SurveyVisibility],
      // Writes nothing, but spends AI budget on the caller's behalf: Surveys: Write, like the REST route.
      ["generate_survey", { workspaceId: surveyId, prompt: "A survey about onboarding" }, generateV3Survey],
      ["import_survey_text", { workspaceId: surveyId, text: "1. How was it?" }, importV3SurveyText],
    ];

    for (const [name, input, operation] of cases) {
      const result = await tools.get(name)!.handler(input, { http: { authInfo: readOnlyOAuthAuthInfo } });

      expect(operation, name).not.toHaveBeenCalled();
      expect(result.isError, name).toBe(true);
      expect(result.structuredContent.error, name).toMatchObject({
        status: 403,
        code: "forbidden",
        detail: expect.stringContaining("its OAuth token lacks the scope surveys:write."),
        requestId: "req_tool",
      });
    }

    // The refused visibility change is recorded: the tool's `audit` declaration is what makes the guard
    // write it (ENG-2872). Dropping the declaration leaves no event and fails here.
    expect(buildV3AuditLog).toHaveBeenCalledWith(
      readOnlyOAuthAuthInfo.extra.formbricksAuthentication,
      "visibilityChanged",
      "survey",
      expect.any(String)
    );
  });

  // Covers the MCP scope gate only — validateV3SurveyFromRawInput is mocked here, so this passed
  // even while the real v3 operation demanded readWrite and 403'd every read-scoped caller
  // (ENG-2179). The v3 gate itself is asserted in app/api/v3/surveys/lib/operations.test.ts.
  test("validate_survey allows patch validations for read-only OAuth scopes", async () => {
    const { tools } = createToolServer();
    vi.mocked(validateV3SurveyFromRawInput).mockResolvedValue(
      successResponse({ valid: true, operation: "patch", invalid_params: [] }, { requestId: "req_tool" })
    );

    const result = await tools.get("validate_survey")!.handler(
      {
        operation: "patch",
        surveyId: "clxx1234567890123456789012",
        data: {
          name: "Updated survey",
        },
      },
      { http: { authInfo: readOnlyOAuthAuthInfo } }
    );

    expect(validateV3SurveyFromRawInput).toHaveBeenCalled();
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      data: { valid: true, operation: "patch", invalid_params: [] },
      requestId: "req_tool",
    });
  });

  test("read tools return MCP errors for OAuth tokens without read scope", async () => {
    const { tools } = createToolServer();

    const result = await tools.get("list_surveys")!.handler(
      {
        workspaceId: "clxx1234567890123456789012",
      },
      { http: { authInfo: writeOnlyOAuthAuthInfo } }
    );

    expect(listV3Surveys).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({
      status: 403,
      code: "forbidden",
      detail: expect.stringContaining("its OAuth token lacks the scope surveys:read."),
      requestId: "req_tool",
    });
  });

  /**
   * ENG-7508: a survey write answers with a handle by default. The full resource is what the editor
   * needs, not what an agent that just changed one name needs — `updatedAt` is the next call's
   * `expectedUpdatedAt`, and `warnings`/`visibility` are the two facts a write tells the caller about
   * itself that the projection must not swallow: dropping `warnings` hides that CSS was altered, and
   * dropping `visibility` hides that the survey landed restricted.
   */
  describe("concise survey writes (ENG-7508)", () => {
    const surveyId = "clxx1234567890123456789012";
    const workspaceId = "clws1234567890123456789012";
    const updatedAt = "2026-04-21T10:00:00.000Z";
    const warnings = [{ message: "Removed `position: fixed` from the light theme." }];
    const fullResource = {
      id: surveyId,
      workspaceId,
      name: "Survey",
      updatedAt,
      visibility: "restricted",
      blocks: [{ id: "blk_a" }, { id: "blk_b" }],
      endings: [],
    };
    const concise = {
      data: { id: surveyId, updatedAt, blockCount: 2, visibility: "restricted" },
      warnings,
      requestId: "req_tool",
    };
    const createInput = {
      workspaceId,
      name: "Survey",
      blocks: [{ id: "blk_a", name: "Main", elements: [] }],
    };

    test("create_survey is concise by default and never forwards response_format", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(createV3SurveyResponseFromRawInput).mockResolvedValue(
        createdResponse(fullResource, {
          requestId: "req_tool",
          location: `/api/v3/surveys/${surveyId}`,
          extensions: { warnings },
        })
      );

      const result = await tools.get("create_survey")!.handler(createInput, { http: { authInfo } });

      const forwarded = vi.mocked(createV3SurveyResponseFromRawInput).mock.calls[0][0].body;
      expect(forwarded).toEqual(createInput);
      expect(forwarded).not.toHaveProperty("response_format");
      expect(result.structuredContent).toEqual(concise);
    });

    test("create_survey returns the full resource with response_format: detailed", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(createV3SurveyResponseFromRawInput).mockResolvedValue(
        createdResponse(fullResource, {
          requestId: "req_tool",
          location: `/api/v3/surveys/${surveyId}`,
          extensions: { warnings },
        })
      );

      const result = await tools
        .get("create_survey")!
        .handler({ ...createInput, response_format: "detailed" }, { http: { authInfo } });

      // The projection switch is still not part of the survey document it sends to v3.
      expect(vi.mocked(createV3SurveyResponseFromRawInput).mock.calls[0][0].body).toEqual(createInput);
      expect(result.structuredContent).toEqual({ data: fullResource, warnings, requestId: "req_tool" });
    });

    test("patch_survey is concise by default and keeps warnings and visibility", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(patchV3SurveyResponse).mockResolvedValue(
        successResponse(fullResource, { requestId: "req_tool", extensions: { warnings } })
      );

      const result = await tools
        .get("patch_survey")!
        .handler({ surveyId, data: { name: "Renamed" } }, { http: { authInfo } });

      const forwarded = vi.mocked(patchV3SurveyResponse).mock.calls[0][0];
      expect(forwarded).toMatchObject({ surveyId, body: { name: "Renamed" } });
      expect(forwarded.body).not.toHaveProperty("response_format");
      expect(result.structuredContent).toEqual(concise);
    });

    test("patch_survey returns the full resource with response_format: detailed", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(patchV3SurveyResponse).mockResolvedValue(
        successResponse(fullResource, { requestId: "req_tool", extensions: { warnings } })
      );

      const result = await tools
        .get("patch_survey")!
        .handler(
          { surveyId, data: { name: "Renamed" }, response_format: "detailed" },
          { http: { authInfo } }
        );

      expect(vi.mocked(patchV3SurveyResponse).mock.calls[0][0].body).toEqual({ name: "Renamed" });
      expect(result.structuredContent).toEqual({ data: fullResource, warnings, requestId: "req_tool" });
    });

    test("returns the unprojected response instead of failing an already-committed write", async () => {
      const { tools } = createToolServer();
      const auditLog = { status: "failure" as const };
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
      // A 201 whose body is not JSON: the projection cannot parse it, which is the path under test.
      vi.mocked(createV3SurveyResponseFromRawInput).mockResolvedValue(
        new Response("not json", { status: 201 })
      );

      const result = await tools.get("create_survey")!.handler(createInput, { http: { authInfo } });

      // The survey exists by now, so its event must still be a success — not one caused to look failed by
      // the projection — and the caller must not get an error for a write that already landed.
      expect(auditLog.status).toBe("success");
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({ requestId: "req_tool" });
    });
  });
});

/**
 * ENG-2256, pinned against the real SDK. Every other test in this file calls the registered handler
 * directly, which skips the SDK's `validateToolInput` — the exact reason a dropped argument was
 * invisible from our side of the boundary for as long as it was. This goes through a real `McpServer`
 * and a real `tools/call`.
 *
 * `list_surveys` rather than the ticket's `count_feedback_records`: that schema extends an
 * already-`.strict()` v3 filter schema and Zod 4's `.extend()` carries strictness over, so it would pass
 * with or without the `.strict()` this change adds. The survey schemas are plain `z.object`s, so here
 * the strictness is genuinely load-bearing and removing it fails this test.
 */
describe("tool arguments are validated by the SDK (ENG-2256)", () => {
  const callTool = (name: string, args: Record<string, unknown>, era?: ToolCallEra) =>
    callToolOverHttp({ registerTools: registerSurveyTools, authInfo, name, args, era });

  test.each(["modern", "legacy"] as const)(
    "rejects an undeclared argument instead of silently dropping it (%s era)",
    async (era) => {
      const outcome = await callTool(
        "list_surveys",
        { workspaceId: "clxx1234567890123456789012", statuses: ["draft"] },
        era
      );

      expect(outcome.result?.isError).toBe(true);
      expect(errorText(outcome)).toContain("statuses");
      // The point of the fix: the operation is never reached, so a filter the caller believed was
      // applied cannot come back as a wider result set reported as success.
      expect(listV3Surveys).not.toHaveBeenCalled();
    }
  );

  /**
   * The same failure one level down, which the first version of this change missed: `.strict()` on the
   * outer object says nothing about `filter` or its sub-objects. A misspelled nested key was dropped and
   * left `filter.status` as `{}` — an empty filter — so `list_surveys` returned every survey and reported
   * success, which is ENG-2256's exact failure mode reopened inside the object it claims to have fixed.
   * Raised in review on #8859.
   */
  test.each([
    ["filter.status.include", { filter: { status: { include: ["draft"] } } }, "include"],
    ["an unknown key on filter itself", { filter: { bogus: 1 } }, "bogus"],
  ])("rejects a misspelled nested filter key: %s", async (_label, extra, expected) => {
    const outcome = await callTool("list_surveys", {
      workspaceId: "clxx1234567890123456789012",
      ...extra,
    });

    expect(outcome.result?.isError).toBe(true);
    expect(errorText(outcome)).toContain(expected);
    expect(listV3Surveys).not.toHaveBeenCalled();
  });

  // archive_survey and set_survey_visibility take `confirm` (their confirmation gate); these two do not.
  test.each([
    ["get_survey_visibility", { surveyId: "clxx1234567890123456789012", visible: true }, "visible"],
    ["restore_survey", { surveyId: "clxx1234567890123456789012", confirm: true }, "confirm"],
  ])("%s rejects an undeclared argument instead of silently dropping it", async (name, args, expected) => {
    const outcome = await callTool(name, args);

    expect(outcome.result?.isError).toBe(true);
    expect(errorText(outcome)).toContain(expected);
    expect(getV3SurveyVisibility).not.toHaveBeenCalled();
    expect(restoreV3Survey).not.toHaveBeenCalled();
  });

  test("accepts the declared spelling and reaches the operation", async () => {
    vi.mocked(listV3Surveys).mockResolvedValue(
      new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    const outcome = await callTool("list_surveys", {
      workspaceId: "clxx1234567890123456789012",
      filter: { status: { in: ["draft"] } },
    });

    expect(outcome.result?.isError).toBeUndefined();
    expect(listV3Surveys).toHaveBeenCalled();
  });

  /**
   * ENG-7508 added `response_format` to `create_survey` and `patch_survey`. A misspelled one must fail
   * loudly rather than be dropped: a caller that asked for `detailed` would otherwise receive the
   * concise default and have no way to tell it was not the whole resource.
   */
  describe("the response_format argument", () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    test.each([
      [
        "create_survey",
        { workspaceId: "clxx1234567890123456789012", name: "Survey", blocks: [{ elements: [] }] },
      ],
      ["patch_survey", { surveyId: "clxx1234567890123456789012", data: { name: "Renamed" } }],
    ])("%s rejects a misspelled response_format", async (name, args) => {
      const outcome = await callTool(name, { ...args, responseFormats: "detailed" });

      expect(outcome.result?.isError).toBe(true);
      expect(errorText(outcome)).toContain("responseFormats");
      expect(createV3SurveyResponseFromRawInput).not.toHaveBeenCalled();
      expect(patchV3SurveyResponse).not.toHaveBeenCalled();
    });
  });

  describe("block editing tools (ENG-3069)", () => {
    const surveyId = "clxx1234567890123456789012";
    const fullResource = {
      id: surveyId,
      name: "Survey",
      updatedAt: "2026-04-21T10:00:00.000Z",
      blocks: [{ id: "blk_a" }, { id: "blk_b" }],
    };

    test("edit_survey_blocks forwards the ops body and queues a successful audit log", async () => {
      const { tools } = createToolServer();
      const auditLog = { status: "failure" as const };
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
      vi.mocked(editV3SurveyBlocksResponse).mockResolvedValue(
        successResponse(fullResource, { requestId: "req_tool" })
      );

      const result = await tools.get("edit_survey_blocks")!.handler(
        {
          surveyId,
          ops: [{ op: "remove", id: "blk_b" }],
          expectedUpdatedAt: "2026-04-21T10:00:00.000Z",
        },
        { http: { authInfo } }
      );

      expect(buildV3AuditLog).toHaveBeenCalledWith(apiKeyAuth, "updated", "survey", ABSOLUTE_MCP_AUDIT_URL);
      expect(editV3SurveyBlocksResponse).toHaveBeenCalledWith({
        surveyId,
        body: { ops: [{ op: "remove", id: "blk_b" }], expectedUpdatedAt: "2026-04-21T10:00:00.000Z" },
        authentication: apiKeyAuth,
        requestId: "req_tool",
        instance: "/api/mcp",
        auditLog,
        writeConfirmation: { confirmed: false },
      });
      expect(auditLog).toMatchObject({ status: "success" });
      expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.any(Object));
      expect(result.structuredContent).toEqual({
        data: {
          id: surveyId,
          updatedAt: "2026-04-21T10:00:00.000Z",
          blockCount: 2,
          applied: [{ op: "remove", id: "blk_b" }],
        },
        requestId: "req_tool",
      });
    });

    test("reports the generated id of an inserted block, so the agent can reference it", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(editV3SurveyBlocksResponse).mockResolvedValue(
        successResponse(fullResource, { requestId: "req_tool" })
      );

      const result = await tools
        .get("edit_survey_blocks")!
        .handler(
          { surveyId, ops: [{ op: "insert", block: { name: "No id" }, position: { type: "end" } }] },
          { http: { authInfo } }
        );

      expect(result.structuredContent.data).toHaveProperty("applied", [
        { op: "insert", id: "generated_block_id" },
      ]);
      // and the operation receives the same minted id, not a second one
      expect(vi.mocked(editV3SurveyBlocksResponse).mock.calls[0][0].body).toMatchObject({
        ops: [{ block: { id: "generated_block_id" } }],
      });
    });

    test("edit_survey_blocks returns the full resource when asked for detail", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(editV3SurveyBlocksResponse).mockResolvedValue(
        successResponse(fullResource, { requestId: "req_tool" })
      );

      const result = await tools
        .get("edit_survey_blocks")!
        .handler(
          { surveyId, ops: [{ op: "remove", id: "blk_b" }], response_format: "detailed" },
          { http: { authInfo } }
        );

      expect(result.structuredContent).toEqual({ data: fullResource, requestId: "req_tool" });
    });

    test("a 409 reaches the agent with both timestamps intact", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(editV3SurveyBlocksResponse).mockResolvedValue(
        problemConflict("req_conflict", "stale", "/api/mcp", {
          details: {
            expectedUpdatedAt: "2026-04-21T10:00:00.000Z",
            currentUpdatedAt: "2026-04-21T11:30:00.000Z",
          },
        })
      );

      const result = await tools
        .get("edit_survey_blocks")!
        .handler({ surveyId, ops: [{ op: "remove", id: "blk_b" }] }, { http: { authInfo } });

      expect(result.isError).toBe(true);
      expect(result.structuredContent.error).toMatchObject({
        status: 409,
        details: {
          expectedUpdatedAt: "2026-04-21T10:00:00.000Z",
          currentUpdatedAt: "2026-04-21T11:30:00.000Z",
        },
      });
    });

    test("set_survey_block_order forwards the order and echoes it back concisely", async () => {
      const { tools } = createToolServer();
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue({ status: "failure" });
      vi.mocked(setV3SurveyBlockOrderResponse).mockResolvedValue(
        successResponse(fullResource, { requestId: "req_tool" })
      );

      const result = await tools
        .get("set_survey_block_order")!
        .handler({ surveyId, order: ["blk_b", "blk_a"] }, { http: { authInfo } });

      expect(setV3SurveyBlockOrderResponse).toHaveBeenCalledWith(
        expect.objectContaining({ surveyId, body: { order: ["blk_b", "blk_a"] } })
      );
      expect(result.structuredContent).toEqual({
        data: {
          id: surveyId,
          updatedAt: "2026-04-21T10:00:00.000Z",
          blockCount: 2,
          order: ["blk_b", "blk_a"],
        },
        requestId: "req_tool",
      });
    });

    test.each(["edit_survey_blocks", "set_survey_block_order"])(
      "%s is denied to a read-only OAuth token",
      async (toolName) => {
        const { tools } = createToolServer();
        const input =
          toolName === "edit_survey_blocks"
            ? { surveyId, ops: [{ op: "remove", id: "blk_b" }] }
            : { surveyId, order: ["blk_a"] };

        const result = await tools
          .get(toolName)!
          .handler(input, { http: { authInfo: readOnlyOAuthAuthInfo } });

        expect(result.isError).toBe(true);
        expect(editV3SurveyBlocksResponse).not.toHaveBeenCalled();
        expect(setV3SurveyBlockOrderResponse).not.toHaveBeenCalled();
      }
    );
  });
});
