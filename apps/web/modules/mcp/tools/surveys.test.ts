import { apiKeyAuth, authInfo, createToolServer, writeOnlyOAuthAuthInfo } from "./__mocks__/surveys-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { z } from "zod";
import { queueV3AuditLog } from "@/app/api/v3/lib/audit";
import { problemBadRequest, successListResponse, successResponse } from "@/app/api/v3/lib/response";
import { generateV3Survey } from "@/app/api/v3/surveys/generate/operations";
import { importV3SurveyText } from "@/app/api/v3/surveys/import-text/operations";
import { listV3Surveys } from "@/app/api/v3/surveys/lib/operations";
import {
  ZMcpSurveyLifecycleOutput,
  ZMcpSurveyVisibilityChangeOutput,
  ZMcpSurveyVisibilityStateOutput,
} from "./survey-output-schemas";
import { buildListSurveysSearchParams } from "./surveys";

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
    // ENG-8622: the interval option is two fields of the free-form `data`, so only the text names it.
    const patchDescription = String(tools.get("patch_survey")?.config.description);
    expect(patchDescription).toContain("displayOnce with `distribution.displayIntervalDays` (1-365 days");
    expect(patchDescription).toContain("`distribution.recontactDays` is something else");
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
    expect(tools.get("list_survey_collaborator_candidates")?.config).toMatchObject({
      title: "List survey collaborator candidates",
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
    // Both advertise the v3 lifecycle ack, and the schema is the one the handler tests in
    // surveys.segment-archive.test.ts parse:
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
    expect(config?.description).toMatch(/plain text or Markdown.*text document.*report\.source\.kind.*docx/i);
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
});
