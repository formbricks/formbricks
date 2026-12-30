import { beforeEach, describe, expect, test, vi } from "vitest";
import { ApiKeyPermission } from "@formbricks/database/prisma";
import {
  bulkCreateEmbeddedDataOperation,
  listEmbeddedDataWithUsageOperation,
  promoteSurveyEmbeddedFieldOperation,
  updateEmbeddedDataOperation,
} from "@/app/api/internal/embedded-data/lib/operations";
import { successResponse } from "@/app/api/v3/lib/response";
import { registerEmbeddedDataTools } from "./embedded-data";
import {
  ZMcpEmbeddedDataBulkCreateOutput,
  ZMcpEmbeddedDataFieldListOutput,
  ZMcpEmbeddedDataFieldOutput,
} from "./embedded-data-output-schemas";
import {
  ZMcpCreateEmbeddedDataFieldsInput,
  ZMcpPromoteSurveyEmbeddedFieldInput,
  ZMcpUpdateEmbeddedDataFieldInput,
} from "./embedded-data-schemas";

vi.mock("@/app/api/internal/embedded-data/lib/operations", () => ({
  listEmbeddedDataWithUsageOperation: vi.fn(),
  bulkCreateEmbeddedDataOperation: vi.fn(),
  updateEmbeddedDataOperation: vi.fn(),
  promoteSurveyEmbeddedFieldOperation: vi.fn(),
}));
vi.mock("@/app/api/v3/lib/audit", () => ({
  buildV3AuditLog: vi.fn(() => ({})),
  queueV3AuditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })) },
}));

const WORKSPACE_ID = "clws000000000000000000001";
const FIELD_ID = "clfd000000000000000000001";
const SURVEY_ID = "clsv000000000000000000001";

const FIELD = {
  id: FIELD_ID,
  key: "plan_tier",
  name: "Plan tier",
  description: null,
  source: "ingested",
  dataType: "string",
  defaultValue: null,
  locked: false,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
};
const NEW_FIELD = { key: "plan_tier", name: "Plan tier", source: "ingested" };

const INPUTS = {
  list_embedded_data_fields: { workspaceId: WORKSPACE_ID },
  create_embedded_data_fields: { workspaceId: WORKSPACE_ID, fields: [NEW_FIELD] },
  update_embedded_data_field: { embeddedDataId: FIELD_ID, name: "Tier" },
  promote_survey_embedded_field: { surveyId: SURVEY_ID, storageKey: "plan", key: "plan_tier" },
};
type TToolName = keyof typeof INPUTS;
const WRITES = [
  "create_embedded_data_fields",
  "update_embedded_data_field",
  "promote_survey_embedded_field",
] as const;
const OPERATIONS = [
  listEmbeddedDataWithUsageOperation,
  bulkCreateEmbeddedDataOperation,
  updateEmbeddedDataOperation,
  promoteSurveyEmbeddedFieldOperation,
];

/** An OAuth connection: a signed-in user, with a grant that gives Embedded Data at `level`. */
const oauthAuthInfo = (
  scopes = ["surveys:read", "surveys:write"],
  permissions: Record<string, string> = { embeddedData: "write", surveys: "write" }
) => ({
  token: "tok",
  clientId: "client_1",
  scopes,
  extra: {
    formbricksAuthentication: { user: { id: "user_1" }, expires: "2099-01-01" },
    authMethod: "oauth",
    grant: { access: "all", permissions },
    requestId: "req_tool",
  },
});

const apiKeyAuthInfo = {
  token: "key_1",
  clientId: "key_1",
  scopes: ["surveys:read", "surveys:write"],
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
    authMethod: "apiKey",
    requestId: "req_tool",
  },
};

type TRegisteredTool = {
  config: Record<string, unknown>;
  handler: (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
};

function createToolServer() {
  const tools = new Map<string, TRegisteredTool>();
  registerEmbeddedDataTools({
    registerTool: vi.fn((name: string, config: Record<string, unknown>, handler: never) => {
      tools.set(name, { config, handler });
    }),
  } as never);
  return tools;
}

const call = async (name: TToolName, authInfo: unknown = oauthAuthInfo(), input: unknown = INPUTS[name]) => {
  const tool = createToolServer().get(name);
  if (!tool) throw new Error(`${name} is not registered`);
  return await tool.handler(input, { http: { authInfo }, mcpReq: { method: "tools/call" } });
};

beforeEach(() => {
  vi.clearAllMocks();
  const answer = (data: object, status = 200) =>
    Promise.resolve(successResponse(data, { requestId: "req", status }));
  vi.mocked(listEmbeddedDataWithUsageOperation).mockImplementation(() =>
    answer([
      {
        ...FIELD,
        surveyCount: 2,
        surveys: [{ id: SURVEY_ID, name: "S", status: "draft" }],
        hiddenSurveyCount: 1,
      },
    ])
  );
  vi.mocked(bulkCreateEmbeddedDataOperation).mockImplementation(() =>
    answer(
      {
        summary: { created: 0, unchanged: 0, conflict: 1 },
        rows: [{ index: 0, key: "plan_tier", id: FIELD_ID, status: "conflict", stored: FIELD }],
      },
      201
    )
  );
  vi.mocked(updateEmbeddedDataOperation).mockImplementation(() => answer(FIELD));
  vi.mocked(promoteSurveyEmbeddedFieldOperation).mockImplementation(() => answer(FIELD));
});

describe("the registered surface", () => {
  test("lists, creates, edits and promotes, and never deletes", () => {
    expect([...createToolServer().keys()].sort()).toEqual(Object.keys(INPUTS).sort());
  });

  /** An edit overwrites what every linked survey reads and a promote can't be undone: a client should ask first. */
  test("the edit and the promote are annotated destructive", () => {
    const destructive = [...createToolServer()].filter(
      ([, { config }]) => (config.annotations as { destructiveHint: boolean }).destructiveHint
    );
    expect(destructive.map(([name]) => name).sort()).toEqual([
      "promote_survey_embedded_field",
      "update_embedded_data_field",
    ]);
  });
});

describe("the inputs", () => {
  test("an edit takes no key, source, data type or workspace", () => {
    for (const extra of [
      { key: "other" },
      { source: "computed" },
      { dataType: "number" },
      { acknowledgeExistingResponses: true },
      { workspaceId: WORKSPACE_ID },
    ]) {
      const input = { ...INPUTS.update_embedded_data_field, ...extra };
      expect(ZMcpUpdateEmbeddedDataFieldInput.safeParse(input).success, JSON.stringify(extra)).toBe(false);
    }
  });

  test("an edit has to change something, and null is a change", () => {
    const parse = (changes: object) =>
      ZMcpUpdateEmbeddedDataFieldInput.safeParse({ embeddedDataId: FIELD_ID, ...changes }).success;
    expect(parse({})).toBe(false);
    expect(parse({ name: undefined })).toBe(false);
    expect(parse({ defaultValue: null })).toBe(true);
    expect(parse({ locked: false })).toBe(true);
  });

  test("a create needs a field, and none may be `reserved`", () => {
    const parse = (fields: object[]) =>
      ZMcpCreateEmbeddedDataFieldsInput.safeParse({ workspaceId: WORKSPACE_ID, fields }).success;
    expect(parse([NEW_FIELD])).toBe(true);
    expect(parse([])).toBe(false);
    expect(parse([{ ...NEW_FIELD, source: "reserved" }])).toBe(false);
    expect(parse([{ ...NEW_FIELD, surveyId: SURVEY_ID }])).toBe(false);
  });

  // Postgres refuses U+0000 in text and jsonb, so one let through would be a 500. A name's is refused with
  // the row (`ZEmbeddedData`), like its blank check.
  test("no text takes a null byte", () => {
    const bad = "a\u0000b";
    for (const change of [{ description: bad }, { defaultValue: bad }]) {
      const edit = { embeddedDataId: FIELD_ID, ...change };
      expect(ZMcpUpdateEmbeddedDataFieldInput.safeParse(edit).success, Object.keys(change)[0]).toBe(false);
      const create = { workspaceId: WORKSPACE_ID, fields: [{ ...NEW_FIELD, ...change }] };
      expect(ZMcpCreateEmbeddedDataFieldsInput.safeParse(create).success, Object.keys(change)[0]).toBe(false);
    }
    for (const change of [{ storageKey: bad }, { key: bad }, { description: bad }]) {
      const input = { ...INPUTS.promote_survey_embedded_field, ...change };
      expect(ZMcpPromoteSurveyEmbeddedFieldInput.safeParse(input).success, Object.keys(change)[0]).toBe(
        false
      );
    }
  });
});

describe("the permission gate", () => {
  const expectNoOperation = () => {
    for (const operation of OPERATIONS) expect(operation).not.toHaveBeenCalled();
  };

  test.each([
    ["a surveys:read token", oauthAuthInfo(["surveys:read"])],
    [
      "a grant with Embedded Data: Read",
      oauthAuthInfo(undefined, { embeddedData: "read", surveys: "write" }),
    ],
  ])("%s lists but can't write", async (_label, authInfo) => {
    expect((await call("list_embedded_data_fields", authInfo)).isError).toBeFalsy();
    vi.clearAllMocks();
    for (const name of WRITES) expect((await call(name, authInfo)).isError, name).toBe(true);
    expectNoOperation();
  });

  test.each([
    ["a responses-scoped token", oauthAuthInfo(["responses:read", "responses:write"])],
    ["a grant with Surveys: Write alone", oauthAuthInfo(undefined, { surveys: "write" })],
  ])("%s reaches no tool", async (_label, authInfo) => {
    for (const name of Object.keys(INPUTS) as TToolName[]) {
      expect((await call(name, authInfo)).isError, name).toBe(true);
    }
    expectNoOperation();
  });

  /** Both reach surveys: the list names them, a promote takes a field from one. */
  test("Embedded Data: Write without Surveys can't list or promote", async () => {
    const authInfo = oauthAuthInfo(undefined, { embeddedData: "write" });
    for (const name of ["list_embedded_data_fields", "promote_survey_embedded_field"] as const) {
      expect((await call(name, authInfo)).isError, name).toBe(true);
    }
    expectNoOperation();
    expect((await call("create_embedded_data_fields", authInfo)).isError).toBeFalsy();
  });

  /** `/api/internal/embedded-data` is session-only, and the tools keep that line. */
  test("an API key reaches no operation, whatever it may do", async () => {
    for (const name of Object.keys(INPUTS) as TToolName[]) {
      const result = await call(name, apiKeyAuthInfo);
      expect(result.isError, name).toBe(true);
      expect(JSON.stringify(result.structuredContent), name).toContain("signed-in user");
    }
    expectNoOperation();
  });
});

describe("the tools reach the operations", () => {
  const shared = expect.objectContaining({ requestId: "req_tool", instance: "/api/mcp" });

  test("list_embedded_data_fields", async () => {
    const result = await call("list_embedded_data_fields");

    expect(listEmbeddedDataWithUsageOperation).toHaveBeenCalledWith(shared);
    expect(listEmbeddedDataWithUsageOperation).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: WORKSPACE_ID })
    );
    expect(ZMcpEmbeddedDataFieldListOutput.safeParse(result.structuredContent).success).toBe(true);
  });

  test("create_embedded_data_fields", async () => {
    const result = await call("create_embedded_data_fields");

    expect(bulkCreateEmbeddedDataOperation).toHaveBeenCalledWith(shared);
    expect(bulkCreateEmbeddedDataOperation).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: WORKSPACE_ID, body: { fields: [NEW_FIELD] } })
    );
    expect(ZMcpEmbeddedDataBulkCreateOutput.safeParse(result.structuredContent).success).toBe(true);
  });

  test("update_embedded_data_field sends only what it was given", async () => {
    const result = await call("update_embedded_data_field");

    expect(updateEmbeddedDataOperation).toHaveBeenCalledWith(shared);
    expect(updateEmbeddedDataOperation).toHaveBeenCalledWith(
      expect.objectContaining({ embeddedDataId: FIELD_ID, body: { name: "Tier" } })
    );
    expect(ZMcpEmbeddedDataFieldOutput.safeParse(result.structuredContent).success).toBe(true);
  });

  test("promote_survey_embedded_field", async () => {
    await call("promote_survey_embedded_field");

    expect(promoteSurveyEmbeddedFieldOperation).toHaveBeenCalledWith(shared);
    expect(promoteSurveyEmbeddedFieldOperation).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId: SURVEY_ID, storageKey: "plan", body: { key: "plan_tier" } })
    );
  });
});
