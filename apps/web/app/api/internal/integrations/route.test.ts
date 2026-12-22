import {
  INTEGRATION_ID,
  ORG_ID,
  STORED_KEY,
  SURVEY_ID,
  type TOptions,
  USER_ID,
  WORKSPACE_ID,
  base,
  lastAudit,
  mocks,
  query,
  send,
  slackMapping,
  typeProps,
} from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";
import {
  AuthorizationError,
  OperationNotAllowedError,
  ResourceNotFoundError,
} from "@formbricks/types/errors";
import { V3_REQUEST_ARRAY_MAX_ITEMS } from "@/app/api/v3/lib/array-budget";
import { V3_INVALID_PARAMS_MAX } from "@/app/api/v3/lib/invalid-params";
import type { InvalidParam } from "@/app/api/v3/lib/problem-response";
import { SURVEY_NOT_WORKSPACE_VISIBLE_MESSAGE } from "@/lib/survey/visibility/outbound";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { PUT } from "./[type]/route";
import { INTEGRATION_CONFIG_MAX_ENTRIES, INTEGRATION_MAPPING_TEXT_MAX_LENGTH } from "./schemas";

const put = (body: unknown, type = "slack", options?: TOptions) =>
  PUT(send("PUT", `${base}/${type}${query}`, body, options), typeProps(type));

const GOOGLE_KEY = {
  scope: "https://www.googleapis.com/auth/spreadsheets",
  token_type: "Bearer",
  expiry_date: 1,
  access_token: "stored-google-access",
  refresh_token: "stored-google-refresh",
};
const sheetsMapping = {
  createdAt: "2026-10-01T10:00:00.000Z",
  elementIds: ["q1"],
  elements: "All questions",
  surveyId: SURVEY_ID,
  surveyName: "Onboarding",
  spreadsheetId: "sheet-1",
  spreadsheetName: "Q4 feedback",
};
const notionMapping = {
  createdAt: "2026-10-01T10:00:00.000Z",
  surveyId: SURVEY_ID,
  surveyName: "Onboarding",
  databaseId: "db-1",
  databaseName: "Feedback",
  mapping: [
    {
      element: { id: "q1", name: "What did you like?", type: "openText" },
      column: { id: "c1", name: "Liked", type: "rich_text" },
    },
  ],
};

describe("PUT /api/internal/integrations/{type}", () => {
  test("stores the mappings on the stored integration, keeping its credentials, and answers only the id", async () => {
    const response = await put({ config: { data: [slackMapping] } });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ id: INTEGRATION_ID });
    expect(JSON.stringify(body)).not.toContain("stored-access");
    expect(mocks.assertCan).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "workspace.write", {
      type: "workspace",
      id: WORKSPACE_ID,
    });
    const [workspaceId, input] = mocks.saveIntegrationKeepingStoredKey.mock.calls[0];
    expect(workspaceId).toBe(WORKSPACE_ID);
    expect(input).toEqual({
      type: "slack",
      config: { key: STORED_KEY, data: [{ ...slackMapping, createdAt: new Date(slackMapping.createdAt) }] },
    });
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.actions.integrationMutation, USER_ID);
    expect(lastAudit()).toMatchObject({
      action: "createdUpdated",
      targetType: "integration",
      status: "success",
      organizationId: ORG_ID,
      targetId: INTEGRATION_ID,
    });
  });

  test("keeps the connected account of a Google Sheets integration, and its key exactly as stored", async () => {
    const storedKey = { ...GOOGLE_KEY, id_token: "unnamed-by-the-schema" };
    mocks.getIntegrationByType.mockResolvedValue({
      id: INTEGRATION_ID,
      type: "googleSheets",
      workspaceId: WORKSPACE_ID,
      config: { key: storedKey, email: "owner@example.com", data: [] },
    });

    expect((await put({ config: { data: [sheetsMapping] } }, "googleSheets")).status).toBe(200);
    expect(mocks.saveIntegrationKeepingStoredKey.mock.calls[0][1].config).toEqual({
      key: storedKey,
      email: "owner@example.com",
      data: [{ ...sheetsMapping, createdAt: new Date(sheetsMapping.createdAt) }],
    });
  });

  test("accepts a Notion mapping with its element-to-column pairs", async () => {
    mocks.getIntegrationByType.mockResolvedValue({
      id: INTEGRATION_ID,
      type: "notion",
      workspaceId: WORKSPACE_ID,
      config: { key: { access_token: "stored-notion" }, data: [] },
    });

    expect((await put({ config: { data: [notionMapping] } }, "notion")).status).toBe(200);
    expect(mocks.saveIntegrationKeepingStoredKey.mock.calls[0][1].config.data[0].mapping).toEqual(
      notionMapping.mapping
    );
  });

  // Credentials and the connected account come from the OAuth callback alone. Silently dropping a sent
  // key would tell a caller it was taken; a 400 says it never is.
  test.each([
    ["slack", "the credentials", { key: { access_token: "forged" }, data: [slackMapping] }, "config.key"],
    [
      "googleSheets",
      "the connected account",
      { email: "attacker@example.com", data: [sheetsMapping] },
      "config.email",
    ],
  ])("refuses a %s body that sets %s, naming the field", async (type, _label, config, field) => {
    const response = await put({ config }, type);
    const body = await response.json();

    expect(response.status).toBe(400);
    expect((body.invalid_params as InvalidParam[]).map((param) => param.name)).toContain(field);
    expect(mocks.saveIntegrationKeepingStoredKey).not.toHaveBeenCalled();
  });

  test.each([
    [
      "an unknown field on a mapping",
      "slack",
      { ...slackMapping, channelID: "C999" },
      "config.data.0.channelID",
    ],
    [
      "an unknown field inside a Notion pair",
      "notion",
      {
        ...notionMapping,
        mapping: [{ ...notionMapping.mapping[0], column: { ...notionMapping.mapping[0].column, extra: 1 } }],
      },
      "config.data.0.mapping.0.column.extra",
    ],
    [
      "a timestamp that isn't ISO 8601",
      "slack",
      { ...slackMapping, createdAt: "yesterday" },
      "config.data.0.createdAt",
    ],
    ["a NULL byte", "slack", { ...slackMapping, surveyName: "On\u0000boarding" }, "config.data.0.surveyName"],
    [
      "text past its limit",
      "slack",
      { ...slackMapping, channelName: "c".repeat(INTEGRATION_MAPPING_TEXT_MAX_LENGTH + 1) },
      "config.data.0.channelName",
    ],
  ])("answers 400 for %s", async (_label, type, mapping, field) => {
    const response = await put({ config: { data: [mapping] } }, type);
    const body = await response.json();

    expect(response.status).toBe(400);
    expect((body.invalid_params as InvalidParam[]).map((param) => param.name)).toContain(field);
    expect(mocks.getIntegrationByType).not.toHaveBeenCalled();
    expect(mocks.saveIntegrationKeepingStoredKey).not.toHaveBeenCalled();
  });

  test("accepts text right at its limit", async () => {
    const channelName = "c".repeat(INTEGRATION_MAPPING_TEXT_MAX_LENGTH);
    expect((await put({ config: { data: [{ ...slackMapping, channelName }] } })).status).toBe(200);
  });

  test("refuses to configure an integration that was never connected", async () => {
    mocks.getIntegrationByType.mockResolvedValue(null);
    const response = await put({ config: { data: [] } });

    expect(response.status).toBe(409);
    expect((await response.json()).details).toEqual({ reason: "not_connected" });
    expect(mocks.saveIntegrationKeepingStoredKey).not.toHaveBeenCalled();
  });

  test("refuses a mapping to a survey restricted to some members (ENG-3283), with its own message", async () => {
    mocks.saveIntegrationKeepingStoredKey.mockRejectedValue(
      new OperationNotAllowedError(SURVEY_NOT_WORKSPACE_VISIBLE_MESSAGE)
    );
    const response = await put({ config: { data: [slackMapping] } });
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.code).toBe("survey_not_workspace_visible");
    expect(body.detail).toBe(SURVEY_NOT_WORKSPACE_VISIBLE_MESSAGE);
  });

  test("refuses a mapping to a survey outside this workspace, and answers 404 rather than 500", async () => {
    mocks.saveIntegrationKeepingStoredKey.mockRejectedValue(new ResourceNotFoundError("Survey", "svy_other"));
    const response = await put({ config: { data: [slackMapping] } });
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body.code).toBe("not_found");
    expect(body.details).toEqual({ resource_type: "Survey", resource_id: "svy_other" });
  });

  test("records the integration_connected event", async () => {
    await put({ config: { data: [slackMapping] } });

    expect(mocks.capturePostHogEvent).toHaveBeenCalledWith(
      USER_ID,
      "integration_connected",
      { integration_type: "slack", organization_id: ORG_ID, workspace_id: WORKSPACE_ID },
      { organizationId: ORG_ID, workspaceId: WORKSPACE_ID }
    );
  });

  test("refuses a caller without write access to the workspace, and stores nothing", async () => {
    mocks.assertCan.mockRejectedValue(new AuthorizationError("Not authorized"));
    expect((await put({ config: { data: [] } })).status).toBe(403);
    expect(mocks.saveIntegrationKeepingStoredKey).not.toHaveBeenCalled();
  });

  test("answers 400 naming the field for a mapping of the wrong shape", async () => {
    const response = await put({ config: { data: [{ ...slackMapping, channelId: 42 }] } });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect((body.invalid_params as InvalidParam[]).map((param) => param.name)).toContain(
      "config.data.0.channelId"
    );
    expect(mocks.saveIntegrationKeepingStoredKey).not.toHaveBeenCalled();
  });

  test("bounds the invalid_params list however many mappings are wrong", async () => {
    const data = Array.from({ length: 500 }, () => ({ ...slackMapping, channelId: 42 }));
    const body = await (await put({ config: { data } })).json();

    expect(body.invalid_params.length).toBeLessThanOrEqual(V3_INVALID_PARAMS_MAX + 1);
    expect(mocks.saveIntegrationKeepingStoredKey).not.toHaveBeenCalled();
  });

  test.each([
    ["an integration type it doesn't manage", () => put({ config: { data: [] } }, "n8n")],
    ["a body that isn't a configuration", () => put({ type: "slack", config: { data: [] } })],
  ])("answers 400 for %s", async (_label, call) => {
    expect((await call()).status).toBe(400);
    expect(mocks.saveIntegrationKeepingStoredKey).not.toHaveBeenCalled();
  });

  test(`takes a config of ${INTEGRATION_CONFIG_MAX_ENTRIES} entries to the type's parse, and answers 400 naming a bigger one`, async () => {
    const config = (n: number) => ({
      data: [],
      ...Object.fromEntries(Array.from({ length: n - 1 }, (_, i) => [`k${i}`, 1])),
    });

    // At the cap the envelope passes, and the type's own schema refuses the unknown keys by name.
    const tooBig = `Too big: expected object to have <=${INTEGRATION_CONFIG_MAX_ENTRIES} entries`;
    const atCap = await (await put({ config: config(INTEGRATION_CONFIG_MAX_ENTRIES) })).json();
    expect((atCap.invalid_params as InvalidParam[]).map((param) => param.reason)).not.toContain(tooBig);

    const response = await put({ config: config(INTEGRATION_CONFIG_MAX_ENTRIES + 1) });
    expect(response.status).toBe(400);
    expect((await response.json()).invalid_params).toEqual([{ name: "config", reason: tooBig }]);
    expect(mocks.saveIntegrationKeepingStoredKey).not.toHaveBeenCalled();
  });

  test.each([
    [
      "slack",
      "config.data.0.elementIds",
      (n: number) => ({ ...slackMapping, elementIds: Array(n).fill("q1") }),
    ],
    [
      "googleSheets",
      "config.data.0.elementIds",
      (n: number) => ({ ...sheetsMapping, elementIds: Array(n).fill("q1") }),
    ],
    [
      "notion",
      "config.data.0.mapping",
      (n: number) => ({ ...notionMapping, mapping: Array(n).fill(notionMapping.mapping[0]) }),
    ],
  ])(
    `%s takes a mapping of ${V3_REQUEST_ARRAY_MAX_ITEMS} elements and answers 400 naming %s past it`,
    async (type, field, mapping) => {
      mocks.getIntegrationByType.mockResolvedValue({
        id: INTEGRATION_ID,
        type,
        workspaceId: WORKSPACE_ID,
        config: { key: type === "googleSheets" ? GOOGLE_KEY : STORED_KEY, data: [] },
      });
      expect((await put({ config: { data: [mapping(V3_REQUEST_ARRAY_MAX_ITEMS)] } }, type)).status).toBe(200);

      mocks.saveIntegrationKeepingStoredKey.mockClear();
      const response = await put({ config: { data: [mapping(V3_REQUEST_ARRAY_MAX_ITEMS + 1)] } }, type);
      expect(response.status).toBe(400);
      expect((await response.json()).invalid_params).toEqual([expect.objectContaining({ name: field })]);
      expect(mocks.saveIntegrationKeepingStoredKey).not.toHaveBeenCalled();
    }
  );

  test("refuses a cross-site request (CSRF)", async () => {
    const response = await put({ config: { data: [] } }, "slack", {
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(response.status).toBe(403);
    expect(mocks.saveIntegrationKeepingStoredKey).not.toHaveBeenCalled();
  });
});
