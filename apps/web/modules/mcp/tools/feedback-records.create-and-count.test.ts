import {
  ABSOLUTE_MCP_AUDIT_URL,
  apiKeyAuth,
  authInfo,
  createToolServer,
  directoryId,
  readOnlyAuthInfo,
  recordId,
  workspaceId,
} from "./__mocks__/feedback-records-setup";
import { describe, expect, test, vi } from "vitest";
import {
  countV3FeedbackRecords,
  createV3FeedbackRecord,
  deleteV3FeedbackRecord,
  findSimilarV3FeedbackRecords,
  getV3FeedbackRecord,
  listV3FeedbackDatasets,
  listV3FeedbackRecords,
  searchV3FeedbackRecords,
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

const noFeedbackScopeAuthInfo = { ...authInfo, scopes: ["surveys:read", "surveys:write"] };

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
