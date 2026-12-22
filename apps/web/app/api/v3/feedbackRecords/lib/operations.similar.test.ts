import { base, directoryId, otherDirectoryId, record } from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  countFeedbackRecords,
  findSimilarFeedbackRecords,
  listFeedbackRecords,
  retrieveFeedbackRecord,
} from "@/modules/hub/service";
import { countV3FeedbackRecords, findSimilarV3FeedbackRecords, listV3FeedbackRecords } from "./operations";

describe("findSimilarV3FeedbackRecords", () => {
  const similarBase = { ...base, feedbackRecordId: record.id };
  const neighbour = {
    feedback_record_id: "019fa338-f494-7384-b34e-01739783d999",
    score: 0.77,
    field_label: "What can we improve?",
    value_text: "payment step was unclear",
  };

  beforeEach(() => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({ data: record, error: null });
    vi.mocked(findSimilarFeedbackRecords).mockResolvedValue({
      data: { data: [neighbour], limit: 10, next_cursor: undefined },
      error: null,
    });
  });

  test("returns the neighbours of an owned record", async () => {
    const response = await findSimilarV3FeedbackRecords(similarBase);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(findSimilarFeedbackRecords).toHaveBeenCalledWith(record.id, { limit: 10, min_score: 0.5 });
    expect(body.data).toEqual([neighbour]);
    expect(body.meta.datasetId).toBe(directoryId);
  });

  // Without the ownership guard this endpoint reads another tenant's records: the Hub scopes the
  // neighbour search to whatever tenant the anchor belongs to, with no authorization of its own.
  test("refuses a cross-tenant anchor with 403 and returns no neighbours", async () => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: { ...record, tenant_id: otherDirectoryId },
      error: null,
    });

    const response = await findSimilarV3FeedbackRecords(similarBase);
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(findSimilarFeedbackRecords).not.toHaveBeenCalled();
    expect(JSON.stringify(body)).not.toContain(neighbour.feedback_record_id);
  });

  test("refuses an unknown anchor with the same 403 body as a cross-tenant one", async () => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: { ...record, tenant_id: otherDirectoryId },
      error: null,
    });
    const crossTenant = await findSimilarV3FeedbackRecords(similarBase).then((r) => r.json());

    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: null,
      error: { status: 404, message: "not found", detail: "not found" },
    });
    const notFound = await findSimilarV3FeedbackRecords(similarBase);

    expect(notFound.status).toBe(403);
    expect(await notFound.json()).toEqual(crossTenant);
  });

  // Once ownership is proven the Hub's 404 can only mean "no embedding for this record" — reporting it as
  // the generic 403 would be actively misleading, since the caller does own the record.
  test("reports a post-ownership 404 as a retryable embedding-pending conflict, not a 403", async () => {
    vi.mocked(findSimilarFeedbackRecords).mockResolvedValue({
      data: null,
      error: { status: 404, message: "not found", detail: "embedding not found" },
    });

    const response = await findSimilarV3FeedbackRecords(similarBase);
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.detail).toContain("no embedding");
    expect(body.detail).toContain("background");
    // An update can *clear* a record's text, which removes its embedding for good — so the message must
    // not tell the caller to keep retrying something that will never succeed.
    expect(body.detail).toContain("retrying will not help");
  });

  test("turns the Hub's 503 into an actionable configuration message", async () => {
    vi.mocked(findSimilarFeedbackRecords).mockResolvedValue({
      data: null,
      error: { status: 503, message: "unavailable", detail: "unavailable" },
    });

    const response = await findSimilarV3FeedbackRecords(similarBase);

    expect(response.status).toBe(503);
    expect((await response.json()).detail).toContain("EMBEDDING_PROVIDER");
  });

  test("rejects an out-of-range minScore locally, before retrieving the record", async () => {
    const response = await findSimilarV3FeedbackRecords({ ...similarBase, minScore: 1.1 });

    expect(response.status).toBe(422);
    expect(retrieveFeedbackRecord).not.toHaveBeenCalled();
    expect(findSimilarFeedbackRecords).not.toHaveBeenCalled();
  });
});

describe("countV3FeedbackRecords", () => {
  beforeEach(() => {
    vi.mocked(countFeedbackRecords).mockResolvedValue({ data: { count: 42 }, error: null });
  });

  test("returns the count and names the dataset it came from, under both key pairs", async () => {
    const response = await countV3FeedbackRecords(base);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: {
        count: 42,
        datasetId: directoryId,
        datasetName: "Support",
        dataset_id: directoryId,
        dataset_name: "Support",
      },
    });
    expect(countFeedbackRecords).toHaveBeenCalledWith({ tenant_id: directoryId });
  });

  // A count answers "how many" without any record content crossing the boundary — that is the whole point
  // of having it rather than making the caller page through records.
  test("returns no record content at all", async () => {
    const body = JSON.stringify(await (await countV3FeedbackRecords(base)).json());

    expect(body).not.toContain("value_text");
    expect(body).not.toContain("Love it");
  });

  test("passes every filter through under the Hub's parameter names", async () => {
    await countV3FeedbackRecords({
      ...base,
      source_type: "survey",
      source_id: "svy_1",
      field_type: "text",
      field_id: "q1",
      field_group_id: "grp_1",
      submission_id: "sub-1",
      user_id: "user-1",
      value_id: "opt_1",
      since: "2026-01-01T00:00:00Z",
      until: "2026-12-31T00:00:00Z",
    });

    // Every identity filter goes out as a one-element OR list; the two range bounds stay scalar.
    expect(countFeedbackRecords).toHaveBeenCalledWith({
      tenant_id: directoryId,
      source_type: ["survey"],
      source_id: ["svy_1"],
      field_type: ["text"],
      field_id: ["q1"],
      field_group_id: ["grp_1"],
      submission_id: ["sub-1"],
      user_id: ["user-1"],
      value_id: ["opt_1"],
      since: "2026-01-01T00:00:00Z",
      until: "2026-12-31T00:00:00Z",
    });
  });

  test("cannot be pointed at another workspace's dataset", async () => {
    const response = await countV3FeedbackRecords({ ...base, datasetId: otherDirectoryId });

    expect(response.status).toBe(403);
    expect(countFeedbackRecords).not.toHaveBeenCalled();
  });

  test("maps a Hub failure through the shared error mapping", async () => {
    vi.mocked(countFeedbackRecords).mockResolvedValue({
      data: null,
      error: { status: 500, message: "boom", detail: "boom", problemDetail: "panic at 10.0.0.1" },
    });

    const response = await countV3FeedbackRecords(base);

    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).not.toContain("10.0.0.1");
  });
});

describe("list/count validate their own input", () => {
  // These operations are the transport-independent face of this surface, so they can't assume an MCP
  // schema screened the input first — and the Hub silently coerces an out-of-range limit to its default.
  test.each([
    ["limit", { limit: 5000 }],
    ["limit", { limit: 0 }],
    ["source_type", { source_type: "x".repeat(256) }],
  ])("listV3FeedbackRecords rejects an out-of-range %s without calling the Hub", async (_f, override) => {
    const response = await listV3FeedbackRecords({ ...base, ...override });

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params.length).toBeGreaterThan(0);
    expect(listFeedbackRecords).not.toHaveBeenCalled();
  });

  /**
   * A filter this surface does not have used to be dropped silently, which on a filter fails in the wrong
   * direction: the query runs unfiltered and the caller is told it succeeded. `userId` is the realistic
   * mistake — the old spelling of `user_id` — and it must now be a 422 naming the offending key.
   */
  test.each([
    ["the old camelCase spelling", { userId: "user-1" }],
    ["an outright unknown key", { nonsense: "x" }],
  ])("listV3FeedbackRecords rejects %s instead of ignoring it", async (_f, override) => {
    const response = await listV3FeedbackRecords({ ...base, ...(override as object) });

    expect(response.status).toBe(422);
    expect(listFeedbackRecords).not.toHaveBeenCalled();
  });

  test("countV3FeedbackRecords rejects an out-of-range filter without calling the Hub", async () => {
    const response = await countV3FeedbackRecords({ ...base, user_id: "u".repeat(256) });

    expect(response.status).toBe(422);
    expect(countFeedbackRecords).not.toHaveBeenCalled();
  });
});

describe("listV3FeedbackRecords error relaying", () => {
  /**
   * Listing does not touch the vector index, so a Hub 503 here is an outage or some *other* unconfigured
   * subsystem. It used to answer with the embeddings message for every operation, which sent an operator
   * after a setting that has nothing to do with listing records.
   */
  test("does not blame embeddings for a 503 on a path that needs none", async () => {
    vi.mocked(listFeedbackRecords).mockResolvedValue({
      data: null,
      error: { status: 503, message: "unavailable", detail: "unavailable" },
    });

    const response = await listV3FeedbackRecords({ ...base });
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body.detail).not.toMatch(/embedding/i);
    expect(body.detail).toContain("not configured");
  });
});

describe("listV3FeedbackRecords filters", () => {
  // The Hub's count endpoint takes the same parameters as list, and both go through one mapper — so this
  // pins that list really does send the full filter set, not a subset of it.
  test("sends every filter to the Hub alongside pagination", async () => {
    vi.mocked(listFeedbackRecords).mockResolvedValue({
      data: { data: [], limit: 10, next_cursor: undefined },
      error: null,
    });

    await listV3FeedbackRecords({
      ...base,
      limit: 10,
      cursor: "abc",
      source_type: "survey",
      source_id: "svy_1",
      field_type: "text",
      field_id: "q1",
      field_group_id: "grp_1",
      submission_id: "sub-1",
      user_id: "user-1",
      value_id: "opt_1",
      since: "2026-01-01T00:00:00Z",
      until: "2026-12-31T00:00:00Z",
    });

    // Same one-element OR lists as the count path; pagination and the range bounds stay scalar.
    expect(listFeedbackRecords).toHaveBeenCalledWith({
      tenant_id: directoryId,
      limit: 10,
      cursor: "abc",
      source_type: ["survey"],
      source_id: ["svy_1"],
      field_type: ["text"],
      field_id: ["q1"],
      field_group_id: ["grp_1"],
      submission_id: ["sub-1"],
      user_id: ["user-1"],
      value_id: ["opt_1"],
      since: "2026-01-01T00:00:00Z",
      until: "2026-12-31T00:00:00Z",
    });
  });
});

describe("feedback-record filters accept multiple values", () => {
  beforeEach(() => {
    vi.mocked(listFeedbackRecords).mockResolvedValue({
      data: { data: [], limit: 50, next_cursor: undefined },
      error: null,
    });
    vi.mocked(countFeedbackRecords).mockResolvedValue({ data: { count: 0 }, error: null });
  });

  test("passes a list of values straight through as the Hub's OR list", async () => {
    await listV3FeedbackRecords({
      ...base,
      source_type: ["survey", "review"],
      field_type: ["text", "rating"],
    });

    expect(listFeedbackRecords).toHaveBeenCalledWith(
      expect.objectContaining({
        source_type: ["survey", "review"],
        field_type: ["text", "rating"],
      })
    );
  });

  test("accepts a scalar and a list in the same call", async () => {
    await listV3FeedbackRecords({ ...base, source_type: "survey", user_id: ["u1", "u2"] });

    expect(listFeedbackRecords).toHaveBeenCalledWith(
      expect.objectContaining({ source_type: ["survey"], user_id: ["u1", "u2"] })
    );
  });

  test("counts the same multi-value filter set as list", async () => {
    // One mapper serves both, so a count always describes the set the equivalent list would return.
    await countV3FeedbackRecords({ ...base, source_type: ["survey", "review"] });

    expect(countFeedbackRecords).toHaveBeenCalledWith(
      expect.objectContaining({ source_type: ["survey", "review"] })
    );
  });

  test("rejects more values than the Hub accepts, naming the filter", async () => {
    const response = await listV3FeedbackRecords({
      ...base,
      user_id: Array.from({ length: 101 }, (_, i) => `u${i}`),
    });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.invalid_params[0].name).toBe("user_id");
    expect(listFeedbackRecords).not.toHaveBeenCalled();
  });

  test("rejects an enum filter repeated past its label count", async () => {
    // field_type caps at its own cardinality rather than at 100: more entries can only be duplicates.
    const response = await listV3FeedbackRecords({
      ...base,
      field_type: Array.from({ length: 10 }, () => "text"),
    });

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params[0].name).toBe("field_type");
  });

  test("names the accepted values when a filter value is not one of them", async () => {
    // A wrong value matches neither union branch, and zod's own `invalid_union` message is "Invalid
    // input" — useless to an agent, and a regression on the single-value schema this replaced.
    // Cast because the params type now rejects this at compile time; the point is the runtime guard, which
    // is what an MCP client (whose input is untyped JSON) actually hits.
    const response = await listV3FeedbackRecords({
      ...base,
      field_type: "not-a-type" as never,
    });

    expect(response.status).toBe(422);
    const [issue] = (await response.json()).invalid_params;
    expect(issue.name).toBe("field_type");
    expect(issue.reason).toContain("categorical");
  });

  test("rejects an empty list rather than running unfiltered", async () => {
    // The dangerous direction: an empty OR list would drop the filter and widen the result set while the
    // caller is told the request succeeded.
    const response = await listV3FeedbackRecords({ ...base, source_type: [] });

    expect(response.status).toBe(422);
    expect(listFeedbackRecords).not.toHaveBeenCalled();
  });
});
