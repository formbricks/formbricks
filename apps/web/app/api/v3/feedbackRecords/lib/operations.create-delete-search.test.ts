import {
  base,
  directoryId,
  instance,
  otherDirectoryId,
  record,
  requestId,
  sessionAuth,
  workspaceId,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { getFeedbackDirectoriesByWorkspaceId } from "@/modules/ee/feedback-directory/lib/feedback-directory";
import {
  createFeedbackRecord,
  deleteFeedbackRecord,
  retrieveFeedbackRecord,
  semanticSearchFeedbackRecords,
} from "@/modules/hub/service";
import type { FeedbackRecordData } from "@/modules/hub/types";
import { createV3FeedbackRecord, deleteV3FeedbackRecord, searchV3FeedbackRecords } from "./operations";

describe("createV3FeedbackRecord", () => {
  const createdRecord: FeedbackRecordData = { ...record, source_type: "call_notes", value_text: "hi" };

  beforeEach(() => {
    vi.mocked(createFeedbackRecord).mockResolvedValue({ data: createdRecord, error: null });
  });

  test("requires readWrite access", async () => {
    await createV3FeedbackRecord({
      ...base,
      body: { source_type: "call_notes", field_id: "note", field_type: "text", value_text: "hi" },
    });

    expect(requireV3WorkspaceAccess).toHaveBeenCalledWith(
      null,
      workspaceId,
      "readWrite",
      requestId,
      instance
    );
  });

  test("injects the resolved tenant_id and ignores any tenant_id in the body", async () => {
    await createV3FeedbackRecord({
      ...base,
      body: {
        source_type: "call_notes",
        field_id: "note",
        field_type: "text",
        value_text: "hi",
        tenant_id: "attacker-tenant",
      },
    });

    const callArg = vi.mocked(createFeedbackRecord).mock.calls[0][0];
    expect(callArg.tenant_id).toBe(directoryId);
    expect(callArg.tenant_id).not.toBe("attacker-tenant");
  });

  test("generates a submission_id when omitted", async () => {
    await createV3FeedbackRecord({
      ...base,
      body: { source_type: "call_notes", field_id: "note", field_type: "text", value_text: "hi" },
    });

    const callArg = vi.mocked(createFeedbackRecord).mock.calls[0][0];
    expect(typeof callArg.submission_id).toBe("string");
    expect(callArg.submission_id.length).toBeGreaterThan(0);
  });

  test("returns 201 and stamps the audit log on success", async () => {
    const auditLog = { status: "attempted" } as unknown as TV3AuditLog;

    const response = await createV3FeedbackRecord({
      ...base,
      auditLog,
      body: { source_type: "call_notes", field_id: "note", field_type: "text", value_text: "hi" },
    });

    expect(response.status).toBe(201);
    expect(auditLog.organizationId).toBe("org_1");
    expect(auditLog.targetId).toBe(createdRecord.id);
    expect(auditLog.newObject).toBeDefined();
  });

  test("returns 422 for an invalid body (bad field_type) before calling the Hub", async () => {
    const response = await createV3FeedbackRecord({
      ...base,
      body: { source_type: "call_notes", field_id: "note", field_type: "not-a-type", value_text: "hi" },
    });

    expect(response.status).toBe(422);
    expect(createFeedbackRecord).not.toHaveBeenCalled();
  });

  // The Hub still owns content rules we don't duplicate (NUL bytes, its own limits) and reports them as
  // 400 — its field-level detail must reach the caller, or an agent can't correct its own request.
  // (Verified against a real Hub: a NUL byte in value_text produces exactly this shape.)
  test("relays the Hub's validation detail and invalid_params on a 400", async () => {
    vi.mocked(createFeedbackRecord).mockResolvedValue({
      data: null,
      error: {
        status: 400,
        message: "400 Bad Request",
        detail: "400 Bad Request",
        code: "validation",
        problemDetail: "One or more request parameters are invalid",
        invalidParams: [{ name: "value_text", reason: "must not contain NULL bytes" }],
      },
    });

    const response = await createV3FeedbackRecord({
      ...base,
      body: { source_type: "call_notes", field_id: "note", field_type: "text", value_text: "hi" },
    });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.detail).toBe("One or more request parameters are invalid");
    expect(body.invalid_params).toEqual([{ name: "value_text", reason: "must not contain NULL bytes" }]);
  });

  // The Hub accepts a record with no value at all, and this body ignores unknown keys, so a mistyped
  // field name would otherwise store an empty record and report success. Reachable over REST, where the
  // body is parsed as-is; the MCP tools wrap it in a strict schema and reject the typo before this runs
  // (ENG-2256), so REST is what this rule now protects.
  test("rejects a body whose field_type has no matching value, naming the expected field", async () => {
    const response = await createV3FeedbackRecord({
      ...base,
      // `valueText` is what the typo looks like once the unknown key has been dropped: no value at all.
      body: { source_type: "call_notes", field_id: "note", field_type: "text" },
    });
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.invalid_params).toEqual([
      expect.objectContaining({ name: "value_text", reason: expect.stringContaining("field_type") }),
    ]);
    expect(createFeedbackRecord).not.toHaveBeenCalled();
  });

  test.each([
    ["nps", "value_number"],
    ["boolean", "value_boolean"],
    ["date", "value_date"],
  ])("requires %s to carry %s", async (fieldType, expectedField) => {
    const response = await createV3FeedbackRecord({
      ...base,
      body: { source_type: "survey", field_id: "q", field_type: fieldType },
    });

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params[0].name).toBe(expectedField);
  });

  test("accepts a categorical record identified only by value_id", async () => {
    const response = await createV3FeedbackRecord({
      ...base,
      body: { source_type: "survey", field_id: "q", field_type: "categorical", value_id: "opt_1" },
    });

    expect(response.status).toBe(201);
  });

  test("maps a Hub duplicate/purge conflict to 409 rather than a misleading 502", async () => {
    vi.mocked(createFeedbackRecord).mockResolvedValue({
      data: null,
      error: {
        status: 409,
        message: "409 Conflict",
        detail: "409 Conflict",
        problemDetail: "duplicate record for (tenant_id, submission_id, field_id)",
      },
    });

    const response = await createV3FeedbackRecord({
      ...base,
      body: { source_type: "call_notes", field_id: "note", field_type: "text", value_text: "hi" },
    });

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toContain("duplicate record");
  });

  test("relays the Hub's own size-limit detail on a 413", async () => {
    vi.mocked(createFeedbackRecord).mockResolvedValue({
      data: null,
      error: {
        status: 413,
        message: "413",
        detail: "413",
        problemDetail: "request body exceeds 512 KiB",
      },
    });

    const relayed = await createV3FeedbackRecord({
      ...base,
      body: { source_type: "call_notes", field_id: "note", field_type: "text", value_text: "hi" },
    });

    expect(relayed.status).toBe(413);
    expect((await relayed.json()).detail).toContain("512 KiB");
  });

  test("maps a Hub 413 to payload-too-large rather than a misleading 502", async () => {
    vi.mocked(createFeedbackRecord).mockResolvedValue({
      data: null,
      error: { status: 413, message: "too big", detail: "too big" },
    });

    const response = await createV3FeedbackRecord({
      ...base,
      body: { source_type: "call_notes", field_id: "note", field_type: "text", value_text: "hi" },
    });

    expect(response.status).toBe(413);
  });

  // The cap is a byte budget, so it must not be fooled by multi-byte characters: 20k CJK characters is
  // ~60 KB of UTF-8 but only 20k UTF-16 code units.
  test("measures the metadata cap in bytes, not string length", async () => {
    const response = await createV3FeedbackRecord({
      ...base,
      body: {
        source_type: "call_notes",
        field_id: "note",
        field_type: "text",
        value_text: "hi",
        metadata: { blob: "字".repeat(20_000) },
      },
    });

    expect(response.status).toBe(422);
    expect(createFeedbackRecord).not.toHaveBeenCalled();
  });

  test("rejects oversized metadata locally instead of letting the Hub reject the request", async () => {
    const response = await createV3FeedbackRecord({
      ...base,
      body: {
        source_type: "call_notes",
        field_id: "note",
        field_type: "text",
        value_text: "hi",
        metadata: { blob: "x".repeat(40_000) },
      },
    });

    expect(response.status).toBe(422);
    expect(createFeedbackRecord).not.toHaveBeenCalled();
  });

  test("does not relay upstream detail on a Hub 5xx", async () => {
    vi.mocked(createFeedbackRecord).mockResolvedValue({
      data: null,
      error: {
        status: 500,
        message: "boom",
        detail: "boom",
        problemDetail: "panic: runtime error at 10.0.0.1",
      },
    });

    const response = await createV3FeedbackRecord({
      ...base,
      body: { source_type: "call_notes", field_id: "note", field_type: "text", value_text: "hi" },
    });
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(JSON.stringify(body)).not.toContain("panic");
  });
});

describe("deleteV3FeedbackRecord", () => {
  // A session principal, not `base`'s null: these operations now require an identifiable caller, and
  // a null principal is refused upstream in production anyway.
  const deleteBase = { ...base, authentication: sessionAuth, feedbackRecordId: record.id };

  beforeEach(() => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({ data: record, error: null });
    vi.mocked(deleteFeedbackRecord).mockResolvedValue({ data: { deleted: true }, error: null });
  });

  test("requires assignment read access before the organization mutation gate", async () => {
    await deleteV3FeedbackRecord(deleteBase);

    expect(requireV3WorkspaceAccess).toHaveBeenCalledWith(
      sessionAuth,
      workspaceId,
      "read",
      requestId,
      instance
    );
  });

  test("returns 204 and deletes the record when it belongs to the workspace", async () => {
    const response = await deleteV3FeedbackRecord(deleteBase);

    expect(response.status).toBe(204);
    expect(deleteFeedbackRecord).toHaveBeenCalledWith(record.id);
  });

  // The whole point of the ownership guard: the Hub's delete derives the tenant from the record, so a
  // foreign id must be refused *before* the delete call — not merely reported as failed afterwards.
  test("refuses a cross-tenant record with 403 and never calls the Hub delete", async () => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: { ...record, tenant_id: otherDirectoryId },
      error: null,
    });

    const response = await deleteV3FeedbackRecord(deleteBase);

    expect(response.status).toBe(403);
    expect(deleteFeedbackRecord).not.toHaveBeenCalled();
  });

  test("refuses an unknown record with the same 403 body as a cross-tenant one", async () => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: { ...record, tenant_id: otherDirectoryId },
      error: null,
    });
    const crossTenant = await deleteV3FeedbackRecord(deleteBase).then((r) => r.json());

    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: null,
      error: { status: 404, message: "not found", detail: "not found" },
    });
    const notFoundResponse = await deleteV3FeedbackRecord(deleteBase);

    expect(notFoundResponse.status).toBe(403);
    expect(await notFoundResponse.json()).toEqual(crossTenant);
    expect(deleteFeedbackRecord).not.toHaveBeenCalled();
  });

  // The record is gone afterwards, so the audit entry is the only remaining trace of what was deleted.
  test("stamps the audit log with the target and the pre-delete record", async () => {
    const auditLog = { status: "failure" } as unknown as TV3AuditLog;

    await deleteV3FeedbackRecord({ ...deleteBase, auditLog });

    expect(auditLog.organizationId).toBe("org_1");
    expect(auditLog.targetId).toBe(record.id);
    expect(auditLog.oldObject).toEqual(expect.objectContaining({ id: record.id, value_text: "Love it" }));
    // Even in the audit log the outward name is used, so an exported log matches the API vocabulary.
    expect(auditLog.oldObject).not.toHaveProperty("tenant_id");
  });

  // Deleted concurrently between our ownership check and the delete call: the caller's intended end state
  // holds, and a 502 here would read as an outage and invite a retry loop against a record already gone.
  test("treats a concurrent delete (Hub 404) as success rather than a 502", async () => {
    vi.mocked(deleteFeedbackRecord).mockResolvedValue({
      data: null,
      error: { status: 404, message: "not found", detail: "not found" },
    });

    const response = await deleteV3FeedbackRecord(deleteBase);

    expect(response.status).toBe(204);
  });

  test("maps an in-progress tenant purge to a retryable 409", async () => {
    vi.mocked(deleteFeedbackRecord).mockResolvedValue({
      data: null,
      error: {
        status: 409,
        message: "409 Conflict",
        detail: "409 Conflict",
        problemDetail: "tenant data deletion in progress",
      },
    });

    const response = await deleteV3FeedbackRecord(deleteBase);

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toContain("tenant data deletion in progress");
  });
});

describe("searchV3FeedbackRecords", () => {
  const searchBase = { ...base, query: "checkout is confusing" };
  const match = {
    feedback_record_id: record.id,
    score: 0.82,
    field_label: "What can we improve?",
    value_text: "I couldn't figure out how to pay",
  };

  beforeEach(() => {
    vi.mocked(semanticSearchFeedbackRecords).mockResolvedValue({
      data: { data: [match], limit: 10, next_cursor: undefined },
      error: null,
    });
  });

  test("injects the resolved tenant and applies our defaults", async () => {
    const response = await searchV3FeedbackRecords(searchBase);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(semanticSearchFeedbackRecords).toHaveBeenCalledWith({
      tenant_id: directoryId,
      query: "checkout is confusing",
      limit: 10,
      min_score: 0.5,
    });
    expect(body.data).toEqual([match]);
    expect(body.meta).toEqual({
      limit: 10,
      nextCursor: null,
      minScore: 0.5,
      datasetId: directoryId,
      datasetName: "Support",
    });
  });

  // The Hub uses `tenant_id` verbatim in the vector query (no trimming of its own), so an untrimmed value
  // would match nothing and look like "no results" rather than a failure.
  test("trims the tenant before sending it to the Hub", async () => {
    vi.mocked(getFeedbackDirectoriesByWorkspaceId).mockResolvedValue([
      { id: ` ${directoryId} `, name: "Support" },
    ]);

    await searchV3FeedbackRecords({ ...searchBase, datasetId: ` ${directoryId} ` });

    expect(vi.mocked(semanticSearchFeedbackRecords).mock.calls[0][0].tenant_id).toBe(directoryId);
  });

  test("passes an explicit limit, cursor and minScore through", async () => {
    await searchV3FeedbackRecords({ ...searchBase, limit: 25, cursor: "abc", minScore: 0.9 });

    expect(semanticSearchFeedbackRecords).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 25, cursor: "abc", min_score: 0.9 })
    );
  });

  // The Hub silently coerces out-of-range limit/min_score to its own defaults, so a caller would get
  // results that quietly don't match what it asked for. Rejected locally instead.
  test.each([
    ["limit", { limit: 999 }],
    ["limit", { limit: 0 }],
    ["minScore", { minScore: 1.1 }],
    ["minScore", { minScore: -1 }],
    ["query", { query: "" }],
  ])("rejects an out-of-range %s locally without calling the Hub", async (_field, override) => {
    const response = await searchV3FeedbackRecords({ ...searchBase, ...override });

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params.length).toBeGreaterThan(0);
    expect(semanticSearchFeedbackRecords).not.toHaveBeenCalled();
  });

  // Embeddings are optional in the Hub, so most self-hosted installs land here. A bare "unavailable"
  // leaves the caller with nothing to act on.
  test("turns the Hub's 503 into an actionable configuration message", async () => {
    vi.mocked(semanticSearchFeedbackRecords).mockResolvedValue({
      data: null,
      error: { status: 503, message: "unavailable", detail: "unavailable" },
    });

    const response = await searchV3FeedbackRecords(searchBase);
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body.detail).toContain("EMBEDDING_PROVIDER");
    expect(body.detail).toContain("EMBEDDING_MODEL");
  });

  test("reports an empty result against the named dataset rather than an error", async () => {
    vi.mocked(semanticSearchFeedbackRecords).mockResolvedValue({
      data: { data: [], limit: 10, next_cursor: undefined },
      error: null,
    });

    const body = await (await searchV3FeedbackRecords(searchBase)).json();

    expect(body.data).toEqual([]);
    expect(body.meta.datasetId).toBe(directoryId);
    expect(body.meta.minScore).toBe(0.5);
  });
});
