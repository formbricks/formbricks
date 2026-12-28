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
  createV3FeedbackRecords,
  deleteV3FeedbackRecord,
  updateV3FeedbackRecord,
} from "@/app/api/v3/feedbackRecords/lib/operations";
import { buildV3AuditLog, queueV3AuditLog } from "@/app/api/v3/lib/audit";
import {
  problemBadRequest,
  problemForbidden,
  successListResponse,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { UNKNOWN_DATA } from "@/modules/ee/audit-logs/types/audit-log";
import { responseToMcpToolResult } from "../errors";
import { ZMcpUpdateFeedbackRecordInput } from "./schemas";
import { elicitingOAuthContext } from "./test-utils";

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
    vi.mocked(createV3FeedbackRecords).mockImplementation(({ auditLogs }) => {
      // Stand in for the operation: it stamps only the records it actually created.
      const [created] = auditLogs ?? [];
      if (created) created.targetId = "rec-1";
      return Promise.resolve(
        successListResponse([{ id: "rec-1" }], { created: 1, failed: 1 }, { requestId: "req_tool" })
      );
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
    vi.mocked(createV3FeedbackRecords).mockImplementation(({ auditLogs }) => {
      const [created] = auditLogs ?? [];
      if (created) created.targetId = "rec-1";
      return Promise.resolve(
        successResponse({ data: [{ id: "rec-1" }], meta: { created: 1, failed: 0, failures: [] } })
      );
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
    vi.mocked(createV3FeedbackRecords).mockImplementation(({ auditLogs }) => {
      const [created] = auditLogs ?? [];
      if (created) created.targetId = "rec-1";
      // A 200 whose body is not JSON: the concise projection cannot read it and hands it back unchanged.
      return Promise.resolve(new Response("not json", { status: 200 }));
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

  test("names workspace Manage when a Write API key passes the scope check but cannot delete", async () => {
    vi.mocked(deleteV3FeedbackRecord).mockResolvedValueOnce(problemForbidden("req_tool"));
    const { tools } = createToolServer();

    const result = await tools
      .get("delete_feedback_record")!
      .handler({ ...input, confirm: true }, { http: { authInfo } });

    expect(result.structuredContent).toMatchObject({
      error: {
        status: 403,
        code: "forbidden",
        detail: "Not permitted: this API key needs Manage on the workspace to delete feedback records.",
      },
    });
  });

  test("preserves a specific dataset refusal for an API key", async () => {
    const detail = "You are not authorized to access this feedback dataset";
    vi.mocked(deleteV3FeedbackRecord).mockResolvedValueOnce(problemForbidden("req_tool", detail));
    const { tools } = createToolServer();

    const result = await tools
      .get("delete_feedback_record")!
      .handler({ ...input, confirm: true }, { http: { authInfo } });

    expect(result.structuredContent).toMatchObject({ error: { status: 403, detail } });
  });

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
