import {
  createFeedbackSource,
  getFeedbackSourcesBySurveyId,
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
import { NO_CONFIG_ERROR } from "@/modules/hub/utils";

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

  test("returns early when no feedbackSources for survey", async () => {
    vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([]);

    await expect(runPipeline()).resolves.toBe("skipped");

    expect(transformResponseToFeedbackRecords).not.toHaveBeenCalled();
    expect(mockCreateFeedbackRecordsBatch).not.toHaveBeenCalled();
    expect(updateFeedbackSource).not.toHaveBeenCalled();
  });

  test("continues when transform returns no feedback records", async () => {
    const feedbackSource = createFeedbackSource();
    vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([feedbackSource]);
    vi.mocked(transformResponseToFeedbackRecords).mockReturnValue([]);

    // ENG-3765: nothing reached Hub, so the sink metric must not count a delivery.
    await expect(runPipeline()).resolves.toBe("skipped");

    expect(transformResponseToFeedbackRecords).toHaveBeenCalledWith(
      mockResponse,
      mockSurvey,
      feedbackSource.formbricksMappings,
      "frd-1"
    );
    expect(mockCreateFeedbackRecordsBatch).not.toHaveBeenCalled();
    expect(updateFeedbackSource).not.toHaveBeenCalled();
  });

  test("does not update feedbackSource when Hub returns no-config (HUB_API_KEY not set)", async () => {
    vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([createFeedbackSource()]);
    vi.mocked(transformResponseToFeedbackRecords, { partial: true, deep: true }).mockReturnValue(
      oneFeedbackRecord
    );
    mockCreateFeedbackRecordsBatch.mockResolvedValue({
      results: oneFeedbackRecord.map(() => ({ data: null, error: noConfigError })),
    });

    await runPipeline();

    expect(mockCreateFeedbackRecordsBatch).toHaveBeenCalledWith(oneFeedbackRecord);
    expect(updateFeedbackSource).not.toHaveBeenCalled();
  });

  test("sends records to Hub and updates lastSyncAt on full success", async () => {
    vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([createFeedbackSource()]);
    vi.mocked(transformResponseToFeedbackRecords, { partial: true, deep: true }).mockReturnValue(
      oneFeedbackRecord
    );
    mockCreateFeedbackRecordsBatch.mockResolvedValue({
      results: [{ data: { id: "hub-1", ...oneFeedbackRecord[0] }, error: null }],
    });

    await expect(runPipeline()).resolves.toBe("success");

    expect(mockCreateFeedbackRecordsBatch).toHaveBeenCalledWith(oneFeedbackRecord);
    expect(updateFeedbackSource).toHaveBeenCalledWith("conn-1", "env-1", {
      lastSyncAt: expect.any(Date),
    });
  });

  // ENG-3765: Hub without an API key sends nothing, so the sink metric must not count a failed delivery.
  test("counts records as skipped when Hub is not configured", async () => {
    vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([createFeedbackSource()]);
    vi.mocked(transformResponseToFeedbackRecords, { partial: true, deep: true }).mockReturnValue(
      oneFeedbackRecord
    );
    mockCreateFeedbackRecordsBatch.mockResolvedValue({
      results: [{ data: null, error: { ...NO_CONFIG_ERROR } }],
    });

    await expect(runPipeline()).resolves.toBe("skipped");
  });

  test("does not update feedbackSource when all Hub creates fail", async () => {
    vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([createFeedbackSource()]);
    vi.mocked(transformResponseToFeedbackRecords, { partial: true, deep: true }).mockReturnValue(
      oneFeedbackRecord
    );
    mockCreateFeedbackRecordsBatch.mockResolvedValue({
      results: [
        { data: null, error: { status: 500, message: "Hub unavailable", detail: "Hub unavailable" } },
      ],
    });

    // ENG-3765: the pipeline's sink metric reads this, so a refused record is a failure, not a success.
    await expect(runPipeline()).resolves.toBe("failure");

    expect(updateFeedbackSource).not.toHaveBeenCalled();
  });

  // A Hub outage is reported once per pipeline run at warn, and the per-record detail sits at debug.
  // Pinned because the levels are an operator-visible contract, not an implementation detail: the
  // per-record line used to be error, which made a handled failure look like an unhandled fault and
  // reported one outage 2N+1 times. Anyone alerting on this path reads the warn.
  test("reports a Hub outage once at warn, with per-record detail at debug", async () => {
    vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([createFeedbackSource()]);
    vi.mocked(transformResponseToFeedbackRecords, { partial: true, deep: true }).mockReturnValue(
      oneFeedbackRecord
    );
    mockCreateFeedbackRecordsBatch.mockResolvedValue({
      results: [
        { data: null, error: { status: 500, message: "Hub unavailable", detail: "Hub unavailable" } },
      ],
    });

    await runPipeline();

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ feedbackSourceId: "conn-1", successes: 0, failures: 1 }),
      expect.stringContaining("1/1 FeedbackRecords failed to send")
    );

    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({ feedbackSourceId: "conn-1", feedbackRecordIndex: 0 }),
      expect.any(String)
    );

    expect(logger.error).not.toHaveBeenCalled();
  });

  /**
   * ENG-2058, end to end through the pipeline rather than against reconcile directly.
   *
   * This is the defect the ticket's setting exposes: a response imported as a partial, then
   * finished with a changed answer, used to 409 on every field it already had and leave Hub holding
   * the old value. A 409 must reach Hub as an update, count as a success, and never surface as a
   * failure — the reconcile unit tests cannot prove the pipeline actually wires that up.
   */
  test("a conflicting record is corrected in Hub, not counted as a failure", async () => {
    vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([createFeedbackSource()]);
    vi.mocked(transformResponseToFeedbackRecords, { partial: true, deep: true }).mockReturnValue(
      oneFeedbackRecord
    );
    mockCreateFeedbackRecordsBatch.mockResolvedValue({
      results: [{ data: null, error: { status: 409, message: "conflict", detail: "" } }],
    });
    mockListFeedbackRecords.mockResolvedValue({
      data: { data: [{ id: "existing-record" }] },
      error: null,
    });
    mockUpdateFeedbackRecord.mockResolvedValue({ data: { id: "existing-record" }, error: null });

    await runPipeline();

    expect(mockUpdateFeedbackRecord).toHaveBeenCalledWith("existing-record", expect.any(Object));
    // The tenant boundary (S1): the id patched above is only safe because the lookup was scoped.
    expect(mockListFeedbackRecords).toHaveBeenCalledWith(expect.objectContaining({ tenant_id: "frd-1" }));
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
    expect(updateFeedbackSource).toHaveBeenCalled();
  });

  test("updates lastSyncAt on partial failure when some creates succeed", async () => {
    const twoRecords = [...oneFeedbackRecord, { ...oneFeedbackRecord[0], field_id: "el-2", value_number: 3 }];
    const baseMapping = {
      createdAt: new Date(),
      feedbackSourceId: "conn-1",
      workspaceId: "env-1",
      surveyId: "survey-1",
      hubFieldType: "rating" as const,
      customFieldLabel: null as string | null,
    };
    vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([
      createFeedbackSource({
        formbricksMappings: [
          { ...baseMapping, id: "m1", elementId: "el-1" },
          { ...baseMapping, id: "m2", elementId: "el-2" },
        ],
      }),
    ]);
    vi.mocked(transformResponseToFeedbackRecords, { partial: true, deep: true }).mockReturnValue(twoRecords);
    mockCreateFeedbackRecordsBatch.mockResolvedValue({
      results: [
        { data: { id: "hub-1" }, error: null },
        { data: null, error: { status: 429, message: "Rate limited", detail: "Rate limited" } },
      ],
    });

    await runPipeline();

    expect(updateFeedbackSource).toHaveBeenCalledWith("conn-1", "env-1", {
      lastSyncAt: expect.any(Date),
    });
  });

  test("does not update feedbackSource when transform throws", async () => {
    vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([createFeedbackSource()]);
    vi.mocked(transformResponseToFeedbackRecords).mockImplementation(() => {
      throw new Error("Transform failed");
    });

    await runPipeline();

    expect(updateFeedbackSource).not.toHaveBeenCalled();
  });
});
