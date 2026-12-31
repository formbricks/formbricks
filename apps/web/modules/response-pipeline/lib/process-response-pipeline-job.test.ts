import {
  baseContext,
  baseData,
  expectedWebhookMessageId,
  finalAttemptContext,
  mockCaptureSurveyResponsePostHogEvent,
  mockDrainAfterCommit,
  mockEnqueueResponseCompletedWorkflowRuns,
  mockEnqueueResponseOutcomeCleanups,
  mockEnqueueWebhookDeliveryJob,
  mockGetResponseCountBySurveyId,
  mockGetResponseSnapshotForPipeline,
  mockHandleFeedbackSourcePipeline,
  mockHandleIntegrations,
  mockLoggerError,
  mockPrismaMappingFindFirst,
  mockPrismaResponseFindUnique,
  mockPrismaSurveyFindUnique,
  mockPrismaWebhookFindMany,
  mockRecordResponseCreatedMeterEvent,
  mockSendFollowUpsForResponse,
  mockSendTelemetryEvents,
  posthog,
  resetProcessResponsePipelineJobMocks,
  survey,
  webhookRow,
} from "./__mocks__/process-response-pipeline-job-setup";
import { beforeEach, describe, expect, test } from "vitest";
import { selectSurveyEmbeddedDataLinks } from "@/lib/embedded-data/survey-fields";
import { processResponsePipelineJob } from "./process-response-pipeline-job";

describe("processResponsePipelineJob", () => {
  beforeEach(resetProcessResponsePipelineJobMocks);

  describe("Feedback Records and the response as it is now (ENG-6785)", () => {
    const finished = { ...baseData, event: "responseFinished" as const };

    test("publishes a finished response whose outcome is empty", async () => {
      await processResponsePipelineJob(finished, baseContext);

      expect(mockHandleFeedbackSourcePipeline).toHaveBeenCalledTimes(1);
      expect(mockGetResponseSnapshotForPipeline).toHaveBeenCalledWith("response_123");
    });

    // The correction's own cleanup may run before this job: publishing the job's copy would undo it.
    test("publishes the answers as they are now, not the job's copy of them", async () => {
      const corrected = { ...finished.response, data: { answer: "corrected" } };
      mockGetResponseSnapshotForPipeline.mockResolvedValue(corrected);

      await processResponsePipelineJob(finished, baseContext);

      expect(mockHandleFeedbackSourcePipeline.mock.calls[0]?.[0]).toEqual(corrected);
    });

    test("reads no response for a survey that no feedback source maps", async () => {
      mockPrismaMappingFindFirst.mockResolvedValue(null);

      await processResponsePipelineJob(finished, baseContext);

      expect(mockGetResponseSnapshotForPipeline).not.toHaveBeenCalled();
      expect(mockHandleFeedbackSourcePipeline).not.toHaveBeenCalled();
    });

    // The correction's cleanup may have synced it before this job's older answers reached the Hub.
    test("a response changed while its records were being published is left to the Hub cleanup, drained at once", async () => {
      mockHandleFeedbackSourcePipeline.mockResolvedValue("success");
      mockPrismaResponseFindUnique.mockResolvedValue({ updatedAt: new Date("2026-04-08T10:00:01.000Z") });

      await processResponsePipelineJob(finished, baseContext);

      expect(mockEnqueueResponseOutcomeCleanups).toHaveBeenCalledExactlyOnceWith("tx", {
        organizationId: "org_123",
        workspaceId: "workspace_123",
        changes: [{ id: "response_123", surveyId: "survey_123" }],
      });
      expect(mockDrainAfterCommit).toHaveBeenCalledExactlyOnceWith(["cleanup_123"], expect.any(Function));
      expect(mockHandleFeedbackSourcePipeline.mock.invocationCallOrder[0]).toBeLessThan(
        mockPrismaResponseFindUnique.mock.invocationCallOrder[0]
      );
    });

    test.each([
      ["did not change", "success", finished.response.updatedAt],
      ["has no source that takes it", "skipped", new Date("2026-04-08T10:00:01.000Z")],
    ])("queues no cleanup for a response that %s", async (_name, outcome, updatedAt) => {
      mockHandleFeedbackSourcePipeline.mockResolvedValue(outcome);
      mockPrismaResponseFindUnique.mockResolvedValue({ updatedAt });

      await processResponsePipelineJob(finished, baseContext);

      expect(mockHandleFeedbackSourcePipeline).toHaveBeenCalledTimes(1);
      expect(mockEnqueueResponseOutcomeCleanups).not.toHaveBeenCalled();
    });

    test.each([
      ["deleted", null],
      ["reopened", { ...finished.response, finished: false }],
    ])("publishes nothing for a response %s since", async (_name, current) => {
      mockGetResponseSnapshotForPipeline.mockResolvedValue(current);

      await processResponsePipelineJob(finished, baseContext);

      expect(mockHandleFeedbackSourcePipeline).not.toHaveBeenCalled();
    });

    // The job carries the copy taken when the response was a partial: marked Low quality afterwards, then
    // finished by the respondent, the copy still says "no outcome". The database is the truth.
    test("publishes nothing for a response marked Low quality after the job's copy was taken", async () => {
      mockGetResponseSnapshotForPipeline.mockResolvedValue({ ...finished.response, outcome: "lowQuality" });

      await processResponsePipelineJob(finished, baseContext);

      expect(mockHandleFeedbackSourcePipeline).not.toHaveBeenCalled();
      // Nothing else is held back: Low quality changes only Feedback Records (ADR 0022).
      expect(mockEnqueueResponseCompletedWorkflowRuns).toHaveBeenCalledTimes(1);
      expect(mockSendFollowUpsForResponse).not.toHaveBeenCalled();
    });

    // The restore queued its own rebuild, but the rule is the same either way: the database decides.
    test("a response restored before the job ran is published, whatever its copy says", async () => {
      await processResponsePipelineJob(
        { ...finished, response: { ...finished.response, outcome: "lowQuality" } },
        baseContext
      );

      expect(mockHandleFeedbackSourcePipeline).toHaveBeenCalledTimes(1);
    });

    test("an unreadable response publishes nothing, logs, and does not fail the job", async () => {
      mockGetResponseSnapshotForPipeline.mockRejectedValue(new Error("db blip"));

      await expect(processResponsePipelineJob(finished, baseContext)).resolves.toBeUndefined();

      expect(mockHandleFeedbackSourcePipeline).not.toHaveBeenCalled();
      expect(mockLoggerError).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.objectContaining({ errName: "Error" }) }),
        "Response pipeline feedbackSource handling failed"
      );
    });
  });

  test("invokes the workflow runner on responseFinished", async () => {
    await expect(
      processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext)
    ).resolves.toBeUndefined();

    expect(mockEnqueueResponseCompletedWorkflowRuns).toHaveBeenCalledTimes(1);
    expect(mockEnqueueResponseCompletedWorkflowRuns).toHaveBeenCalledWith(
      expect.objectContaining({
        response: expect.objectContaining({ id: "response_123" }),
        workspaceId: "workspace_123",
        // The runner gates on the organization's workflows entitlement, so the pipeline must
        // thread the resolved organization through.
        organizationId: "org_123",
      })
    );
  });

  /**
   * ENG-1845: the pipeline's readers — the notification email, follow-ups and integrations — resolve
   * Embedded Data definitions through the joined rows, and `getSurveyEmbeddedFields` fails closed. A
   * select that loses the join reports every field as unset rather than erroring, so the join belongs
   * in a test rather than only in a comment.
   */
  test("selects the Embedded Data join its readers resolve definitions through", async () => {
    await processResponsePipelineJob(baseData, baseContext);

    expect(mockPrismaSurveyFindUnique.mock.calls[0][0].select).toEqual(
      expect.objectContaining({ embeddedDataLinks: selectSurveyEmbeddedDataLinks })
    );
  });

  test("does not invoke the workflow runner on responseCreated", async () => {
    await expect(processResponsePipelineJob(baseData, baseContext)).resolves.toBeUndefined();
    expect(mockEnqueueResponseCompletedWorkflowRuns).not.toHaveBeenCalled();
  });

  test("rethrows a transient DB pool-exhaustion error from the workflow runner so the job retries", async () => {
    mockEnqueueResponseCompletedWorkflowRuns.mockRejectedValue(
      new Error("Timed out fetching a new connection from the connection pool")
    );

    await expect(
      processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext)
    ).rejects.toThrow(/connection pool/i);
  });

  test("isolates a workflow runner failure from the response pipeline", async () => {
    mockEnqueueResponseCompletedWorkflowRuns.mockRejectedValue(new Error("runner boom"));

    await expect(
      processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext)
    ).resolves.toBeUndefined();

    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({ err: { errName: "Error", errStack: expect.any(String) } }),
      "Response pipeline workflow run enqueue failed"
    );
  });

  test("processes responseCreated jobs with webhook fan-out, metering, and telemetry side effects", async () => {
    mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);

    await expect(processResponsePipelineJob(baseData, baseContext)).resolves.toBeUndefined();

    // Ids only — the delivery job re-reads url and secret, so neither is loaded here or put in Redis.
    expect(mockPrismaWebhookFindMany).toHaveBeenCalledWith({
      where: {
        OR: [{ surveyIds: { has: "survey_123" } }, { surveyIds: { isEmpty: true } }],
        workspaceId: "workspace_123",
        triggers: { has: "responseCreated" },
      },
      select: { id: true },
    });
    expect(mockEnqueueWebhookDeliveryJob).toHaveBeenCalledTimes(1);
    expect(mockEnqueueWebhookDeliveryJob).toHaveBeenCalledWith(
      {
        webhookId: "webhook_123",
        workspaceId: "workspace_123",
        surveyId: "survey_123",
        event: "responseCreated",
        webhookMessageId: expectedWebhookMessageId("job_123", "webhook_123", "responseCreated"),
        response: baseData.response,
        survey: {
          name: "Test survey",
          type: "app",
          status: "inProgress",
          createdAt: survey.createdAt,
          updatedAt: survey.updatedAt,
          questionCodes: {},
        },
        inviteId: null,
      },
      { jobId: "whd-job_123-webhook_123" }
    );
    expect(mockRecordResponseCreatedMeterEvent).toHaveBeenCalledWith({
      createdAt: baseData.response.createdAt,
      responseId: "response_123",
      stripeCustomerId: "cus_123",
    });
    expect(mockSendTelemetryEvents).toHaveBeenCalledTimes(1);
    expect(mockHandleIntegrations).not.toHaveBeenCalled();
  });

  test("reads a responseCreated job's PostHog milestone count from the counter, not a response COUNT (ENG-7959)", async () => {
    posthog.key = "phc_test";
    posthog.count.mockResolvedValue(10);

    await expect(processResponsePipelineJob(baseData, baseContext)).resolves.toBeUndefined();

    expect(posthog.count).toHaveBeenCalledWith("survey_123");
    expect(mockGetResponseCountBySurveyId).not.toHaveBeenCalled();
    expect(mockCaptureSurveyResponsePostHogEvent).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId: "survey_123", responseCount: 10 })
    );
  });

  test("hands the delivery job the Question ID to question code map of the survey's coded questions", async () => {
    const openText = (id: string, code?: string) => ({
      id,
      ...(code ? { code } : {}),
      type: "openText",
      headline: { default: id },
    });
    mockPrismaSurveyFindUnique.mockResolvedValue({
      ...survey,
      blocks: [
        { id: "b1", elements: [openText("el1", "age"), openText("el2")] },
        { id: "b2", elements: [openText("el3", "constructor")] },
      ],
    });
    mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);

    await processResponsePipelineJob(baseData, baseContext);

    expect(mockEnqueueWebhookDeliveryJob.mock.calls[0][0].survey.questionCodes).toEqual({
      el1: "age",
      el3: "constructor",
    });
  });

  describe("Cal.com bookings for the delivery job", () => {
    const calSurvey = {
      ...survey,
      blocks: [
        {
          id: "b1",
          elements: [{ id: "cal1", type: "cal", headline: { default: "Book" }, calUserName: "x" }],
        },
      ],
    };
    const booking = { status: "booked", startTime: "2026-11-05T10:00:00.000Z" };
    const bookingsSelect = { where: { id: "response_123" }, select: { inviteId: true, calBookings: true } };

    test("reads the stored bookings of a survey with a Cal element and hands them to the delivery job", async () => {
      mockPrismaSurveyFindUnique.mockResolvedValue(calSurvey);
      mockPrismaResponseFindUnique.mockResolvedValue({ calBookings: { cal1: booking } });
      mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);

      await processResponsePipelineJob(baseData, baseContext);

      expect(mockPrismaResponseFindUnique).toHaveBeenCalledWith(bookingsSelect);
      expect(mockEnqueueWebhookDeliveryJob.mock.calls[0][0].calBookings).toEqual({ cal1: booking });
    });

    test("sends no key when the response holds no booking", async () => {
      mockPrismaSurveyFindUnique.mockResolvedValue(calSurvey);
      mockPrismaResponseFindUnique.mockResolvedValue({ calBookings: null });
      mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);

      await processResponsePipelineJob(baseData, baseContext);

      expect(mockEnqueueWebhookDeliveryJob.mock.calls[0][0]).not.toHaveProperty("calBookings");
    });

    test("does not read bookings for a survey without a Cal element", async () => {
      mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);

      await processResponsePipelineJob(baseData, baseContext);

      expect(mockPrismaResponseFindUnique).not.toHaveBeenCalledWith(bookingsSelect);
      expect(mockEnqueueWebhookDeliveryJob.mock.calls[0][0]).not.toHaveProperty("calBookings");
    });
  });

  // ADR 0079: the column is omitted from every read by default, so it is read here, from the row.
  describe("the survey invite for the delivery job", () => {
    const inviteSelect = { where: { id: "response_123" }, select: { inviteId: true } };

    test("reads the response's invite and hands it to the delivery job", async () => {
      mockPrismaResponseFindUnique.mockResolvedValue({ inviteId: "invite_123" });
      mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);

      await processResponsePipelineJob(baseData, baseContext);

      expect(mockPrismaResponseFindUnique).toHaveBeenCalledWith(inviteSelect);
      expect(mockEnqueueWebhookDeliveryJob.mock.calls[0][0].inviteId).toBe("invite_123");
    });

    test("hands over null for a response without an invite", async () => {
      mockPrismaResponseFindUnique.mockResolvedValue({ inviteId: null });
      mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);

      await processResponsePipelineJob(baseData, baseContext);

      expect(mockEnqueueWebhookDeliveryJob.mock.calls[0][0].inviteId).toBeNull();
    });

    test("does not read the row when no webhook listens", async () => {
      mockPrismaWebhookFindMany.mockResolvedValue([]);

      await processResponsePipelineJob(baseData, baseContext);

      expect(mockPrismaResponseFindUnique).not.toHaveBeenCalledWith(inviteSelect);
    });
  });

  test("derives a stable webhook id from the pipeline job across retry attempts", async () => {
    mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);

    await expect(processResponsePipelineJob(baseData, baseContext)).resolves.toBeUndefined();
    await expect(processResponsePipelineJob(baseData, finalAttemptContext)).resolves.toBeUndefined();

    const messageIds = mockEnqueueWebhookDeliveryJob.mock.calls.map(
      ([payload]): unknown => payload.webhookMessageId
    );
    const jobIds = mockEnqueueWebhookDeliveryJob.mock.calls.map(([, options]): unknown => options.jobId);

    // The exact pre-fan-out derivation, pinned: receivers dedupe on it.
    expect(messageIds).toEqual([
      expectedWebhookMessageId("job_123", "webhook_123", "responseCreated"),
      expectedWebhookMessageId("job_123", "webhook_123", "responseCreated"),
    ]);
    // Same deterministic child jobId on the retry, so BullMQ dedupes the re-enqueue.
    expect(jobIds).toEqual(["whd-job_123-webhook_123", "whd-job_123-webhook_123"]);
  });

  test("enqueues one delivery job per matching webhook with distinct ids", async () => {
    mockPrismaWebhookFindMany.mockResolvedValue([
      { id: "webhook_a" },
      { id: "webhook_b" },
      { id: "webhook_c" },
    ]);

    await expect(processResponsePipelineJob(baseData, baseContext)).resolves.toBeUndefined();

    expect(mockEnqueueWebhookDeliveryJob).toHaveBeenCalledTimes(3);
    const jobIds = mockEnqueueWebhookDeliveryJob.mock.calls.map(([, options]): unknown => options.jobId);
    const messageIds = mockEnqueueWebhookDeliveryJob.mock.calls.map(
      ([payload]): unknown => payload.webhookMessageId
    );
    expect(jobIds).toEqual(["whd-job_123-webhook_a", "whd-job_123-webhook_b", "whd-job_123-webhook_c"]);
    expect(new Set(messageIds).size).toBe(3);
  });

  test("does not enqueue any delivery job when no webhook matches", async () => {
    mockPrismaWebhookFindMany.mockResolvedValue([]);

    await expect(processResponsePipelineJob(baseData, baseContext)).resolves.toBeUndefined();

    expect(mockEnqueueWebhookDeliveryJob).not.toHaveBeenCalled();
  });
});
