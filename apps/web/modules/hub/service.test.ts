import {
  NO_CONFIG_MESSAGE,
  apiError,
  client,
  getHubClient,
  mockFailFastFetch,
  resolved,
  sampleInput,
  useClient,
} from "./__mocks__/service-setup";
import { describe, expect, test, vi } from "vitest";
import * as hub from "@formbricks/hub";
import { logger } from "@formbricks/logger";
import {
  batchDeleteFeedbackRecords,
  countFeedbackRecords,
  createFeedbackRecord,
  deleteFeedbackRecord,
  findSimilarFeedbackRecords,
  listFeedbackRecords,
  retrieveFeedbackRecord,
  semanticSearchFeedbackRecords,
  updateFeedbackRecord,
} from "./service";

// Recorded at import, before the first beforeEach clears the mocks.
const failFastFetchOptions = vi.mocked(hub.createHubFetch).mock.calls.map(([options]) => options);

describe("hub service", () => {
  describe("createFeedbackRecord", () => {
    test("returns error result when getHubClient returns null", async () => {
      vi.mocked(getHubClient).mockReturnValue(null);

      const result = await createFeedbackRecord(sampleInput);

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 0, message: NO_CONFIG_MESSAGE });
      expect(hub.createFeedbackRecord).not.toHaveBeenCalled();
    });

    test("returns data when the create succeeds", async () => {
      useClient();
      const created = { id: "hub-1", ...sampleInput };
      vi.mocked(hub.createFeedbackRecord).mockResolvedValue(resolved(created));

      const result = await createFeedbackRecord(sampleInput);

      expect(result.error).toBeNull();
      expect(result.data).toEqual(created);
    });

    test("forwards value_id to the Hub (ENG-1673)", async () => {
      useClient();
      vi.mocked(hub.createFeedbackRecord).mockResolvedValue(resolved({ id: "hub-1" }));

      await createFeedbackRecord({ ...sampleInput, value_id: "c-male" });

      expect(hub.createFeedbackRecord).toHaveBeenCalledWith({
        client,
        body: { ...sampleInput, value_id: "c-male" },
        throwOnError: true,
      });
    });

    test("returns error result when the create throws", async () => {
      useClient();
      vi.mocked(hub.createFeedbackRecord).mockRejectedValue(new Error("Network error"));

      const result = await createFeedbackRecord(sampleInput);

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ message: "Network error" });
    });

    test("reads status from a foreign error class (simulates dual module scope)", async () => {
      // Simulates `utils.ts` being loaded into a second module scope under Next dev/Turbopack: the thrown
      // error is NOT instanceof the HubApiError this file imported.
      class ForeignConflictError extends Error {
        readonly status = 409;
      }
      useClient();
      vi.mocked(hub.createFeedbackRecord).mockRejectedValue(
        new ForeignConflictError("duplicate submission_id")
      );

      const result = await createFeedbackRecord(sampleInput);

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 409, message: "duplicate submission_id" });
    });
  });

  describe("listFeedbackRecords", () => {
    test("returns error result when getHubClient returns null", async () => {
      vi.mocked(getHubClient).mockReturnValue(null);

      const result = await listFeedbackRecords({ tenant_id: "env-1" });

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 0, message: NO_CONFIG_MESSAGE });
    });

    test("passes the filters through as the query and returns the page", async () => {
      useClient();
      const listResponse = { data: [{ id: "rec-1", field_id: "el-1", field_type: "rating" }], limit: 50 };
      vi.mocked(hub.listFeedbackRecords).mockResolvedValue(resolved(listResponse));

      const result = await listFeedbackRecords({ tenant_id: "env-1", limit: 50, source_type: ["a", "b"] });

      expect(hub.listFeedbackRecords).toHaveBeenCalledWith({
        client,
        query: { tenant_id: "env-1", limit: 50, source_type: ["a", "b"] },
        throwOnError: true,
      });
      expect(result.error).toBeNull();
      expect(result.data).toEqual(listResponse);
    });

    // ENG-3794: a page that only asks "are there any records" must not wait out the client's default of
    // 2 retries of 60 s each behind a slow Hub.
    test("makes one short attempt with no retries when the caller asks to fail fast", async () => {
      useClient();
      vi.mocked(hub.listFeedbackRecords).mockResolvedValue(resolved({ data: [], limit: 1 }));

      await listFeedbackRecords({ tenant_id: "env-1", limit: 1 }, { failFast: true });

      expect(failFastFetchOptions).toEqual([{ maxRetries: 0, timeout: 3_000 }]);
      expect(hub.listFeedbackRecords).toHaveBeenCalledWith({
        client,
        query: { tenant_id: "env-1", limit: 1 },
        throwOnError: true,
        fetch: mockFailFastFetch,
      });
    });

    test("keeps the client's own retries and timeout by default", async () => {
      useClient();
      vi.mocked(hub.listFeedbackRecords).mockResolvedValue(resolved({ data: [], limit: 1 }));

      await listFeedbackRecords({ tenant_id: "env-1", limit: 1 });

      expect(vi.mocked(hub.listFeedbackRecords).mock.calls[0][0]).not.toHaveProperty("fetch");
    });

    // The SDK would omit an empty array and answer with the whole tenant; the guard refuses it first.
    test("refuses an empty array filter without calling the Hub", async () => {
      useClient();

      const result = await listFeedbackRecords({ tenant_id: "env-1", source_type: [] });

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 0, message: expect.stringContaining("source_type") });
      expect(hub.listFeedbackRecords).not.toHaveBeenCalled();
    });

    test("returns error result when the list throws", async () => {
      useClient();
      vi.mocked(hub.listFeedbackRecords).mockRejectedValue(new Error("Network error"));

      const result = await listFeedbackRecords({ tenant_id: "env-1" });

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 0, message: "Network error" });
    });
  });

  describe("retrieveFeedbackRecord", () => {
    test("returns error when client is null", async () => {
      vi.mocked(getHubClient).mockReturnValue(null);
      const result = await retrieveFeedbackRecord("rec-1");
      expect(result.data).toBeNull();
      expect(result.error?.message).toContain("HUB_API_KEY");
    });

    test("preserves taxonomy included on the Hub single-record response", async () => {
      useClient();
      const record = {
        id: "rec-1",
        field_id: "f1",
        taxonomy: { status: "unclassified", run_id: "run-1", path: [] },
      };
      vi.mocked(hub.getFeedbackRecord).mockResolvedValue(resolved(record));

      const result = await retrieveFeedbackRecord("rec-1");

      expect(hub.getFeedbackRecord).toHaveBeenCalledWith({
        client,
        path: { id: "rec-1" },
        throwOnError: true,
      });
      expect(result.data).toEqual(record);
      expect(result.error).toBeNull();
    });

    test("returns the Hub problem but keeps its detail out of the warning", async () => {
      useClient();
      vi.mocked(hub.getFeedbackRecord).mockRejectedValue(apiError(404, { detail: "not found" }));

      const result = await retrieveFeedbackRecord("rec-1");

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 404, problemDetail: "not found" });
      expect(logger.warn).toHaveBeenCalledWith(
        {
          err: { errName: "HubApiError", errStack: expect.any(String) },
          id: "rec-1",
          status: 404,
          hint: undefined,
        },
        "Hub: retrieveFeedbackRecord failed"
      );
      expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("not found");
    });
  });

  describe("countFeedbackRecords", () => {
    test("returns config error when getHubClient returns null", async () => {
      vi.mocked(getHubClient).mockReturnValue(null);

      const result = await countFeedbackRecords({ tenant_id: "env-1" });

      expect(result.data).toBeNull();
      expect(result.error?.message).toContain("HUB_API_KEY");
    });

    test("passes the filters through and returns the count", async () => {
      useClient();
      vi.mocked(hub.countFeedbackRecords).mockResolvedValue(resolved({ count: 42 }));

      const result = await countFeedbackRecords({ tenant_id: "env-1", user_id: ["user-1"] });

      expect(hub.countFeedbackRecords).toHaveBeenCalledWith({
        client,
        query: { tenant_id: "env-1", user_id: ["user-1"] },
        throwOnError: true,
      });
      expect(result.data).toEqual({ count: 42 });
      expect(result.error).toBeNull();
    });

    test("refuses an empty array filter without calling the Hub", async () => {
      useClient();

      const result = await countFeedbackRecords({ tenant_id: "env-1", user_id: [] });

      expect(result.error).toMatchObject({ status: 0, message: expect.stringContaining("user_id") });
      expect(hub.countFeedbackRecords).not.toHaveBeenCalled();
    });

    test("returns a relayable error when the Hub rejects the filters", async () => {
      useClient();
      vi.mocked(hub.countFeedbackRecords).mockRejectedValue(
        apiError(400, { code: "validation", detail: "since must be a valid timestamp" })
      );

      const result = await countFeedbackRecords({ tenant_id: "env-1", since: "not-a-date" });

      expect(result.error).toMatchObject({
        status: 400,
        problemDetail: "since must be a valid timestamp",
      });
    });
  });

  describe("semanticSearchFeedbackRecords", () => {
    test("returns error result when getHubClient returns null", async () => {
      vi.mocked(getHubClient).mockReturnValue(null);

      const result = await semanticSearchFeedbackRecords({ tenant_id: "env-1", query: "slow checkout" });

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 0, message: NO_CONFIG_MESSAGE });
    });

    // The Hub takes the text in the body and the paging controls in the query string; sending them all in
    // the body would search with the Hub's defaults and silently ignore the caller's limit and threshold.
    test("sends the search text in the body and the paging controls in the query", async () => {
      useClient();
      const searchResponse = {
        data: [
          {
            feedback_record_id: "018e1234-5678-9abc-def0-123456789abc",
            score: 0.91,
            field_label: "What can we improve?",
            value_text: "Checkout feels slow.",
          },
        ],
        limit: 10,
      };
      vi.mocked(hub.semanticSearchFeedbackRecords).mockResolvedValue(resolved(searchResponse));

      const result = await semanticSearchFeedbackRecords({
        tenant_id: "env-1",
        query: "slow checkout",
        limit: 10,
        min_score: 0.7,
        cursor: "c1",
      });

      expect(hub.semanticSearchFeedbackRecords).toHaveBeenCalledWith({
        client,
        body: { tenant_id: "env-1", query: "slow checkout" },
        query: { limit: 10, min_score: 0.7, cursor: "c1" },
        throwOnError: true,
      });
      expect(result.error).toBeNull();
      expect(result.data).toEqual(searchResponse);
    });

    test("returns error with status when the search fails with an API error", async () => {
      useClient();
      vi.mocked(hub.semanticSearchFeedbackRecords).mockRejectedValue(
        apiError(503, { message: "Embeddings are not configured" })
      );

      const result = await semanticSearchFeedbackRecords({ tenant_id: "env-1", query: "slow checkout" });

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 503, message: "503 Embeddings are not configured" });
    });

    test("returns error result when the search throws a non-API error", async () => {
      useClient();
      vi.mocked(hub.semanticSearchFeedbackRecords).mockRejectedValue(new Error("Network error"));

      const result = await semanticSearchFeedbackRecords({ tenant_id: "env-1", query: "slow checkout" });

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 0, message: "Network error" });
    });

    // Callers map the Hub's problem members to their own response (an actionable message for the 503,
    // relayed field errors on a 4xx). A hand-built error object would drop them and degrade to generic text.
    test("preserves the Hub's RFC 9457 problem members", async () => {
      useClient();
      vi.mocked(hub.semanticSearchFeedbackRecords).mockRejectedValue(
        apiError(503, { code: "service_unavailable", detail: "embeddings are not configured" })
      );

      const result = await semanticSearchFeedbackRecords({ tenant_id: "env-1", query: "q" });

      expect(result.error).toMatchObject({
        status: 503,
        code: "service_unavailable",
        problemDetail: "embeddings are not configured",
      });
    });
  });

  describe("findSimilarFeedbackRecords", () => {
    test("returns config error when getHubClient returns null", async () => {
      vi.mocked(getHubClient).mockReturnValue(null);

      const result = await findSimilarFeedbackRecords("rec-1");

      expect(result.data).toBeNull();
      expect(result.error?.message).toContain("HUB_API_KEY");
    });

    test("passes the record id and params through and returns the matches", async () => {
      useClient();
      const response = {
        data: [
          {
            feedback_record_id: "018e1234-5678-9abc-def0-123456789abc",
            score: 0.77,
            field_label: "What can we improve?",
            value_text: "payment step was unclear",
          },
        ],
        limit: 10,
      };
      vi.mocked(hub.similarFeedbackRecords).mockResolvedValue(resolved(response));

      const result = await findSimilarFeedbackRecords("rec-1", { limit: 10, min_score: 0.5 });

      expect(hub.similarFeedbackRecords).toHaveBeenCalledWith({
        client,
        path: { id: "rec-1" },
        query: { limit: 10, min_score: 0.5 },
        throwOnError: true,
      });
      expect(result.data).toEqual(response);
      expect(result.error).toBeNull();
    });

    test("warns on an outage without logging the Hub response body", async () => {
      useClient();
      const detail = "private feedback text";
      vi.mocked(hub.similarFeedbackRecords).mockRejectedValueOnce(apiError(503, { detail }));

      const result = await findSimilarFeedbackRecords("rec-1");

      expect(result.error).toMatchObject({ status: 503, problemDetail: detail });
      expect(logger.warn).toHaveBeenCalledWith(
        { id: "rec-1", status: 503, err: { errName: "HubApiError", errStack: expect.any(String) } },
        "Hub: findSimilarFeedbackRecords failed"
      );
      expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(detail);
    });

    // The 404 is load-bearing: callers translate it into "no embedding yet" once they know the record
    // exists, so it must arrive with its status intact rather than as a generic failure. It is also an
    // expected state, so it must not be logged as a fault — a warning per call would carry a stack trace.
    test("surfaces a 404 with its status, logged as debug rather than a warning", async () => {
      useClient();
      vi.mocked(hub.similarFeedbackRecords).mockRejectedValue(
        apiError(404, { detail: "embedding not found" })
      );

      const result = await findSimilarFeedbackRecords("rec-1");

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 404 });
      expect(logger.debug).toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });
  });

  describe("updateFeedbackRecord", () => {
    test("returns error when client is null", async () => {
      vi.mocked(getHubClient).mockReturnValue(null);
      const result = await updateFeedbackRecord("rec-1", { value_text: "new" });
      expect(result.data).toBeNull();
      expect(result.error?.message).toContain("HUB_API_KEY");
    });

    test("returns data on success", async () => {
      useClient();
      const updated = { id: "rec-1", value_text: "new" };
      vi.mocked(hub.updateFeedbackRecord).mockResolvedValue(resolved(updated));

      const result = await updateFeedbackRecord("rec-1", { value_text: "new" });

      expect(hub.updateFeedbackRecord).toHaveBeenCalledWith({
        client,
        path: { id: "rec-1" },
        body: { value_text: "new" },
        throwOnError: true,
      });
      expect(result.data).toEqual(updated);
      expect(result.error).toBeNull();
    });

    test("returns error on throw", async () => {
      useClient();
      vi.mocked(hub.updateFeedbackRecord).mockRejectedValue(apiError(403, { message: "Forbidden" }));

      const result = await updateFeedbackRecord("rec-1", { value_text: "new" });

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 403, message: "403 Forbidden" });
    });
  });

  describe("deleteFeedbackRecord", () => {
    test("returns config error when getHubClient returns null", async () => {
      vi.mocked(getHubClient).mockReturnValue(null);

      const result = await deleteFeedbackRecord("rec-1");

      expect(result.data).toBeNull();
      expect(result.error?.message).toContain("HUB_API_KEY");
    });

    test("returns data when the delete resolves", async () => {
      useClient();
      vi.mocked(hub.deleteFeedbackRecord).mockResolvedValue(resolved({}));

      const result = await deleteFeedbackRecord("rec-1");

      expect(hub.deleteFeedbackRecord).toHaveBeenCalledWith({
        client,
        path: { id: "rec-1" },
        throwOnError: true,
      });
      expect(result.data).toEqual({ deleted: true });
      expect(result.error).toBeNull();
    });

    test("returns error when the delete fails with an API error", async () => {
      useClient();
      vi.mocked(hub.deleteFeedbackRecord).mockRejectedValue(apiError(403, { message: "Forbidden" }));

      const result = await deleteFeedbackRecord("rec-1");

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 403, message: "403 Forbidden" });
    });

    test("returns error when the delete throws a non-API error", async () => {
      useClient();
      vi.mocked(hub.deleteFeedbackRecord).mockRejectedValue(new Error("network"));

      const result = await deleteFeedbackRecord("rec-1");

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 0, message: "network" });
    });

    // A tenant purge in progress is reported as a 409 with a detail the caller relays as retryable; that
    // detail only survives if the error goes through the shared problem-parsing helper.
    test("preserves the Hub's RFC 9457 problem members on a conflict", async () => {
      useClient();
      vi.mocked(hub.deleteFeedbackRecord).mockRejectedValue(
        apiError(409, { code: "tenant_write_conflict", detail: "tenant data deletion in progress" })
      );

      const result = await deleteFeedbackRecord("rec-1");

      expect(result.error).toMatchObject({
        status: 409,
        code: "tenant_write_conflict",
        problemDetail: "tenant data deletion in progress",
      });
    });
  });

  describe("batchDeleteFeedbackRecords", () => {
    test("returns config error when getHubClient returns null", async () => {
      vi.mocked(getHubClient).mockReturnValue(null);

      const result = await batchDeleteFeedbackRecords("tenant-1", ["r1", "r2"]);

      expect(result.data).toBeNull();
      expect(result.error?.message).toContain("HUB_API_KEY");
      expect(hub.batchDeleteFeedbackRecords).not.toHaveBeenCalled();
    });

    test("sends tenant_id and ids and maps the Hub response", async () => {
      useClient();
      vi.mocked(hub.batchDeleteFeedbackRecords).mockResolvedValue(
        resolved({
          deleted_count: 1,
          deleted_ids: ["r1"],
          not_deleted_ids: ["r2"],
          message: "Successfully deleted 1 feedback records",
        })
      );

      const result = await batchDeleteFeedbackRecords("tenant-1", ["r1", "r2"]);

      expect(hub.batchDeleteFeedbackRecords).toHaveBeenCalledWith({
        client,
        body: { tenant_id: "tenant-1", ids: ["r1", "r2"] },
        throwOnError: true,
      });
      expect(result).toEqual({
        data: { deletedCount: 1, deletedIds: ["r1"], notDeletedIds: ["r2"] },
        error: null,
      });
    });

    test("preserves the Hub's problem members when the delete conflicts", async () => {
      useClient();
      vi.mocked(hub.batchDeleteFeedbackRecords).mockRejectedValue(
        apiError(409, { code: "tenant_write_conflict", detail: "tenant data deletion in progress" })
      );

      const result = await batchDeleteFeedbackRecords("tenant-1", ["r1"]);

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({
        status: 409,
        code: "tenant_write_conflict",
        problemDetail: "tenant data deletion in progress",
      });
    });

    test("returns error on a non-API throw", async () => {
      useClient();
      vi.mocked(hub.batchDeleteFeedbackRecords).mockRejectedValue(new Error("network"));

      const result = await batchDeleteFeedbackRecords("tenant-1", ["r1"]);

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 0, message: "network" });
    });
  });
});
