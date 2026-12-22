import {
  baseContext,
  baseData,
  emailLogo,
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
  smtpPool,
  survey,
  teamEmailLogo,
  webhookRow,
} from "./__mocks__/process-response-pipeline-job-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { UnrecoverableError } from "@formbricks/jobs";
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

  // ENG-7964: N alert recipients share the organization and email logo the job resolved once.
  test("resolves the organization and email logo once for every alert email", async () => {
    mockPrismaUserFindMany.mockResolvedValue([
      { id: "a", email: "a@example.com", locale: "en-US" },
      { id: "b", email: "b@example.com", locale: "en-US" },
      { id: "c", email: "c@example.com", locale: "en-US" },
    ]);

    await processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext);

    expect(mockPrismaOrganizationFindFirst).toHaveBeenCalledOnce();
    expect(emailLogo.get).toHaveBeenCalledExactlyOnceWith("org_123");
    expect(mockSendResponseFinishedEmail).toHaveBeenCalledTimes(3);
    for (const call of mockSendResponseFinishedEmail.mock.calls) {
      expect(call.slice(1, 3)).toEqual(["workspace_123", { id: "org_123", logo: teamEmailLogo }]);
    }
  });

  // ENG-7965: one pooled SMTP transport per job, not one connection per alert email.
  test("sends every alert email through one pooled SMTP transport and closes it after the step", async () => {
    mockPrismaUserFindMany.mockResolvedValue([
      { id: "a", email: "a@example.com", locale: "en-US" },
      { id: "b", email: "b@example.com", locale: "en-US" },
      { id: "c", email: "c@example.com", locale: "en-US" },
    ]);
    // Holds the last send open, so the test can see the pool is still open while a send is pending.
    let finishLastSend: () => void = () => {};
    const lastSend = new Promise<void>((resolve) => {
      finishLastSend = resolve;
    });
    mockSendResponseFinishedEmail
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockReturnValueOnce(lastSend);

    const job = processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext);
    await vi.waitFor(() => expect(mockSendResponseFinishedEmail).toHaveBeenCalledTimes(3));
    expect(smtpPool.close).not.toHaveBeenCalled();
    finishLastSend();
    await job;

    expect(smtpPool.withPooledSmtpTransport).toHaveBeenCalledOnce();
    expect(mockSendResponseFinishedEmail).toHaveBeenCalledTimes(3);
    for (const call of mockSendResponseFinishedEmail.mock.calls) {
      expect(call.at(-1)).toBe(smtpPool.transport);
    }
    expect(smtpPool.close).toHaveBeenCalledOnce();
  });

  test("does not load the email logo when nobody subscribes to alerts", async () => {
    await processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext);

    expect(emailLogo.get).not.toHaveBeenCalled();
    expect(smtpPool.withPooledSmtpTransport).not.toHaveBeenCalled();
    expect(mockSendResponseFinishedEmail).not.toHaveBeenCalled();
  });

  test("skips the alert emails without failing the job when the email logo cannot be loaded", async () => {
    mockPrismaUserFindMany.mockResolvedValue([{ id: "a", email: "a@example.com", locale: "en-US" }]);
    emailLogo.get.mockRejectedValue(new Error("db down"));

    await expect(
      processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext)
    ).resolves.toBeUndefined();

    expect(mockSendResponseFinishedEmail).not.toHaveBeenCalled();
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({ notificationRecipientCount: 1 }),
      "Response pipeline notification emails skipped because the email logo could not be loaded"
    );
    // The rest of the responseFinished side effects still run after the skipped alerts.
    expect(mockEnqueueResponseCompletedWorkflowRuns).toHaveBeenCalledOnce();
  });

  // ENG-3765: the sinks run side by side, so the retry waits until the others have finished; otherwise the
  // retried attempt could write to an integration while the failed one still is.
  test("rethrows a sink's pool exhaustion only after the other sinks have settled", async () => {
    let releaseIntegrations: (() => void) | undefined;
    mockGetIntegrations.mockResolvedValue([{ id: "integration_123", type: "airtable" }]);
    mockHandleIntegrations.mockReturnValue(
      new Promise<void>((resolve) => {
        releaseIntegrations = resolve;
      })
    );
    mockPrismaUserFindMany.mockResolvedValue([{ id: "a", email: "a@example.com", locale: "en-US" }]);
    emailLogo.get.mockRejectedValue(
      new Error("Timed out fetching a new connection from the connection pool")
    );

    let rejected = false;
    const job = processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext).catch(
      (error: unknown) => {
        rejected = true;
        return error;
      }
    );

    await vi.waitFor(() => expect(emailLogo.get).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(rejected).toBe(false);

    releaseIntegrations?.();
    const error = await job;
    expect(rejected).toBe(true);
    expect(error).toMatchObject({ message: "Timed out fetching a new connection from the connection pool" });
  });

  // ENG-3765: only the alert step's own lookup retries the job, before any alert goes out. A follow-up
  // failure, pool exhaustion included, is logged, so the alerts sent beside it are never sent again.
  test("does not retry the job when follow-ups hit database pool exhaustion", async () => {
    mockPrismaSurveyFindUnique.mockResolvedValue({ ...survey, followUps: [{ id: "followup_123" }] });
    mockPrismaUserFindMany.mockResolvedValue([{ id: "a", email: "a@example.com", locale: "en-US" }]);
    mockSendFollowUpsForResponse.mockRejectedValue(
      new Error("Timed out fetching a new connection from the connection pool")
    );

    await expect(
      processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext)
    ).resolves.toBeUndefined();
    expect(mockSendResponseFinishedEmail).toHaveBeenCalledTimes(1);
  });

  test("retries the job when the email logo lookup hits database pool exhaustion", async () => {
    mockPrismaUserFindMany.mockResolvedValue([{ id: "a", email: "a@example.com", locale: "en-US" }]);
    emailLogo.get.mockRejectedValue(
      new Error("Timed out fetching a new connection from the connection pool")
    );

    await expect(
      processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext)
    ).rejects.toThrow("Timed out fetching a new connection from the connection pool");

    expect(mockSendResponseFinishedEmail).not.toHaveBeenCalled();
  });

  test("excludes unauthorized billing subscribers even from workspace-visible response alerts", async () => {
    mockPrismaUserFindMany.mockResolvedValue([
      { id: "member", email: "member@example.com", locale: "en-US" },
      { id: "billing", email: "billing@example.com", locale: "en-US" },
    ]);
    mockFilterAuthorizedUserIds.mockResolvedValue(new Set(["member"]));
    await processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext);
    expect(mockFilterAuthorizedUserIds).toHaveBeenCalledWith(["member", "billing"], "survey.response_read", {
      id: baseData.surveyId,
      type: "survey",
    });
    expect(mockSendResponseFinishedEmail).toHaveBeenCalledOnce();
    expect(mockSendResponseFinishedEmail.mock.calls[0][0]).toEqual(
      expect.objectContaining({ email: "member@example.com" })
    );
  });

  test("continues side effects after a permanently rejected inline webhook", async () => {
    online.enabled = false;
    const failure = new UnrecoverableError("receiver 404");
    mockPrismaWebhookFindMany.mockResolvedValue([webhookRow, { ...webhookRow, id: "healthy" }]);
    online.deliver.mockRejectedValueOnce(failure).mockResolvedValueOnce(undefined);
    mockGetIntegrations.mockResolvedValue([{ id: "integration_123", type: "slack" }]);
    await expect(
      processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext)
    ).resolves.toBeUndefined();
    expect(online.deliver).toHaveBeenCalledTimes(2);
    expect(mockHandleIntegrations).toHaveBeenCalledOnce();
    expect(mockEnqueueWebhookDeliveryJob).not.toHaveBeenCalled();
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({ webhookId: webhookRow.id, err: failure }),
      "Inline webhook delivery failed permanently; continuing response processing"
    );
  });

  test("retains legacy durable pipeline retries before any other response side effects", async () => {
    online.enabled = false;
    const failure = new Error("receiver 503");
    mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);
    online.deliver.mockRejectedValueOnce(failure).mockResolvedValueOnce(undefined);
    mockGetIntegrations.mockResolvedValue([{ id: "integration_123", type: "slack" }]);
    const data = { ...baseData, event: "responseFinished" as const };
    await expect(processResponsePipelineJob(data, baseContext)).rejects.toThrow(failure);
    expect(mockHandleIntegrations).not.toHaveBeenCalled();
    expect(mockSendResponseFinishedEmail).not.toHaveBeenCalled();
    expect(mockSendFollowUpsForResponse).not.toHaveBeenCalled();
    expect(mockEnqueueResponseCompletedWorkflowRuns).not.toHaveBeenCalled();
    await expect(
      processResponsePipelineJob(data, { ...baseContext, attempt: baseContext.attempt + 1 })
    ).resolves.toBeUndefined();
    expect(mockHandleIntegrations).toHaveBeenCalledOnce();
    expect(mockEnqueueWebhookDeliveryJob).not.toHaveBeenCalled();
  });

  test("finishes remaining response side effects when inline delivery exhausts its retry budget", async () => {
    online.enabled = false;
    mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);
    online.deliver.mockRejectedValue(new Error("receiver 503"));
    mockGetIntegrations.mockResolvedValue([{ id: "integration_123", type: "slack" }]);
    await expect(
      processResponsePipelineJob(
        { ...baseData, event: "responseFinished" },
        { ...baseContext, attempt: baseContext.maxAttempts }
      )
    ).resolves.toBeUndefined();
    expect(mockHandleIntegrations).toHaveBeenCalledOnce();
    expect(mockEnqueueWebhookDeliveryJob).not.toHaveBeenCalled();
  });

  test("fails the job before the final attempt when a webhook delivery cannot be enqueued", async () => {
    const enqueueError = new Error("redis unavailable");
    mockGetIntegrations.mockResolvedValue([{ id: "integration_123", type: "slack" }]);
    mockPrismaSurveyFindUnique.mockResolvedValue({
      ...survey,
      autoComplete: 1,
      followUps: [{ id: "followup_123" }],
    });
    mockPrismaUserFindMany.mockResolvedValue([
      {
        email: "owner@example.com",
        locale: "en",
      },
    ]);
    mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);
    mockEnqueueWebhookDeliveryJob.mockRejectedValue(enqueueError);

    await expect(
      processResponsePipelineJob(
        {
          ...baseData,
          event: "responseFinished",
        },
        baseContext
      )
    ).rejects.toThrow("redis unavailable");

    // The retry re-runs the fan-out with the same deterministic child ids, so failing here is safe.
    expect(mockHandleIntegrations).not.toHaveBeenCalled();
    expect(mockSendFollowUpsForResponse).not.toHaveBeenCalled();
    expect(mockSendResponseFinishedEmail).not.toHaveBeenCalled();
    expect(mockPrismaSurveyUpdate).not.toHaveBeenCalled();
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        err: enqueueError,
        jobId: "job_123",
      }),
      "Response pipeline job failed"
    );
  });

  test("sends no follow-ups for a response deleted after the job was queued", async () => {
    mockPrismaSurveyFindUnique.mockResolvedValue({ ...survey, followUps: [{ id: "followup_123" }] });
    mockPrismaResponseFindFirst.mockResolvedValue(null);

    await processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext);

    // Scoped to the job's survey, so a response id from another survey or workspace never matches.
    expect(mockPrismaResponseFindFirst).toHaveBeenCalledWith({
      where: { id: "response_123", surveyId: "survey_123" },
      select: { id: true },
    });
    expect(mockSendFollowUpsForResponse).not.toHaveBeenCalled();
    // Only follow-ups read the row again; the other finished-response work still runs.
    expect(mockEnqueueResponseCompletedWorkflowRuns).toHaveBeenCalledTimes(1);
  });

  test("continues responseFinished side effects when the fan-out fails on the final attempt", async () => {
    const enqueueError = new Error("redis unavailable");
    mockGetIntegrations.mockResolvedValue([{ id: "integration_123", type: "slack" }]);
    mockPrismaSurveyFindUnique.mockResolvedValue({
      ...survey,
      autoComplete: 1,
      followUps: [{ id: "followup_123" }],
    });
    mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);
    mockPrismaUserFindMany.mockResolvedValue([
      {
        email: "owner@example.com",
        locale: "en",
      },
    ]);
    mockEnqueueWebhookDeliveryJob.mockRejectedValue(enqueueError);

    await expect(
      processResponsePipelineJob(
        {
          ...baseData,
          event: "responseFinished",
        },
        finalAttemptContext
      )
    ).resolves.toBeUndefined();

    expect(mockHandleIntegrations).toHaveBeenCalledTimes(1);
    // ENG-7960: the job's own response, survey and organization, so follow-ups read none of them again.
    expect(mockSendFollowUpsForResponse).toHaveBeenCalledWith({
      response: baseData.response,
      survey: expect.objectContaining({ id: "survey_123", followUps: [{ id: "followup_123" }] }),
      organizationId: "org_123",
      locale: undefined,
    });
    expect(mockSendResponseFinishedEmail).toHaveBeenCalledTimes(1);
    expect(mockPrismaSurveyUpdate).toHaveBeenCalledTimes(1);
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        attempt: 3,
        // The final attempt is the one that drops the deliveries, so it must name the cause
        // itself — no later log carries it.
        err: enqueueError,
        failedWebhookCount: 1,
        maxAttempts: 3,
      }),
      "Response pipeline webhook delivery enqueue exhausted retries; continuing with remaining side effects"
    );
  });
});
