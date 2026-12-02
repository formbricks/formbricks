import { beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { ApiKeyPermission } from "@formbricks/database/prisma";
import {
  countV3FeedbackRecords,
  createV3FeedbackRecord,
  createV3FeedbackRecords,
  deleteV3FeedbackRecord,
  findSimilarV3FeedbackRecords,
  getV3FeedbackRecord,
  listV3FeedbackDatasets,
  listV3FeedbackRecords,
  searchV3FeedbackRecords,
  updateV3FeedbackRecord,
} from "@/app/api/v3/feedbackRecords/lib/operations";
import { buildV3AuditLog, queueV3AuditLog } from "@/app/api/v3/lib/audit";
import {
  noContentResponse,
  problemBadRequest,
  problemForbidden,
  successListResponse,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { UNKNOWN_DATA } from "@/modules/ee/audit-logs/types/audit-log";
import { responseToMcpToolResult } from "../errors";
import { registerFeedbackRecordTools } from "./feedback-records";
import { ZMcpUpdateFeedbackRecordInput } from "./schemas";
import {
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

// Real behaviour, wrapped so one test can make building the result fail after the write committed.
vi.mock("../errors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../errors")>();
  return { ...actual, responseToMcpToolResult: vi.fn(actual.responseToMcpToolResult) };
});

vi.mock("@/app/api/v3/feedbackRecords/lib/operations", () => ({
  countV3FeedbackRecords: vi.fn(),
  createV3FeedbackRecord: vi.fn(),
  createV3FeedbackRecords: vi.fn(),
  deleteV3FeedbackRecord: vi.fn(),
  findSimilarV3FeedbackRecords: vi.fn(),
  getV3FeedbackRecord: vi.fn(),
  listV3FeedbackDatasets: vi.fn(),
  listV3FeedbackRecords: vi.fn(),
  searchV3FeedbackRecords: vi.fn(),
  updateV3FeedbackRecord: vi.fn(),
}));

vi.mock("@/app/api/v3/lib/audit", () => ({
  buildV3AuditLog: vi.fn(),
  queueV3AuditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@formbricks/logger", () => ({
  logger: { warn: vi.fn(), withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })) },
}));

const recordId = "019fa338-f494-7384-b34e-01739783d280";

const workspaceId = "clxx1234567890123456789012";
const directoryId = "clfd1234567890123456789012";

const apiKeyAuth = {
  type: "apiKey" as const,
  apiKeyId: "key_1",
  organizationId: "org_1",
  organizationAccess: { accessControl: { read: true, write: true } },
  workspacePermissions: [{ workspaceId, workspaceName: "Workspace", permission: ApiKeyPermission.write }],
};

const authInfo = {
  token: "key_1",
  clientId: "key_1",
  scopes: ["feedbackRecords:read", "feedbackRecords:write"],
  extra: { formbricksAuthentication: apiKeyAuth, requestId: "req_tool" },
};

const readOnlyAuthInfo = { ...authInfo, scopes: ["feedbackRecords:read"] };
const noFeedbackScopeAuthInfo = { ...authInfo, scopes: ["surveys:read", "surveys:write"] };

function createToolServer() {
  const tools = new Map<string, { config: Record<string, unknown>; handler: TToolHandler }>();
  const server = {
    registerTool: vi.fn((name: string, config: Record<string, unknown>, handler: TToolHandler) => {
      tools.set(name, { config, handler });
    }),
  };
  registerFeedbackRecordTools(server as unknown as Parameters<typeof registerFeedbackRecordTools>[0]);
  return { server, tools };
}

beforeEach(() => {
  vi.clearAllMocks();
});

/**
 * The registered `inputSchema` is what the model is actually shown, and until now nothing executed it:
 * every test here calls handlers directly with already-shaped objects, so a schema that had silently
 * degraded — `.shape` coming back undefined and the SDK registering an empty object, which accepts
 * anything — would have gone unnoticed. These assertions run the real thing.
 */
describe("feedback-record tool input schemas", () => {
  // SDK v2 registers a schema instance rather than a raw shape, so this returns the ZodObject itself and
  // the field-level assertions below read through `.shape`.
  const schemaOf = (tool: string) => {
    const { tools } = createToolServer();
    return tools.get(tool)!.config.inputSchema as z.ZodObject<Record<string, z.ZodType>>;
  };
  const shapeOf = (tool: string) => schemaOf(tool).shape;

  test("exposes every filter the Hub accepts on list_feedback_records, plus the fields projection", () => {
    const shape = shapeOf("list_feedback_records");

    expect(Object.keys(shape).sort()).toEqual([
      "created_since",
      "created_until",
      "cursor",
      "datasetId",
      "emotions",
      "field_group_id",
      "field_id",
      "field_type",
      "fields",
      "has_emotions",
      "has_sentiment",
      "has_translation",
      "language",
      "limit",
      "order",
      "sentiment",
      "sentiment_score_max",
      "sentiment_score_min",
      "since",
      "sort",
      "source_id",
      "source_name",
      "source_type",
      "submission_id",
      "until",
      "updated_since",
      "updated_until",
      "user_id",
      "value_date_max",
      "value_date_min",
      "value_id",
      "value_number_max",
      "value_number_min",
      "workspaceId",
    ]);
  });

  test("omits ordering from count_feedback_records, which the Hub does not accept it on", () => {
    const shape = shapeOf("count_feedback_records");

    expect(shape).not.toHaveProperty("sort");
    expect(shape).not.toHaveProperty("order");
    expect(shape).not.toHaveProperty("limit");
    expect(shape).not.toHaveProperty("cursor");
    // ...but it does take the filters, so a count describes the set the equivalent list returns.
    expect(shape).toHaveProperty("sentiment");
    expect(shape).toHaveProperty("has_sentiment");
  });

  test("validates a multi-value filter and rejects an unknown one", () => {
    // The schema the model is handed has to accept the array form, or the OR-ing is unreachable in
    // practice no matter what the operations layer supports. No `.strict()` added here, deliberately:
    // the registered schema carries it now (ENG-2256), so the unknown-key rejection below is a property
    // of what the tool actually advertises rather than of this test's own construction.
    const schema = schemaOf("list_feedback_records");

    expect(schema.safeParse({ workspaceId, source_type: ["survey", "review"] }).success).toBe(true);
    expect(schema.safeParse({ workspaceId, source_type: "survey" }).success).toBe(true);
    expect(schema.safeParse({ workspaceId, has_sentiment: false }).success).toBe(true);
    expect(schema.safeParse({ workspaceId, sentiment: ["nope"] }).success).toBe(false);
    expect(schema.safeParse({ workspaceId, userId: "u1" }).success).toBe(false);
  });

  /**
   * `fields` is a projection, so a name no record carries must be an error: dropped, the caller would
   * get records without the key it asked for and read the absence as "not recorded". `id` is rejected
   * too, because it is always kept and listing it would suggest it can be dropped. An empty list is
   * rejected as well: it would read as "ids only", which is not a projection a caller can act on.
   */
  test("only accepts field names a record actually carries on the fields projection", () => {
    const schema = schemaOf("list_feedback_records");

    expect(
      schema.safeParse({ workspaceId, fields: ["field_label", "value_text", "sentiment"] }).success
    ).toBe(true);
    expect(schema.safeParse({ workspaceId, fields: ["value"] }).success).toBe(false);
    expect(schema.safeParse({ workspaceId, fields: ["id"] }).success).toBe(false);
    expect(schema.safeParse({ workspaceId, fields: [] }).success).toBe(false);
  });

  test("describes every argument, since the description is what the model reads", () => {
    const shape = shapeOf("list_feedback_records");

    for (const [name, field] of Object.entries(shape)) {
      expect(field.description, `${name} has no description`).toBeTruthy();
    }
  });
});

/**
 * ENG-2256's reported symptom, pinned end-to-end against the real SDK: `count_feedback_records` with the
 * pre-#8650 spelling `userId` (instead of `user_id`) had the unknown key stripped, so the query ran
 * unfiltered and returned the count for every record in the dataset while reporting success.
 *
 * Every other test in this file calls the registered handler directly, which skips the SDK's
 * `validateToolInput` entirely — the exact reason that was invisible from our side of the boundary for as
 * long as it was. These go through a real `McpServer` and a real `tools/call`.
 *
 * What this does NOT prove: that the `.strict()` on `ZMcpCountFeedbackRecordsInput` is load-bearing. That
 * schema extends the already-`.strict()` `ZV3FeedbackRecordFilters` and Zod 4's `.extend()` carries
 * strictness over, so these pass either way — for the feedback-record tools the hole closes on the v2
 * migration alone (a schema instance instead of a raw `.shape`). The equivalent test in `surveys.test.ts`
 * covers a plain `z.object` schema, where removing `.strict()` does fail.
 */
describe("tool arguments are validated by the SDK (ENG-2256)", () => {
  const callTool = (name: string, args: Record<string, unknown>, era?: ToolCallEra) =>
    callToolOverHttp({ registerTools: registerFeedbackRecordTools, authInfo, name, args, era });

  test.each(["modern", "legacy"] as const)(
    "rejects a misspelled filter instead of running the query unfiltered (%s era)",
    async (era) => {
      // Mocked to a wrong-but-plausible answer on purpose: before ENG-2256 this is the number the agent
      // got back and reported as the count for one user.
      vi.mocked(countV3FeedbackRecords).mockResolvedValue(successResponse({ count: 9999 }) as never);

      const outcome = await callTool("count_feedback_records", { workspaceId, userId: "user_1" }, era);

      expect(outcome.result?.isError).toBe(true);
      expect(errorText(outcome)).toContain("userId");
      // The point of the fix: the operation is never reached, so there is no count to mistake for an
      // answer. Asserting the error alone would still pass if the query had run first.
      expect(countV3FeedbackRecords).not.toHaveBeenCalled();
    }
  );

  test("accepts the correct spelling and reaches the operation", async () => {
    vi.mocked(countV3FeedbackRecords).mockResolvedValue(successResponse({ count: 3 }) as never);

    const outcome = await callTool("count_feedback_records", { workspaceId, user_id: "user_1" });

    expect(outcome.result?.isError).toBeUndefined();
    expect(countV3FeedbackRecords).toHaveBeenCalled();
  });

  /**
   * The batch tool's records are array *elements*, so the outer `.strict()` says nothing about them. Found
   * while re-reviewing the nested-strictness fix: a misspelled `user_id` inside a record was dropped and
   * every record was created with no user attribution, reported as success — the ticket's own field, in the
   * one place a silent drop does the most damage.
   *
   * The record below is complete and valid on purpose. An earlier version of this test used an invalid
   * `field_type` and "passed" because the batch rejected *that* instead of the unknown key — a false
   * positive that hid the bug. Note also that a misspelled *required* value still trips the
   * field_type/value rule; only optional fields like `user_id` vanish quietly, which is why this asserts
   * on one of those.
   */
  const validRecord = {
    source_type: "survey",
    field_id: "q1",
    field_type: "text" as const,
    value_text: "it works",
  };

  test("rejects a misspelled key inside a batch record", async () => {
    const outcome = await callTool("create_feedback_records", {
      workspaceId,
      records: [{ ...validRecord, userId: "user_1" }],
    });

    expect(outcome.result?.isError).toBe(true);
    expect(errorText(outcome)).toContain("userId");
    expect(createV3FeedbackRecords).not.toHaveBeenCalled();
  });

  test("still accepts a valid batch record", async () => {
    vi.mocked(createV3FeedbackRecords).mockResolvedValue(
      successResponse({ data: [], meta: { failed: 0 } }) as never
    );

    const outcome = await callTool("create_feedback_records", {
      workspaceId,
      records: [{ ...validRecord, user_id: "user_1" }],
    });

    expect(outcome.result?.isError).toBeUndefined();
    expect(createV3FeedbackRecords).toHaveBeenCalled();
  });

  /**
   * ENG-7508's `fields` projection. A name no record carries must be refused at the surface: dropped, a
   * caller would read the missing key as "not recorded", which is a wrong answer rather than an error.
   */
  test.each(["modern", "legacy"] as const)(
    "rejects an unknown fields projection name (%s era)",
    async (era) => {
      const outcome = await callTool("list_feedback_records", { workspaceId, fields: ["bogus"] }, era);

      expect(outcome.result?.isError).toBe(true);
      expect(errorText(outcome)).toContain("fields");
      expect(listV3FeedbackRecords).not.toHaveBeenCalled();
    }
  );

  test("accepts a declared fields projection and keeps it out of the operation", async () => {
    vi.mocked(listV3FeedbackRecords).mockResolvedValue(
      successListResponse([], { limit: 20, nextCursor: null }, { requestId: "req_tool" })
    );

    const outcome = await callTool("list_feedback_records", { workspaceId, fields: ["value_text"] });

    expect(outcome.result?.isError).toBeUndefined();
    // The projection is MCP-local; the v3 list schema is strict and would answer 422 to a stray `fields`.
    expect(vi.mocked(listV3FeedbackRecords).mock.calls[0][0]).not.toHaveProperty("fields");
  });
});

describe("registerFeedbackRecordTools", () => {
  test("registers the ten feedback-record tools in order", () => {
    const { tools } = createToolServer();
    expect(Array.from(tools.keys())).toEqual([
      "list_feedback_datasets",
      "list_feedback_records",
      "count_feedback_records",
      "get_feedback_record",
      "create_feedback_record",
      "create_feedback_records",
      "update_feedback_record",
      "delete_feedback_record",
      "search_feedback_records",
      "find_similar_feedback_records",
    ]);
  });

  test("marks read tools read-only and create as a non-idempotent write", () => {
    const { tools } = createToolServer();
    expect(tools.get("list_feedback_records")!.config.annotations).toMatchObject({
      readOnlyHint: true,
      idempotentHint: true,
    });
    expect(tools.get("create_feedback_record")!.config.annotations).toMatchObject({
      readOnlyHint: false,
      idempotentHint: false,
    });
  });

  // The destructive hint is what lets a client warn (or ask) before an irreversible call, so it is pinned:
  // delete is the only tool here that removes data, and the searches must not be mistaken for writes.
  test("marks update destructive too, matching patch_survey", () => {
    const { tools } = createToolServer();
    expect(tools.get("update_feedback_record")!.config.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
  });

  test("marks delete destructive, and both searches as read-only", () => {
    const { tools } = createToolServer();
    expect(tools.get("delete_feedback_record")!.config.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
    for (const name of ["search_feedback_records", "find_similar_feedback_records"]) {
      expect(tools.get(name)!.config.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      });
    }
  });
});

describe("list_feedback_datasets", () => {
  test("delegates to listV3FeedbackDatasets and returns structured content", async () => {
    vi.mocked(listV3FeedbackDatasets).mockResolvedValue(
      successListResponse(
        [{ id: directoryId, name: "Support" }],
        { nextCursor: null, totalCount: 1 },
        {
          requestId: "req_tool",
        }
      )
    );
    const { tools } = createToolServer();

    const result = await tools
      .get("list_feedback_datasets")!
      .handler({ workspaceId }, { http: { authInfo } });

    expect(listV3FeedbackDatasets).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId, authentication: apiKeyAuth, instance: "/api/mcp" })
    );
    expect(result.structuredContent.data).toEqual([{ id: directoryId, name: "Support" }]);
  });
});

describe("list_feedback_records", () => {
  const record = {
    id: "019fa338-f494-7384-b34e-01739783d280",
    dataset_id: directoryId,
    source_type: "survey",
    field_id: "q1",
    field_type: "text",
    field_label: "What should we improve?",
    value_text: "Faster checkout.",
    sentiment: "negative",
    collected_at: "2026-04-21T10:00:00.000Z",
  };
  const meta = {
    datasetId: directoryId,
    datasetName: "Support",
    limit: 20,
    nextCursor: null,
  };

  test("passes filters through to listV3FeedbackRecords", async () => {
    vi.mocked(listV3FeedbackRecords).mockResolvedValue(
      successListResponse([], { limit: 25, nextCursor: null }, { requestId: "req_tool" })
    );
    const { tools } = createToolServer();

    await tools
      .get("list_feedback_records")!
      .handler(
        { workspaceId, datasetId: directoryId, limit: 25, source_type: "survey", field_type: "text" },
        { http: { authInfo } }
      );

    expect(listV3FeedbackRecords).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId,
        datasetId: directoryId,
        limit: 25,
        source_type: "survey",
        field_type: "text",
      })
    );
  });

  /**
   * `fields` is projected here rather than remotely, and it must not reach the operation: the v3 list
   * schema is strict, so a stray `fields` would be refused as an unknown parameter before the Hub call.
   */
  test("projects each record down to the requested fields, keeping id", async () => {
    vi.mocked(listV3FeedbackRecords).mockResolvedValue(
      successListResponse([record], meta, { requestId: "req_tool" })
    );
    const { tools } = createToolServer();

    const result = await tools
      .get("list_feedback_records")!
      .handler({ workspaceId, fields: ["field_label", "value_text"] }, { http: { authInfo } });

    expect(vi.mocked(listV3FeedbackRecords).mock.calls[0][0]).not.toHaveProperty("fields");
    expect(result.structuredContent).toEqual({
      data: [{ id: record.id, field_label: record.field_label, value_text: record.value_text }],
      meta,
      requestId: "req_tool",
    });
  });

  test("returns full records when fields is omitted", async () => {
    vi.mocked(listV3FeedbackRecords).mockResolvedValue(
      successListResponse([record], meta, { requestId: "req_tool" })
    );
    const { tools } = createToolServer();

    const result = await tools.get("list_feedback_records")!.handler({ workspaceId }, { http: { authInfo } });

    expect(result.structuredContent).toEqual({
      data: [record],
      meta,
      requestId: "req_tool",
    });
  });

  test("returns an insufficient-scope error and skips the op without the read scope", async () => {
    const { tools } = createToolServer();

    const result = await tools
      .get("list_feedback_records")!
      .handler({ workspaceId }, { http: { authInfo: noFeedbackScopeAuthInfo } });

    expect(result.isError).toBe(true);
    expect(listV3FeedbackRecords).not.toHaveBeenCalled();
  });
});

describe("get_feedback_record", () => {
  test("delegates to getV3FeedbackRecord and returns its taxonomy projection", async () => {
    vi.mocked(getV3FeedbackRecord).mockResolvedValue(
      successResponse(
        { id: "rec-1", taxonomy: { status: "classified", run_id: "run-1", path: [] } },
        { requestId: "req_tool" }
      )
    );
    const { tools } = createToolServer();

    const result = await tools
      .get("get_feedback_record")!
      .handler({ workspaceId, feedbackRecordId: recordId }, { http: { authInfo } });

    expect(getV3FeedbackRecord).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId, feedbackRecordId: recordId })
    );
    expect(result.structuredContent.data).toHaveProperty("taxonomy", {
      status: "classified",
      run_id: "run-1",
      path: [],
    });
  });

  test("returns null taxonomy without failing when the Hub cannot supply it", async () => {
    vi.mocked(getV3FeedbackRecord).mockResolvedValue(
      successResponse({ id: "rec-1", taxonomy: null }, { requestId: "req_tool" })
    );
    const { tools } = createToolServer();

    const result = await tools
      .get("get_feedback_record")!
      .handler({ workspaceId, feedbackRecordId: recordId }, { http: { authInfo } });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.data).toHaveProperty("taxonomy", null);
  });
});

describe("create_feedback_record", () => {
  const body = {
    workspaceId,
    source_type: "call_notes",
    field_id: "note",
    field_type: "text",
    value_text: "hi",
  };

  test("delegates with body, builds and queues the audit log, and marks success", async () => {
    // Not a real status: the test reads it back to see the handler overwrote it.
    const auditLog = { status: "attempted" } as unknown as TV3AuditLog;
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(createV3FeedbackRecord).mockResolvedValue(
      successResponse({ id: "rec-1" }, { requestId: "req_tool", status: 201 })
    );
    const { tools } = createToolServer();

    await tools.get("create_feedback_record")!.handler(body, { http: { authInfo } });

    expect(buildV3AuditLog).toHaveBeenCalledWith(
      apiKeyAuth,
      "created",
      "feedbackRecord",
      ABSOLUTE_MCP_AUDIT_URL
    );
    expect(createV3FeedbackRecord).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId, body, authentication: apiKeyAuth })
    );
    expect(auditLog.status).toBe("success");
    expect(queueV3AuditLog).toHaveBeenCalled();
  });

  test("requires the write scope", async () => {
    const { tools } = createToolServer();

    const result = await tools
      .get("create_feedback_record")!
      .handler(body, { http: { authInfo: readOnlyAuthInfo } });

    expect(result.isError).toBe(true);
    expect(createV3FeedbackRecord).not.toHaveBeenCalled();
  });

  // The invariant is "a failed mutation is never silently unaudited" — including when the operation throws
  // rather than returning a problem response. Without this the catch branch is unguarded.
  test("still queues a failure audit event when the operation throws, and rethrows", async () => {
    const auditLog: Partial<TV3AuditLog> = { status: "failure" };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(createV3FeedbackRecord).mockRejectedValue(new Error("boom"));
    const { tools } = createToolServer();

    await expect(tools.get("create_feedback_record")!.handler(body, { http: { authInfo } })).rejects.toThrow(
      "boom"
    );

    expect(auditLog.eventId).toBe("req_tool");
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.anything());
  });

  // buildAuditLogBaseObject seeds status:"failure"; a failed create must keep that and carry an eventId
  // for correlation. The operations layer intentionally no longer sets eventId (this layer does), so this
  // is the only guard on that invariant.
  test("queues a failure audit event with an eventId when the create fails", async () => {
    const auditLog: Partial<TV3AuditLog> = { status: "failure" };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(createV3FeedbackRecord).mockResolvedValue(
      problemBadRequest("req_tool", "rejected", { instance: "/api/mcp" })
    );
    const { tools } = createToolServer();

    const result = await tools.get("create_feedback_record")!.handler(body, { http: { authInfo } });

    expect(result.isError).toBe(true);
    expect(auditLog.status).toBe("failure");
    expect(auditLog.eventId).toBe("req_tool");
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.anything());
  });
});

describe("delete_feedback_record", () => {
  const input = { workspaceId, feedbackRecordId: recordId, datasetId: directoryId, confirm: true };

  test("delegates to deleteV3FeedbackRecord and audits the deletion as a success", async () => {
    const auditLog: Partial<TV3AuditLog> = { status: "failure" };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(deleteV3FeedbackRecord).mockResolvedValue(noContentResponse({ requestId: "req_tool" }));
    const { tools } = createToolServer();

    const result = await tools.get("delete_feedback_record")!.handler(input, { http: { authInfo } });

    expect(buildV3AuditLog).toHaveBeenCalledWith(
      apiKeyAuth,
      "deleted",
      "feedbackRecord",
      ABSOLUTE_MCP_AUDIT_URL
    );
    expect(deleteV3FeedbackRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId,
        feedbackRecordId: recordId,
        datasetId: directoryId,
        authentication: apiKeyAuth,
        auditLog,
      })
    );
    expect(auditLog.status).toBe("success");
    expect(queueV3AuditLog).toHaveBeenCalled();
    // A 204 carries no body; the tool result must still read as a success, not an error.
    expect(result.isError).toBeUndefined();
  });

  // A read-only key must not be able to destroy data — the single most important guard on this tool.
  test("requires the write scope and never reaches the operation", async () => {
    const { tools } = createToolServer();

    const result = await tools
      .get("delete_feedback_record")!
      .handler(input, { http: { authInfo: readOnlyAuthInfo } });

    expect(result.isError).toBe(true);
    expect(deleteV3FeedbackRecord).not.toHaveBeenCalled();
  });

  test("queues a failure audit event with an eventId when the delete is refused", async () => {
    const auditLog: Partial<TV3AuditLog> = { status: "failure" };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(deleteV3FeedbackRecord).mockResolvedValue(
      problemForbidden("req_tool", "You are not authorized to access this feedback record", "/api/mcp")
    );
    const { tools } = createToolServer();

    const result = await tools.get("delete_feedback_record")!.handler(input, { http: { authInfo } });

    expect(result.isError).toBe(true);
    expect(auditLog.status).toBe("failure");
    expect(auditLog.eventId).toBe("req_tool");
    expect(queueV3AuditLog).toHaveBeenCalledWith(auditLog, "req_tool", expect.anything());
  });
});

describe("search_feedback_records", () => {
  test("passes the query and similarity params through", async () => {
    vi.mocked(searchV3FeedbackRecords).mockResolvedValue(
      successListResponse(
        [{ feedback_record_id: recordId, score: 0.82, field_label: "Q1", value_text: "slow checkout" }],
        { limit: 10, nextCursor: null, minScore: 0.5 },
        { requestId: "req_tool" }
      )
    );
    const { tools } = createToolServer();

    const result = await tools
      .get("search_feedback_records")!
      .handler(
        { workspaceId, query: "checkout is confusing", limit: 5, minScore: 0.6 },
        { http: { authInfo } }
      );

    expect(searchV3FeedbackRecords).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId,
        query: "checkout is confusing",
        limit: 5,
        minScore: 0.6,
        authentication: apiKeyAuth,
        instance: "/api/mcp",
      })
    );
    expect(result.structuredContent.data).toEqual([
      { feedback_record_id: recordId, score: 0.82, field_label: "Q1", value_text: "slow checkout" },
    ]);
  });

  test("requires the read scope", async () => {
    const { tools } = createToolServer();

    const result = await tools
      .get("search_feedback_records")!
      .handler({ workspaceId, query: "anything" }, { http: { authInfo: noFeedbackScopeAuthInfo } });

    expect(result.isError).toBe(true);
    expect(searchV3FeedbackRecords).not.toHaveBeenCalled();
  });
});

describe("find_similar_feedback_records", () => {
  test("delegates to findSimilarV3FeedbackRecords with the anchor record id", async () => {
    vi.mocked(findSimilarV3FeedbackRecords).mockResolvedValue(
      successListResponse([], { limit: 10, nextCursor: null, minScore: 0.5 }, { requestId: "req_tool" })
    );
    const { tools } = createToolServer();

    await tools
      .get("find_similar_feedback_records")!
      .handler({ workspaceId, feedbackRecordId: recordId, minScore: 0.9 }, { http: { authInfo } });

    expect(findSimilarV3FeedbackRecords).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId, feedbackRecordId: recordId, minScore: 0.9 })
    );
  });

  test("requires the read scope", async () => {
    const { tools } = createToolServer();

    const result = await tools
      .get("find_similar_feedback_records")!
      .handler({ workspaceId, feedbackRecordId: recordId }, { http: { authInfo: noFeedbackScopeAuthInfo } });

    expect(result.isError).toBe(true);
    expect(findSimilarV3FeedbackRecords).not.toHaveBeenCalled();
  });
});

describe("count_feedback_records", () => {
  test("passes the filters through and returns the count", async () => {
    vi.mocked(countV3FeedbackRecords).mockResolvedValue(
      successResponse(
        {
          count: 7,
          datasetId: directoryId,
          datasetName: "Support",
          dataset_id: directoryId,
          dataset_name: "Support",
        },
        { requestId: "req_tool" }
      )
    );
    const { tools } = createToolServer();

    const result = await tools
      .get("count_feedback_records")!
      .handler({ workspaceId, user_id: "user-1", field_type: "text" }, { http: { authInfo } });

    expect(countV3FeedbackRecords).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId, user_id: "user-1", field_type: "text", instance: "/api/mcp" })
    );
    expect(result.structuredContent.data).toHaveProperty("count", 7);
    expect(result.structuredContent.data).toMatchObject({
      datasetId: directoryId,
      datasetName: "Support",
      dataset_id: directoryId,
      dataset_name: "Support",
    });
  });

  test("requires the read scope", async () => {
    const { tools } = createToolServer();

    const result = await tools
      .get("count_feedback_records")!
      .handler({ workspaceId }, { http: { authInfo: noFeedbackScopeAuthInfo } });

    expect(result.isError).toBe(true);
    expect(countV3FeedbackRecords).not.toHaveBeenCalled();
  });
});

describe("create_feedback_records", () => {
  // buildAuditLogBaseObject seeds `targetId` with the UNKNOWN_DATA placeholder and the batch path
  // branches on it, so the mock has to carry it. Omitting it (as these tests used to) makes a plain
  // truthiness check pass here while matching every entry in production — which is how the batch path
  // came to emit success events for records the Hub had rejected.
  const makeAuditLog = (): Partial<TV3AuditLog> => ({ status: "failure", targetId: UNKNOWN_DATA });
  const records = [
    { source_type: "call_notes", field_id: "note", field_type: "text", value_text: "one" },
    { source_type: "call_notes", field_id: "note", field_type: "text", value_text: "two" },
  ];
  const input = { workspaceId, records };

  test("requires the write scope", async () => {
    const { tools } = createToolServer();

    const result = await tools
      .get("create_feedback_records")!
      .handler(input, { http: { authInfo: readOnlyAuthInfo } });

    expect(result.isError).toBe(true);
    expect(createV3FeedbackRecords).not.toHaveBeenCalled();
  });

  /**
   * ENG-7508: the batch answer is the created ids plus `meta` by default. An import loops over thousands
   * of records, and echoing each full record back is the largest thing in that loop's context for no
   * information the caller did not just send — except the ids, which `meta.failures` and a follow-up
   * fetch need.
   */
  describe("response_format", () => {
    const createdRecord = {
      id: "019fa338-f494-7384-b34e-01739783d280",
      dataset_id: directoryId,
      source_type: "call_notes",
      field_id: "note",
      field_type: "text",
      value_text: "one",
    };
    const meta = {
      requested: 2,
      created: 1,
      failed: 1,
      failures: [{ index: 1, detail: "duplicate record for (tenant_id, submission_id, field_id)" }],
      datasetId: directoryId,
      datasetName: "Support",
    };

    test("is concise by default: created ids and meta, never the full records", async () => {
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(makeAuditLog());
      vi.mocked(createV3FeedbackRecords).mockResolvedValue(
        successListResponse([createdRecord], meta, { requestId: "req_tool" })
      );
      const { tools } = createToolServer();

      const result = await tools.get("create_feedback_records")!.handler(input, { http: { authInfo } });

      const forwarded = vi.mocked(createV3FeedbackRecords).mock.calls[0][0];
      // `response_format` is an MCP projection switch, not a record field for the v3 body.
      expect(forwarded.body).toEqual(input);
      expect(forwarded.body).not.toHaveProperty("response_format");
      expect(result.structuredContent).toEqual({
        data: [{ id: createdRecord.id }],
        meta,
        requestId: "req_tool",
      });
    });

    test("returns the full created records with response_format: detailed", async () => {
      vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(makeAuditLog());
      vi.mocked(createV3FeedbackRecords).mockResolvedValue(
        successListResponse([createdRecord], meta, { requestId: "req_tool" })
      );
      const { tools } = createToolServer();

      const result = await tools
        .get("create_feedback_records")!
        .handler({ ...input, response_format: "detailed" }, { http: { authInfo } });

      expect(vi.mocked(createV3FeedbackRecords).mock.calls[0][0].body).toEqual({
        workspaceId,
        records,
      });
      expect(vi.mocked(createV3FeedbackRecords).mock.calls[0][0].body).not.toHaveProperty("response_format");
      expect(result.structuredContent).toEqual({
        data: [createdRecord],
        meta,
        requestId: "req_tool",
      });
    });
  });

  // One creation is one audit event, so a batch of N creations must be N events — not one summary event
  // that loses which records were written.
  test("queues one success audit event per created record", async () => {
    const built: Partial<TV3AuditLog>[] = [];
    vi.mocked(buildV3AuditLog, { partial: true }).mockImplementation(() => {
      const auditLog = makeAuditLog();
      built.push(auditLog);
      return auditLog;
    });
    vi.mocked(createV3FeedbackRecords).mockImplementation(async ({ auditLogs }) => {
      // Stand in for the operation: it stamps only the records it actually created.
      const [created] = auditLogs ?? [];
      if (created) created.targetId = "rec-1";
      return successListResponse([{ id: "rec-1" }], { created: 1, failed: 1 }, { requestId: "req_tool" });
    });
    const { tools } = createToolServer();

    await tools.get("create_feedback_records")!.handler(input, { http: { authInfo } });

    expect(built).toHaveLength(2);
    expect(queueV3AuditLog).toHaveBeenCalledTimes(1);
    expect(built[0].status).toBe("success");
    expect(built[1].status).toBe("failure");
    // The rejected record keeps the placeholder, so it must never be reported as a creation: an
    // audit trail that invents records is worse than one with gaps.
    expect(built[1].targetId).toBe(UNKNOWN_DATA);
    expect(vi.mocked(queueV3AuditLog).mock.calls[0][0]).toBe(built[0]);
  });

  /**
   * The success events must be queued exactly once even when building the result throws: the wrapper
   * queues them on the way out, and the catch queues again on a throw, so building the result before
   * `queueOutcome` is what keeps that failure from duplicating every creation.
   */
  test("does not queue a creation twice when building the result throws after the write", async () => {
    const built: Partial<TV3AuditLog>[] = [];
    vi.mocked(buildV3AuditLog, { partial: true }).mockImplementation(() => {
      const auditLog = makeAuditLog();
      built.push(auditLog);
      return auditLog;
    });
    vi.mocked(createV3FeedbackRecords).mockImplementation(async ({ auditLogs }) => {
      const [created] = auditLogs ?? [];
      if (created) created.targetId = "rec-1";
      return successResponse({ data: [{ id: "rec-1" }], meta: { created: 1, failed: 0, failures: [] } });
    });
    vi.mocked(responseToMcpToolResult).mockRejectedValueOnce(new Error("boom"));
    const { tools } = createToolServer();

    await expect(
      tools.get("create_feedback_records")!.handler(input, { http: { authInfo } })
    ).rejects.toThrow("boom");

    // One event, once: the stamped creation, queued by the catch because the call failed after it.
    expect(queueV3AuditLog).toHaveBeenCalledTimes(1);
    expect(vi.mocked(queueV3AuditLog).mock.calls[0][0]).toBe(built[0]);
    expect(built[0].status).toBe("success");
  });

  /** A body the concise projection cannot read is handed back unprojected rather than failing the call. */
  test("queues a committed creation once, as a success, when its response cannot be projected", async () => {
    const built: Partial<TV3AuditLog>[] = [];
    vi.mocked(buildV3AuditLog, { partial: true }).mockImplementation(() => {
      const auditLog = makeAuditLog();
      built.push(auditLog);
      return auditLog;
    });
    vi.mocked(createV3FeedbackRecords).mockImplementation(async ({ auditLogs }) => {
      const [created] = auditLogs ?? [];
      if (created) created.targetId = "rec-1";
      // A 200 whose body is not JSON: the concise projection cannot read it and hands it back unchanged.
      return new Response("not json", { status: 200 });
    });
    const { tools } = createToolServer();

    const result = await tools.get("create_feedback_records")!.handler(input, { http: { authInfo } });

    // Not reported as a failure: the write committed, and the caller can list the records it made.
    expect(result.isError).toBeFalsy();

    // The records exist, so the event says so, once.
    expect(queueV3AuditLog).toHaveBeenCalledTimes(1);
    expect(vi.mocked(queueV3AuditLog).mock.calls[0][0]).toBe(built[0]);
    expect(built[0].status).toBe("success");
  });

  test("still queues a failure event when the batch operation throws, and rethrows", async () => {
    const built: Partial<TV3AuditLog>[] = [];
    vi.mocked(buildV3AuditLog, { partial: true }).mockImplementation(() => {
      const auditLog = makeAuditLog();
      built.push(auditLog);
      return auditLog;
    });
    vi.mocked(createV3FeedbackRecords).mockRejectedValue(new Error("boom"));
    const { tools } = createToolServer();

    await expect(
      tools.get("create_feedback_records")!.handler(input, { http: { authInfo } })
    ).rejects.toThrow("boom");

    expect(queueV3AuditLog).toHaveBeenCalledTimes(1);
    expect(built[0].eventId).toBe("req_tool");
  });

  test("queues a single failure event when nothing was created", async () => {
    const built: Partial<TV3AuditLog>[] = [];
    vi.mocked(buildV3AuditLog, { partial: true }).mockImplementation(() => {
      const auditLog = makeAuditLog();
      built.push(auditLog);
      return auditLog;
    });
    vi.mocked(createV3FeedbackRecords).mockResolvedValue(
      problemBadRequest("req_tool", "rejected", { instance: "/api/mcp" })
    );
    const { tools } = createToolServer();

    const result = await tools.get("create_feedback_records")!.handler(input, { http: { authInfo } });

    expect(result.isError).toBe(true);
    expect(queueV3AuditLog).toHaveBeenCalledTimes(1);
    expect(built[0].eventId).toBe("req_tool");
  });
});

describe("update_feedback_record", () => {
  const input = { workspaceId, feedbackRecordId: recordId, value_text: "corrected" };

  test("delegates with the whole input as the body and audits as an update", async () => {
    const auditLog: Partial<TV3AuditLog> = { status: "failure" };
    vi.mocked(buildV3AuditLog, { partial: true }).mockReturnValue(auditLog);
    vi.mocked(updateV3FeedbackRecord).mockResolvedValue(
      successResponse({ id: recordId, value_text: "corrected" }, { requestId: "req_tool" })
    );
    const { tools } = createToolServer();

    await tools.get("update_feedback_record")!.handler(input, { http: { authInfo } });

    expect(buildV3AuditLog).toHaveBeenCalledWith(
      apiKeyAuth,
      "updated",
      "feedbackRecord",
      ABSOLUTE_MCP_AUDIT_URL
    );
    expect(updateV3FeedbackRecord).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId, feedbackRecordId: recordId, body: input, auditLog })
    );
    expect(auditLog.status).toBe("success");
  });

  test("requires the write scope", async () => {
    const { tools } = createToolServer();

    const result = await tools
      .get("update_feedback_record")!
      .handler(input, { http: { authInfo: readOnlyAuthInfo } });

    expect(result.isError).toBe(true);
    expect(updateV3FeedbackRecord).not.toHaveBeenCalled();
  });
});

/**
 * Pins the sharpest consequence of the ENG-2256 strictness: `update_feedback_record` accepts only the eight
 * mutable fields, so the obvious read-modify-write loop — fetch a record, change one value, send it back —
 * is now rejected where it used to have its provenance silently ignored.
 *
 * Deliberate (a misspelled `value_text` would otherwise vanish and the update would change nothing), but
 * only defensible because the rejection is actionable, which is what this asserts: every offending key is
 * named, so a caller can strip them and retry rather than guessing. Raised in review on #8859.
 */
describe("update_feedback_record round-trip", () => {
  const immutableOnARecord = {
    source_type: "survey",
    source_id: "srv_1",
    source_name: "NPS Q3",
    field_id: "q1",
    field_type: "text",
    field_label: "What could be better?",
    submission_id: "sub_1",
    collected_at: "2026-08-01T10:00:00Z",
  };

  test("rejects an echoed record and names every provenance key to strip", () => {
    const mutableEdit = {
      workspaceId,
      feedbackRecordId: recordId,
      value_text: "edited answer",
      user_id: "u_1",
      language: "en",
    };

    const result = ZMcpUpdateFeedbackRecordInput.safeParse({ ...mutableEdit, ...immutableOnARecord });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({
      code: "unrecognized_keys",
      keys: Object.keys(immutableOnARecord),
    });

    // The same edit with provenance stripped is accepted, so those keys are the only reason for the
    // rejection above — without this the assertion would hold even if the schema were broken some other way.
    expect(ZMcpUpdateFeedbackRecordInput.safeParse(mutableEdit).success).toBe(true);
  });
});

/**
 * ENG-2119 moved the scope gate out of the two shared handler factories and into `registerMcpTool`,
 * which turned one gate shared by all ten tools into ten independent per-tool arguments. Nothing pinned
 * those arguments: reverting a tool to a raw `server.registerTool` left the suite green, and so did
 * gating a read tool on the write scope. Both are exactly the mistakes the refactor makes easy.
 *
 * Driving each tool with the *opposite* feedback scope catches both in one assertion. An unguarded
 * registration produces no error at all; a tool wired to the wrong scope accepts the scope it should
 * refuse. Asserting the detail rather than `isError` alone is what stops a handler that fails for some
 * unrelated reason — a missing operation mock, say — from passing this as a scope denial.
 */
describe("every feedback-record tool is gated on its own scope", () => {
  const TOOL_SCOPES = [
    ["list_feedback_datasets", "read"],
    ["list_feedback_records", "read"],
    ["count_feedback_records", "read"],
    ["get_feedback_record", "read"],
    ["search_feedback_records", "read"],
    ["find_similar_feedback_records", "read"],
    ["create_feedback_record", "write"],
    ["create_feedback_records", "write"],
    ["update_feedback_record", "write"],
    ["delete_feedback_record", "write"],
  ] as const;

  /**
   * The roster has to be exhaustive or the check above is only as good as someone remembering to extend
   * it: an eleventh tool registered with a raw `server.registerTool` would be both ungated and absent
   * from `TOOL_SCOPES`, so every case below would still pass. Comparing against what the module actually
   * registers is what makes "every tool" true rather than "every tool we listed". A removed tool left
   * behind here fails the same assertion, from the other side.
   */
  test("the roster covers exactly the tools the module registers", () => {
    const { tools } = createToolServer();

    expect([...tools.keys()].sort()).toEqual(TOOL_SCOPES.map(([tool]) => tool).sort());
  });

  test.each(TOOL_SCOPES)("%s refuses a key holding only the other scope", async (tool, kind) => {
    const { tools } = createToolServer();
    const other = kind === "read" ? "feedbackRecords:write" : "feedbackRecords:read";

    const result = await tools
      .get(tool)!
      .handler({ workspaceId }, { http: { authInfo: { ...authInfo, scopes: [other] } } });

    expect(result.isError).toBe(true);
    expect((result.structuredContent as { error: { detail: string } }).error.detail).toContain(
      `(feedbackRecords:${kind})`
    );
  });
});

describe("delete_feedback_record confirmation", () => {
  const input = { workspaceId, feedbackRecordId: recordId, datasetId: directoryId };

  test("asks the user instead of deleting when called without confirm", async () => {
    const { tools } = createToolServer();

    const result = (await tools
      .get("delete_feedback_record")!
      .handler(input, { http: { authInfo } })) as Record<string, unknown>;

    expect(result.resultType).toBe("input_required");
    expect(deleteV3FeedbackRecord).not.toHaveBeenCalled();
  });

  test("a model-asserted confirm does not delete when the client can ask the user", async () => {
    const { tools } = createToolServer();

    const result = (await tools
      .get("delete_feedback_record")!
      .handler({ ...input, confirm: true }, elicitingOAuthContext(authInfo))) as Record<string, unknown>;

    expect(result.resultType).toBe("input_required");
    expect(deleteV3FeedbackRecord).not.toHaveBeenCalled();
  });
});
