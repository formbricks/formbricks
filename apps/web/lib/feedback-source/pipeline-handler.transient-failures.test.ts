import {
  createFeedbackSource,
  getFeedbackSourcesBySurveyId,
  handleFeedbackSourcePipeline,
  mockCreateFeedbackRecordsBatch,
  mockListFeedbackRecords,
  mockResponse,
  mockSurvey,
  mockUpdateFeedbackRecord,
  noConfigError,
  oneFeedbackRecord,
  runPipeline,
  transformResponseToFeedbackRecords,
  updateFeedbackSource,
} from "./__mocks__/pipeline-handler-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";

describe("handleFeedbackSourcePipeline", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateFeedbackRecordsBatch.mockReset();
    mockListFeedbackRecords.mockReset();
    mockUpdateFeedbackRecord.mockReset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });
  /**
   * ENG-3884: the SDK no longer re-sends a create after a 5xx, a network error or a timeout, so the live
   * pipeline has to. A Hub pod that is terminating answers the first attempt badly and the next one fine.
   */
  describe("transient Hub failures", () => {
    const twoRecords = [...oneFeedbackRecord, { ...oneFeedbackRecord[0], field_id: "el-2", value_number: 3 }];
    const serverError = { status: 502, message: "502 Bad Gateway", detail: "502 Bad Gateway" };
    // A dead socket has no HTTP status: the Hub service layer reports it as status 0.
    const connectionReset = { status: 0, message: "fetch failed", detail: "fetch failed" };

    test.each([
      ["408", { status: 408, message: "408", detail: "408" }],
      ["500", { status: 500, message: "500", detail: "500" }],
      ["502", serverError],
      ["503", { status: 503, message: "503", detail: "503" }],
      ["504", { status: 504, message: "504", detail: "504" }],
      ["a connection reset", connectionReset],
      ["a timeout", { status: 0, message: "The operation timed out.", detail: "The operation timed out." }],
    ])("re-sends only the records that failed with %s, until they land", async (_label, error) => {
      vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([createFeedbackSource()]);
      vi.mocked(transformResponseToFeedbackRecords, { partial: true, deep: true }).mockReturnValue(
        twoRecords
      );
      mockCreateFeedbackRecordsBatch
        .mockResolvedValueOnce({
          results: [
            { data: { id: "hub-1" }, error: null },
            { data: null, error },
          ],
        })
        .mockResolvedValueOnce({ results: [{ data: { id: "hub-2" }, error: null }] });

      await runPipeline();

      expect(mockCreateFeedbackRecordsBatch).toHaveBeenCalledTimes(2);
      expect(mockCreateFeedbackRecordsBatch).toHaveBeenNthCalledWith(2, [twoRecords[1]]);
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ feedbackSourceId: "conn-1", successes: 2 }),
        expect.stringContaining("Successfully sent 2 FeedbackRecords")
      );
      expect(updateFeedbackSource).toHaveBeenCalledTimes(1);
    });

    test("a re-send that 409s because the first attempt did land is reconciled, not a failure", async () => {
      vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([createFeedbackSource()]);
      vi.mocked(transformResponseToFeedbackRecords, { partial: true, deep: true }).mockReturnValue(
        oneFeedbackRecord
      );
      mockCreateFeedbackRecordsBatch
        .mockResolvedValueOnce({ results: [{ data: null, error: connectionReset }] })
        .mockResolvedValueOnce({
          results: [{ data: null, error: { status: 409, message: "conflict", detail: "" } }],
        });
      mockListFeedbackRecords.mockResolvedValue({ data: { data: [{ id: "landed-record" }] }, error: null });
      mockUpdateFeedbackRecord.mockResolvedValue({ data: { id: "landed-record" }, error: null });

      await runPipeline();

      expect(mockUpdateFeedbackRecord).toHaveBeenCalledWith("landed-record", expect.any(Object));
      expect(mockListFeedbackRecords).toHaveBeenCalledWith(expect.objectContaining({ tenant_id: "frd-1" }));
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ reconciled: 1, successes: 1 }),
        expect.any(String)
      );
      expect(updateFeedbackSource).toHaveBeenCalledTimes(1);
    });

    test("retries are bounded, and a record that keeps failing is reported once at warn", async () => {
      vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([createFeedbackSource()]);
      vi.mocked(transformResponseToFeedbackRecords, { partial: true, deep: true }).mockReturnValue(
        oneFeedbackRecord
      );
      mockCreateFeedbackRecordsBatch.mockResolvedValue({ results: [{ data: null, error: serverError }] });

      await runPipeline();

      // One first attempt plus the bounded retries — never an open-ended loop.
      expect(mockCreateFeedbackRecordsBatch).toHaveBeenCalledTimes(3);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ feedbackSourceId: "conn-1", successes: 0, failures: 1, attempts: 3 }),
        expect.stringContaining("1/1 FeedbackRecords failed to send")
      );
      expect(updateFeedbackSource).not.toHaveBeenCalled();
    });

    test("waits between attempts instead of re-sending into the same blip", async () => {
      vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([createFeedbackSource()]);
      vi.mocked(transformResponseToFeedbackRecords, { partial: true, deep: true }).mockReturnValue(
        oneFeedbackRecord
      );
      mockCreateFeedbackRecordsBatch
        .mockResolvedValueOnce({ results: [{ data: null, error: serverError }] })
        .mockResolvedValueOnce({ results: [{ data: null, error: serverError }] })
        .mockResolvedValueOnce({ results: [{ data: { id: "hub-1" }, error: null }] });

      const run = handleFeedbackSourcePipeline(mockResponse, mockSurvey, "env-1");
      await vi.advanceTimersByTimeAsync(0);
      expect(mockCreateFeedbackRecordsBatch).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(999);
      expect(mockCreateFeedbackRecordsBatch).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(mockCreateFeedbackRecordsBatch).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(3_999);
      expect(mockCreateFeedbackRecordsBatch).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(1);
      await run;
      expect(mockCreateFeedbackRecordsBatch).toHaveBeenCalledTimes(3);
    });

    test("a Hub that hangs until the attempt times out is not retried: the worker is not held for minutes", async () => {
      vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([createFeedbackSource()]);
      vi.mocked(transformResponseToFeedbackRecords, { partial: true, deep: true }).mockReturnValue(
        oneFeedbackRecord
      );
      // The SDK's per-attempt timeout is 60 s; the attempt fails only once it has run out.
      mockCreateFeedbackRecordsBatch.mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  results: [
                    { data: null, error: { status: 0, message: "The operation timed out.", detail: "" } },
                  ],
                }),
              60_000
            )
          )
      );

      await runPipeline();

      expect(mockCreateFeedbackRecordsBatch).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ failures: 1, attempts: 1 }),
        expect.any(String)
      );
    });

    test("a backoff timer that fires after the budget is spent starts no further request", async () => {
      vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([createFeedbackSource()]);
      vi.mocked(transformResponseToFeedbackRecords, { partial: true, deep: true }).mockReturnValue(
        oneFeedbackRecord
      );
      // The first attempt fails at 13.5 s, inside the budget, so a 1 s backoff is allowed to start.
      mockCreateFeedbackRecordsBatch.mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve({ results: [{ data: null, error: serverError }] }), 13_500)
          )
      );
      // A stalled event loop: by the time the backoff timer fires, the wall clock has passed 15 s.
      setTimeout(() => vi.setSystemTime(Date.now() + 5_000), 14_000);

      await runPipeline();

      expect(mockCreateFeedbackRecordsBatch).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ failures: 1, attempts: 1 }),
        expect.stringContaining("1/1 FeedbackRecords failed to send")
      );
    });

    test.each([
      ["a 400 validation error", { status: 400, message: "400 invalid", detail: "400 invalid" }],
      // The SDK has already re-sent a 429 itself, honouring Retry-After.
      ["a 429 the SDK already retried", { status: 429, message: "Rate limited", detail: "Rate limited" }],
      [
        "a tenant purge in progress",
        { status: 409, message: "409", detail: "", code: "tenant_write_conflict" },
      ],
      ["Hub not being configured", noConfigError],
    ])("does not retry %s: re-sending cannot change the answer", async (_label, error) => {
      vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([createFeedbackSource()]);
      vi.mocked(transformResponseToFeedbackRecords, { partial: true, deep: true }).mockReturnValue(
        oneFeedbackRecord
      );
      mockCreateFeedbackRecordsBatch.mockResolvedValue({ results: [{ data: null, error }] });

      await runPipeline();

      expect(mockCreateFeedbackRecordsBatch).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ failures: 1, attempts: 1 }),
        expect.any(String)
      );
    });
  });
});
