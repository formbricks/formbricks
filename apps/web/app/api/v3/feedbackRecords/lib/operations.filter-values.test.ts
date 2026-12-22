import { base, directoryId, instance, requestId, workspaceId } from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { countFeedbackRecords, createFeedbackRecordsBatch, listFeedbackRecords } from "@/modules/hub/service";
import type { FeedbackRecordData } from "@/modules/hub/types";
import { countV3FeedbackRecords, createV3FeedbackRecords, listV3FeedbackRecords } from "./operations";

describe("feedback-record filters with meaningful falsy values", () => {
  beforeEach(() => {
    vi.mocked(listFeedbackRecords).mockResolvedValue({
      data: { data: [], limit: 50, next_cursor: undefined },
      error: null,
    });
    vi.mocked(countFeedbackRecords).mockResolvedValue({ data: { count: 0 }, error: null });
  });

  /**
   * The mapper guards every filter on `!== undefined`. With a truthiness guard each of these is dropped
   * and the Hub answers a wider question than the caller asked — `has_sentiment: false` in particular
   * silently turns "records enrichment has not labelled yet" into "all records".
   */
  test.each([
    ["has_sentiment", { has_sentiment: false }],
    ["has_emotions", { has_emotions: false }],
    ["has_translation", { has_translation: false }],
    ["value_number_min", { value_number_min: 0 }],
    ["value_number_max", { value_number_max: 0 }],
    ["sentiment_score_min", { sentiment_score_min: 0 }],
    ["sentiment_score_max", { sentiment_score_max: 0 }],
  ])("keeps %s when its value is falsy", async (name, override) => {
    await listV3FeedbackRecords({ ...base, ...override });

    expect(listFeedbackRecords).toHaveBeenCalledWith(expect.objectContaining(override));
    // objectContaining would also pass if the key were absent-but-undefined, so assert presence directly.
    expect(vi.mocked(listFeedbackRecords).mock.calls[0][0]).toHaveProperty(name);
  });

  test("keeps a falsy presence filter on the count path too", async () => {
    await countV3FeedbackRecords({ ...base, has_sentiment: false });

    expect(countFeedbackRecords).toHaveBeenCalledWith(expect.objectContaining({ has_sentiment: false }));
  });

  test("sends the enrichment and range filters the Hub gained in 0.8.4", async () => {
    await countV3FeedbackRecords({
      ...base,
      source_name: "Q1 NPS",
      language: ["en", "pt-BR"],
      sentiment: ["negative", "very_negative"],
      emotions: ["anger"],
      created_since: "2026-01-01T00:00:00Z",
      created_until: "2026-03-31T00:00:00Z",
      value_date_min: "2026-02-01T00:00:00Z",
      value_date_max: "2026-02-28T00:00:00Z",
      value_number_min: 1,
      value_number_max: 5,
      sentiment_score_min: -1,
      sentiment_score_max: 1,
      has_translation: true,
    });

    expect(countFeedbackRecords).toHaveBeenCalledWith({
      tenant_id: directoryId,
      source_name: ["Q1 NPS"],
      language: ["en", "pt-BR"],
      sentiment: ["negative", "very_negative"],
      emotions: ["anger"],
      created_since: "2026-01-01T00:00:00Z",
      created_until: "2026-03-31T00:00:00Z",
      value_date_min: "2026-02-01T00:00:00Z",
      value_date_max: "2026-02-28T00:00:00Z",
      value_number_min: 1,
      value_number_max: 5,
      sentiment_score_min: -1,
      sentiment_score_max: 1,
      has_translation: true,
    });
  });

  test("sends the updated_at range on both list and count, for incremental extraction (ENG-3420)", async () => {
    const range = { updated_since: "2026-10-01T00:00:00Z", updated_until: "2026-10-05T00:00:00Z" };

    await listV3FeedbackRecords({ ...base, ...range, sort: "created_at", order: "asc" });
    await countV3FeedbackRecords({ ...base, ...range });

    expect(listFeedbackRecords).toHaveBeenCalledWith(
      expect.objectContaining({ tenant_id: directoryId, ...range })
    );
    expect(countFeedbackRecords).toHaveBeenCalledWith({ tenant_id: directoryId, ...range });
  });

  test("forwards sort=updated_at with order=asc, the sync ordering (ENG-3420)", async () => {
    await listV3FeedbackRecords({
      ...base,
      updated_since: "2026-10-01T00:00:00Z",
      sort: "updated_at",
      order: "asc",
    });

    expect(listFeedbackRecords).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant_id: directoryId,
        updated_since: "2026-10-01T00:00:00Z",
        sort: "updated_at",
        order: "asc",
      })
    );
  });

  test("rejects a sentiment score outside the Hub's -1..1 range", async () => {
    const response = await listV3FeedbackRecords({ ...base, sentiment_score_min: -2 });

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params[0].name).toBe("sentiment_score_min");
    expect(listFeedbackRecords).not.toHaveBeenCalled();
  });

  test("rejects a language tag longer than the Hub's column", async () => {
    const response = await listV3FeedbackRecords({ ...base, language: "much-too-long-tag" });

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params[0].name).toBe("language");
  });

  test("orders the list by the requested column and direction", async () => {
    await listV3FeedbackRecords({ ...base, sort: "created_at", order: "asc" });

    expect(listFeedbackRecords).toHaveBeenCalledWith(
      expect.objectContaining({ sort: "created_at", order: "asc" })
    );
  });

  test("sends no ordering at all when none was asked for", async () => {
    // The Hub defaults to collected_at/desc, and a cursor issued before sort control existed records no
    // ordering — so an explicit default is an assumption this layer does not need to make.
    await listV3FeedbackRecords({ ...base });

    const sent = vi.mocked(listFeedbackRecords).mock.calls[0][0];
    expect(sent).not.toHaveProperty("sort");
    expect(sent).not.toHaveProperty("order");
  });

  test("never sends ordering to the count endpoint, which does not accept it", async () => {
    // The Hub's /count takes the filters but not sort/order/limit/cursor. Mapping them in the shared
    // filter builder would 400 every count call.
    await countV3FeedbackRecords({ ...base, source_type: "survey" });

    const sent = vi.mocked(countFeedbackRecords).mock.calls[0][0];
    expect(sent).not.toHaveProperty("sort");
    expect(sent).not.toHaveProperty("order");
  });

  test("rejects ordering on the count tool rather than silently dropping it", async () => {
    const response = await countV3FeedbackRecords({
      ...base,
      ...({ sort: "created_at" } as object),
    });

    expect(response.status).toBe(422);
    expect(countFeedbackRecords).not.toHaveBeenCalled();
  });

  test("rejects an unknown sort column", async () => {
    const response = await listV3FeedbackRecords({ ...base, sort: "value_number" as never });

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params[0].name).toBe("sort");
  });

  test("leaves an inverted timestamp range to the Hub", async () => {
    // Deliberate asymmetry: two ISO strings with different offsets do not compare lexicographically, so a
    // local check would reject valid requests. The Hub compares real instants and returns a precise 400,
    // which relays through. Do not "fix" this by adding a local superRefine.
    await listV3FeedbackRecords({
      ...base,
      since: "2026-12-01T00:00:00Z",
      until: "2026-01-01T00:00:00Z",
    });

    expect(listFeedbackRecords).toHaveBeenCalledWith(
      expect.objectContaining({ since: "2026-12-01T00:00:00Z", until: "2026-01-01T00:00:00Z" })
    );
  });
});

describe("createV3FeedbackRecords", () => {
  const record = (i: number) => ({
    source_type: "call_notes",
    field_id: "note",
    field_type: "text",
    value_text: `note ${i}`,
  });
  const hubRecord = (i: number) =>
    ({
      id: `019fa338-f494-7384-b34e-0173978300${i}0`,
      tenant_id: directoryId,
      value_text: `note ${i}`,
    }) as FeedbackRecordData;

  test("requires readWrite access", async () => {
    vi.mocked(createFeedbackRecordsBatch).mockResolvedValue({
      results: [{ data: hubRecord(1), error: null }],
    });

    await createV3FeedbackRecords({ ...base, body: { records: [record(1)] } });

    expect(requireV3WorkspaceAccess).toHaveBeenCalledWith(
      null,
      workspaceId,
      "readWrite",
      requestId,
      instance
    );
  });

  test("creates every record with the resolved tenant injected", async () => {
    vi.mocked(createFeedbackRecordsBatch).mockResolvedValue({
      results: [
        { data: hubRecord(1), error: null },
        { data: hubRecord(2), error: null },
      ],
    });

    const response = await createV3FeedbackRecords({
      ...base,
      body: { records: [record(1), record(2)] },
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toHaveLength(2);
    expect(body.meta).toMatchObject({ requested: 2, created: 2, failed: 0, failures: [] });
    for (const params of vi.mocked(createFeedbackRecordsBatch).mock.calls[0][0]) {
      expect(params.tenant_id).toBe(directoryId);
    }
  });

  // Validation is all-or-nothing on purpose: a half-written batch is far worse to recover from than a
  // rejected one, and the caller can fix and resend.
  test("rejects the whole batch when one record is invalid, before writing anything", async () => {
    const response = await createV3FeedbackRecords({
      ...base,
      body: { records: [record(1), { ...record(2), value_text: undefined }] },
    });
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.invalid_params[0].name).toBe("records.1.value_text");
    expect(createFeedbackRecordsBatch).not.toHaveBeenCalled();
  });

  test("rejects a batch over the cap and an empty batch", async () => {
    const tooMany = await createV3FeedbackRecords({
      ...base,
      body: { records: Array.from({ length: 51 }, (_, i) => record(i)) },
    });
    const empty = await createV3FeedbackRecords({ ...base, body: { records: [] } });

    expect(tooMany.status).toBe(422);
    expect(empty.status).toBe(422);
    expect(createFeedbackRecordsBatch).not.toHaveBeenCalled();
  });

  // A batch is not a submission. Grouping is the caller's job, and getting it wrong stores data nothing
  // downstream can distinguish from the intended shape — so both halves are pinned.
  test("gives each record its own submission_id when omitted, and preserves a shared one", async () => {
    vi.mocked(createFeedbackRecordsBatch).mockResolvedValue({
      results: [
        { data: hubRecord(1), error: null },
        { data: hubRecord(2), error: null },
      ],
    });

    await createV3FeedbackRecords({ ...base, body: { records: [record(1), record(2)] } });
    const generated = vi.mocked(createFeedbackRecordsBatch).mock.calls[0][0];
    expect(generated[0].submission_id).not.toBe(generated[1].submission_id);

    vi.mocked(createFeedbackRecordsBatch).mockClear();
    await createV3FeedbackRecords({
      ...base,
      body: {
        records: [
          { ...record(1), submission_id: "sub-shared" },
          { ...record(2), submission_id: "sub-shared" },
        ],
      },
    });
    const shared = vi.mocked(createFeedbackRecordsBatch).mock.calls[0][0];
    expect(shared.map((p) => p.submission_id)).toEqual(["sub-shared", "sub-shared"]);
  });

  test("ignores a tenant_id smuggled into a record", async () => {
    vi.mocked(createFeedbackRecordsBatch).mockResolvedValue({
      results: [{ data: hubRecord(1), error: null }],
    });

    await createV3FeedbackRecords({
      ...base,
      body: { records: [{ ...record(1), tenant_id: "attacker-tenant" }] },
    });

    expect(vi.mocked(createFeedbackRecordsBatch).mock.calls[0][0][0].tenant_id).toBe(directoryId);
  });

  // Partial success has to be visible: the caller needs to know which records to retry, by index.
  test("reports partial failure per index while returning what was created", async () => {
    vi.mocked(createFeedbackRecordsBatch).mockResolvedValue({
      results: [
        { data: hubRecord(1), error: null },
        {
          data: null,
          error: {
            status: 409,
            message: "409",
            detail: "409",
            problemDetail: "duplicate record for (tenant_id, submission_id, field_id)",
          },
        },
      ],
    });

    const body = await (
      await createV3FeedbackRecords({ ...base, body: { records: [record(1), record(2)] } })
    ).json();

    expect(body.data).toHaveLength(1);
    expect(body.meta).toMatchObject({ requested: 2, created: 1, failed: 1 });
    expect(body.meta.failures).toEqual([{ index: 1, detail: expect.stringContaining("duplicate record") }]);
  });

  // A 5xx can carry upstream internals, so a per-record failure must be as tight-lipped as a whole-request
  // one — the batch path must not become the leak the single path isn't.
  test("does not relay upstream internals in a per-record failure", async () => {
    vi.mocked(createFeedbackRecordsBatch).mockResolvedValue({
      results: [
        { data: hubRecord(1), error: null },
        {
          data: null,
          error: { status: 500, message: "boom", detail: "boom", problemDetail: "panic at 10.0.0.1" },
        },
      ],
    });

    const body = await (
      await createV3FeedbackRecords({ ...base, body: { records: [record(1), record(2)] } })
    ).json();

    expect(JSON.stringify(body)).not.toContain("10.0.0.1");
    expect(body.meta.failures[0].detail).toBe("The feedback service rejected this record.");
  });

  // Per-record relay follows the same status allowlist as a whole request: a Hub 401 is about *our*
  // credentials, so its detail must not reach the caller even though 401 is a 4xx.
  test("does not relay a Hub auth failure detail in a per-record failure", async () => {
    vi.mocked(createFeedbackRecordsBatch).mockResolvedValue({
      results: [
        { data: hubRecord(1), error: null },
        {
          data: null,
          error: {
            status: 401,
            message: "401",
            detail: "401",
            problemDetail: "invalid api key for tenant-service",
          },
        },
      ],
    });

    const body = await (
      await createV3FeedbackRecords({ ...base, body: { records: [record(1), record(2)] } })
    ).json();

    expect(JSON.stringify(body)).not.toContain("invalid api key");
    expect(body.meta.failures[0].detail).toBe("The feedback service rejected this record.");
  });

  // An empty 200 would read as "there was nothing to do" rather than "the service refused everything".
  test("returns the upstream failure when nothing could be created", async () => {
    vi.mocked(createFeedbackRecordsBatch).mockResolvedValue({
      results: [
        { data: null, error: { status: 503, message: "unavailable", detail: "unavailable" } },
        { data: null, error: { status: 503, message: "unavailable", detail: "unavailable" } },
      ],
    });

    const response = await createV3FeedbackRecords({ ...base, body: { records: [record(1), record(2)] } });
    const body = await response.json();

    expect(response.status).toBe(503);
    // A batch create needs no embeddings, so the 503 must not tell an operator to go configure them.
    expect(body.detail).not.toMatch(/embedding/i);
  });

  test("stamps one audit log per created record and leaves failed ones unstamped", async () => {
    vi.mocked(createFeedbackRecordsBatch).mockResolvedValue({
      results: [
        { data: hubRecord(1), error: null },
        { data: null, error: { status: 409, message: "dupe", detail: "dupe" } },
      ],
    });
    const auditLogs = [{ status: "failure" }, { status: "failure" }] as unknown as TV3AuditLog[];

    await createV3FeedbackRecords({ ...base, body: { records: [record(1), record(2)] }, auditLogs });

    expect(auditLogs[0].targetId).toBe(hubRecord(1).id);
    expect(auditLogs[0].organizationId).toBe("org_1");
    expect(auditLogs[0].newObject).toBeDefined();
    expect(auditLogs[1].targetId).toBeUndefined();
  });
});
