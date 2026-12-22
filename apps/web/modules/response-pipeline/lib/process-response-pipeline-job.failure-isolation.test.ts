import {
  baseContext,
  baseData,
  emailLogo,
  expectedWebhookMessageId,
  finalAttemptContext,
  mockEnqueueResponseCompletedWorkflowRuns,
  mockEnqueueWebhookDeliveryJob,
  mockFilterAuthorizedUserIds,
  mockGetFinishedResponseCountBySurveyId,
  mockGetIntegrations,
  mockGetResponseCountBySurveyId,
  mockHandleFeedbackSourcePipeline,
  mockHandleIntegrations,
  mockIsSurveyVisibilityReady,
  mockLoggerError,
  mockLoggerWarn,
  mockPrismaOrganizationFindFirst,
  mockPrismaResponseFindFirst,
  mockPrismaResponseFindUnique,
  mockPrismaSurveyFindUnique,
  mockPrismaSurveyUpdate,
  mockPrismaUserFindMany,
  mockPrismaWebhookFindMany,
  mockQueueAuditEventWithoutRequest,
  mockRecordResponseCreatedMeterEvent,
  mockSendFollowUpsForResponse,
  mockSendResponseFinishedEmail,
  mockSendTelemetryEvents,
  online,
  organization,
  posthog,
  survey,
  teamEmailLogo,
  webhookRow,
} from "./__mocks__/process-response-pipeline-job-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { processResponsePipelineJob } from "./process-response-pipeline-job";

describe("processResponsePipelineJob", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    online.enabled = true;
    posthog.key = undefined;
    mockFilterAuthorizedUserIds.mockImplementation((ids: string[]) => Promise.resolve(new Set(ids)));
    mockPrismaOrganizationFindFirst.mockResolvedValue(organization);
    emailLogo.get.mockResolvedValue(teamEmailLogo);
    mockPrismaSurveyFindUnique.mockResolvedValue(survey);
    mockGetIntegrations.mockResolvedValue([]);
    mockPrismaWebhookFindMany.mockResolvedValue([]);
    mockPrismaUserFindMany.mockResolvedValue([]);
    mockIsSurveyVisibilityReady.mockResolvedValue(false);
    mockGetResponseCountBySurveyId.mockResolvedValue(7);
    mockGetFinishedResponseCountBySurveyId.mockResolvedValue(1);
    mockHandleIntegrations.mockResolvedValue(undefined);
    mockEnqueueWebhookDeliveryJob.mockResolvedValue({ id: "whd-job_123-webhook_123" });
    mockQueueAuditEventWithoutRequest.mockResolvedValue(undefined);
    mockRecordResponseCreatedMeterEvent.mockResolvedValue(undefined);
    mockSendResponseFinishedEmail.mockResolvedValue(undefined);
    mockSendFollowUpsForResponse.mockResolvedValue({ ok: true, data: [] });
    mockEnqueueResponseCompletedWorkflowRuns.mockResolvedValue(undefined);
    mockSendTelemetryEvents.mockResolvedValue(undefined);
    mockPrismaSurveyUpdate.mockResolvedValue(undefined);
    mockPrismaResponseFindUnique.mockResolvedValue({ outcome: null });
    mockPrismaResponseFindFirst.mockResolvedValue({ id: "response_123" });
    mockHandleFeedbackSourcePipeline.mockResolvedValue(undefined);
  });

  test("threads the organization display time zone into integrations", async () => {
    mockPrismaOrganizationFindFirst.mockResolvedValue({
      ...organization,
      displayTimeZone: "Asia/Manila",
    });
    mockGetIntegrations.mockResolvedValue([{ id: "integration_123", type: "slack" }]);

    await expect(
      processResponsePipelineJob(
        {
          ...baseData,
          event: "responseFinished",
        },
        baseContext
      )
    ).resolves.toBeUndefined();

    expect(mockHandleIntegrations).toHaveBeenCalledWith(
      [{ id: "integration_123", type: "slack" }],
      expect.objectContaining({ event: "responseFinished" }),
      expect.anything(),
      "Asia/Manila"
    );
  });

  // ENG-3765: each sink talks to its own provider, so one that hangs (until its own deadline) must not
  // hold the Hub write, follow-ups or alert emails of the same response behind it.
  test("runs Hub, follow-ups and alert emails while an integration is still in flight", async () => {
    let releaseIntegrations: (() => void) | undefined;
    mockGetIntegrations.mockResolvedValue([{ id: "integration_123", type: "airtable" }]);
    mockHandleIntegrations.mockReturnValue(
      new Promise<void>((resolve) => {
        releaseIntegrations = resolve;
      })
    );
    mockPrismaSurveyFindUnique.mockResolvedValue({ ...survey, followUps: [{ id: "followup_123" }] });
    mockPrismaUserFindMany.mockResolvedValue([{ email: "owner@example.com", locale: "en" }]);

    let settled = false;
    const job = processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext).then(
      () => {
        settled = true;
      }
    );

    await vi.waitFor(() => {
      expect(mockHandleFeedbackSourcePipeline).toHaveBeenCalledTimes(1);
      expect(mockSendFollowUpsForResponse).toHaveBeenCalledTimes(1);
      expect(mockSendResponseFinishedEmail).toHaveBeenCalledTimes(1);
    });
    expect(settled).toBe(false);

    releaseIntegrations?.();
    await job;
    expect(settled).toBe(true);
  });

  test("logs integration failures without failing the responseFinished job", async () => {
    const integrationError = new Error("slack offline");
    mockGetIntegrations.mockResolvedValue([{ id: "integration_123", type: "slack" }]);
    mockHandleIntegrations.mockRejectedValue(integrationError);

    await expect(
      processResponsePipelineJob(
        {
          ...baseData,
          event: "responseFinished",
        },
        baseContext
      )
    ).resolves.toBeUndefined();

    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        err: expect.objectContaining({ errName: "Error" }),
        event: "responseFinished",
        jobId: "job_123",
      }),
      "Response pipeline integration handling failed"
    );
  });

  test("does not retry a successful webhook when later responseFinished side effects fail", async () => {
    const auditError = new Error("audit offline");
    mockPrismaSurveyFindUnique.mockResolvedValue({
      ...survey,
      autoComplete: 1,
    });
    mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);
    mockQueueAuditEventWithoutRequest.mockRejectedValue(auditError);

    await expect(
      processResponsePipelineJob(
        {
          ...baseData,
          event: "responseFinished",
        },
        baseContext
      )
    ).resolves.toBeUndefined();

    expect(mockEnqueueWebhookDeliveryJob).toHaveBeenCalledTimes(1);
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        err: auditError,
        event: "responseFinished",
        jobId: "job_123",
      }),
      "Response pipeline survey auto-complete audit log failed"
    );
  });

  test("logs response count lookup failures without retrying successful webhooks", async () => {
    const responseCountError = new Error("count offline");
    mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);
    // The total count is only looked up when a notification recipient consumes it.
    mockPrismaUserFindMany.mockResolvedValue([
      {
        email: "owner@example.com",
        locale: "en",
      },
    ]);
    mockGetResponseCountBySurveyId.mockRejectedValue(responseCountError);

    await expect(
      processResponsePipelineJob(
        {
          ...baseData,
          event: "responseFinished",
        },
        baseContext
      )
    ).resolves.toBeUndefined();

    expect(mockEnqueueWebhookDeliveryJob).toHaveBeenCalledTimes(1);
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        err: responseCountError,
        event: "responseFinished",
        jobId: "job_123",
      }),
      "Response pipeline response count lookup failed"
    );
    expect(mockSendResponseFinishedEmail).not.toHaveBeenCalled();
  });

  test("logs telemetry failures without failing the responseCreated job", async () => {
    const telemetryError = new Error("telemetry offline");
    mockSendTelemetryEvents.mockRejectedValue(telemetryError);

    await expect(processResponsePipelineJob(baseData, baseContext)).resolves.toBeUndefined();

    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        err: expect.objectContaining({ errName: "Error" }),
        event: "responseCreated",
        jobId: "job_123",
      }),
      "Response pipeline telemetry dispatch failed"
    );
  });

  test("continues responseCreated side effects when the fan-out fails on the final attempt", async () => {
    mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);
    mockEnqueueWebhookDeliveryJob.mockRejectedValue(new Error("redis unavailable"));

    await expect(processResponsePipelineJob(baseData, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockRecordResponseCreatedMeterEvent).toHaveBeenCalledWith({
      createdAt: baseData.response.createdAt,
      responseId: "response_123",
      stripeCustomerId: "cus_123",
    });
    expect(mockSendTelemetryEvents).toHaveBeenCalledTimes(1);
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        attempt: 3,
        failedWebhookCount: 1,
        maxAttempts: 3,
      }),
      "Response pipeline webhook delivery enqueue exhausted retries; continuing with remaining side effects"
    );
  });

  test("awaits the metering write before finishing responseCreated jobs, without holding telemetry behind it", async () => {
    let resolveMetering: (() => void) | undefined;
    const meteringPromise = new Promise<void>((resolve) => {
      resolveMetering = resolve;
    });
    mockRecordResponseCreatedMeterEvent.mockReturnValue(meteringPromise);

    let settled = false;
    const jobPromise = processResponsePipelineJob(baseData, baseContext).then(() => {
      settled = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(settled).toBe(false);
    expect(mockSendTelemetryEvents).toHaveBeenCalledTimes(1);

    resolveMetering?.();
    await jobPromise;

    expect(settled).toBe(true);
  });

  // ENG-7958: every partial save sends a responseUpdated job, and webhook delivery is its only side effect.
  describe("responseUpdated jobs", () => {
    const updated = { ...baseData, event: "responseUpdated" as const };

    test("make one webhook query and read no survey or organization when no webhook listens", async () => {
      mockPrismaWebhookFindMany.mockResolvedValue([]);

      await expect(processResponsePipelineJob(updated, baseContext)).resolves.toBeUndefined();

      expect(mockPrismaWebhookFindMany).toHaveBeenCalledTimes(1);
      expect(mockPrismaWebhookFindMany).toHaveBeenCalledWith({
        where: {
          OR: [{ surveyIds: { has: "survey_123" } }, { surveyIds: { isEmpty: true } }],
          workspaceId: "workspace_123",
          triggers: { has: "responseUpdated" },
        },
        select: { id: true },
      });
      expect(mockPrismaSurveyFindUnique).not.toHaveBeenCalled();
      expect(mockPrismaOrganizationFindFirst).not.toHaveBeenCalled();
      expect(mockEnqueueWebhookDeliveryJob).not.toHaveBeenCalled();
      expect(mockLoggerError).not.toHaveBeenCalled();
    });

    test("deliver to a listening webhook and run no created or finished side effects", async () => {
      mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);

      await expect(processResponsePipelineJob(updated, baseContext)).resolves.toBeUndefined();

      expect(mockPrismaSurveyFindUnique).toHaveBeenCalledTimes(1);
      expect(mockPrismaOrganizationFindFirst).toHaveBeenCalledTimes(1);
      expect(mockEnqueueWebhookDeliveryJob).toHaveBeenCalledTimes(1);
      expect(mockEnqueueWebhookDeliveryJob).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "responseUpdated",
          webhookId: "webhook_123",
          webhookMessageId: expectedWebhookMessageId("job_123", "webhook_123", "responseUpdated"),
        }),
        { jobId: "whd-job_123-webhook_123" }
      );
      expect(mockRecordResponseCreatedMeterEvent).not.toHaveBeenCalled();
      expect(mockSendTelemetryEvents).not.toHaveBeenCalled();
      expect(mockEnqueueResponseCompletedWorkflowRuns).not.toHaveBeenCalled();
      expect(mockHandleFeedbackSourcePipeline).not.toHaveBeenCalled();
    });

    test("send nothing from a restricted survey to a listening webhook", async () => {
      mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);
      mockPrismaSurveyFindUnique.mockResolvedValue({ ...survey, visibility: "restricted" });

      await expect(processResponsePipelineJob(updated, baseContext)).resolves.toBeUndefined();

      expect(mockEnqueueWebhookDeliveryJob).not.toHaveBeenCalled();
    });

    test("still fail fast on a missing survey when a webhook listens", async () => {
      mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);
      mockPrismaSurveyFindUnique.mockResolvedValue(null);

      await expect(processResponsePipelineJob(updated, baseContext)).rejects.toThrow(
        "Survey survey_123 not found"
      );
    });

    test("still fail fast on a missing organization when a webhook listens", async () => {
      mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);
      mockPrismaOrganizationFindFirst.mockResolvedValue(null);

      await expect(processResponsePipelineJob(updated, baseContext)).rejects.toThrow(
        "Organization not found for workspace workspace_123"
      );
      expect(mockEnqueueWebhookDeliveryJob).not.toHaveBeenCalled();
    });

    test("still fail fast on a survey from another workspace when a webhook listens", async () => {
      mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);
      mockPrismaSurveyFindUnique.mockResolvedValue({ ...survey, workspaceId: "workspace_other" });

      await expect(processResponsePipelineJob(updated, baseContext)).rejects.toThrow(
        "Survey survey_123 does not belong to workspace workspace_123"
      );
      expect(mockEnqueueWebhookDeliveryJob).not.toHaveBeenCalled();
    });
  });

  test.each(["responseCreated", "responseFinished"] as const)(
    "%s jobs still read the survey and organization when no webhook listens",
    async (event) => {
      mockPrismaWebhookFindMany.mockResolvedValue([]);

      await expect(processResponsePipelineJob({ ...baseData, event }, baseContext)).resolves.toBeUndefined();

      expect(mockPrismaSurveyFindUnique).toHaveBeenCalledTimes(1);
      expect(mockPrismaOrganizationFindFirst).toHaveBeenCalledTimes(1);
    }
  );

  test("fails fast when the workspace organization cannot be found", async () => {
    mockPrismaOrganizationFindFirst.mockResolvedValue(null);

    await expect(processResponsePipelineJob(baseData, baseContext)).rejects.toThrow(
      "Organization not found for workspace workspace_123"
    );

    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace_123",
        err: expect.any(Error),
        jobId: "job_123",
        responseId: "response_123",
        surveyId: "survey_123",
      }),
      "Response pipeline job failed"
    );
  });

  test("fails fast when the survey cannot be found", async () => {
    mockPrismaSurveyFindUnique.mockResolvedValue(null);

    await expect(processResponsePipelineJob(baseData, baseContext)).rejects.toThrow(
      "Survey survey_123 not found"
    );

    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace_123",
        err: expect.any(Error),
        jobId: "job_123",
        responseId: "response_123",
        surveyId: "survey_123",
      }),
      "Response pipeline job failed"
    );
  });

  test("classifies database pool exhaustion as retryable and logs a warning", async () => {
    const poolExhaustionError = new Error("Timed out fetching a new connection from the connection pool");
    mockPrismaSurveyFindUnique.mockRejectedValue(poolExhaustionError);

    await expect(processResponsePipelineJob(baseData, baseContext)).rejects.toThrow(poolExhaustionError);

    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace_123",
        err: poolExhaustionError,
        jobId: "job_123",
        responseId: "response_123",
        surveyId: "survey_123",
      }),
      "Response pipeline job hit database pool exhaustion and will be retried"
    );
    expect(mockLoggerError).not.toHaveBeenCalledWith(
      expect.objectContaining({
        err: poolExhaustionError,
      }),
      "Response pipeline job failed"
    );
  });
});
