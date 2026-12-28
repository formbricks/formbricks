import {
  ABSOLUTE_MCP_AUDIT_URL,
  apiKeyAuth,
  authInfo,
  createToolServer,
  readOnlyOAuthAuthInfo,
  segmentWriterAuthInfo,
} from "./__mocks__/surveys-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { z } from "zod";
import { buildV3AuditLog, queueV3AuditLog } from "@/app/api/v3/lib/audit";
import {
  createdResponse,
  problemConfirmationRequired,
  successListResponse,
  successResponse,
} from "@/app/api/v3/lib/response";
import {
  createV3SurveyResponseFromRawInput,
  editV3SurveyBlocksResponse,
  getV3Survey,
  listV3Surveys,
  patchV3SurveyResponse,
  setV3SurveyBlockOrderResponse,
  validateV3SurveyFromRawInput,
} from "@/app/api/v3/surveys/lib/operations";
import { ZMcpGetSurveyInput } from "./schemas";
import { FULL_MCP_GRANT } from "./test-utils";

describe("registerSurveyTools", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(queueV3AuditLog).mockResolvedValue(undefined);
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
    vi.mocked(getV3Survey).mockImplementation(() =>
      Promise.resolve(successResponse(fullSurvey, { requestId: "req_tool" }))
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
    vi.mocked(getV3Survey).mockImplementation(() =>
      Promise.resolve(
        successResponse({ ...fullSurvey, targeting: { filters: [] } }, { requestId: "req_tool" })
      )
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
});
