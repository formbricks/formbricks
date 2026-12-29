import {
  baseContext,
  baseData,
  mockEnqueueResponseCompletedWorkflowRuns,
  mockEnqueueWebhookDeliveryJob,
  mockFilterAuthorizedUserIds,
  mockGetFinishedResponseCountBySurveyId,
  mockGetIntegrations,
  mockGetResponseCountBySurveyId,
  mockGetResponseSnapshotForPipeline,
  mockHandleFeedbackSourcePipeline,
  mockHandleIntegrations,
  mockIsSurveyVisibilityReady,
  mockPrismaMappingFindFirst,
  mockPrismaOrganizationFindFirst,
  mockPrismaResponseFindFirst,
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
  sinkOutcomes,
  smtp,
  smtpPool,
  survey,
} from "./__mocks__/process-response-pipeline-job-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { FollowUpSendError } from "@/modules/survey/follow-ups/types/follow-up";
import { ALERT_EMAIL_BATCH_DEADLINE_MS, processResponsePipelineJob } from "./process-response-pipeline-job";

describe("processResponsePipelineJob", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    online.enabled = true;
    posthog.key = undefined;
    mockFilterAuthorizedUserIds.mockImplementation((ids: string[]) => Promise.resolve(new Set(ids)));
    mockPrismaOrganizationFindFirst.mockResolvedValue(organization);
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
    mockPrismaMappingFindFirst.mockResolvedValue({ id: "mapping_123" });
    mockGetResponseSnapshotForPipeline.mockResolvedValue(baseData.response);
    mockPrismaResponseFindFirst.mockResolvedValue({ id: "response_123" });
    mockHandleFeedbackSourcePipeline.mockResolvedValue(undefined);
    smtp.configured = true;
    sinkOutcomes.clear();
  });

  describe("when the SMTP relay stalls (ENG-3765)", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    test("ends the alert batch at its deadline, closing the pool, without retrying the job", async () => {
      vi.useFakeTimers();
      mockPrismaUserFindMany.mockResolvedValue(
        Array.from({ length: 10 }, (_, i) => ({ id: `u${i}`, email: `u${i}@example.com`, locale: "en-US" }))
      );
      mockSendResponseFinishedEmail.mockReturnValue(new Promise(() => {}));

      let settled = false;
      const job = processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext).then(
        () => {
          settled = true;
        }
      );

      await vi.advanceTimersByTimeAsync(ALERT_EMAIL_BATCH_DEADLINE_MS - 1);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await job;
      expect(smtpPool.close).toHaveBeenCalled();
      expect(sinkOutcomes.get("notification_emails")).toBe("failure");
    });
  });

  describe("follow-up and alert email outcomes in the sink metric (ENG-3765)", () => {
    const runFinished = async () => {
      mockPrismaSurveyFindUnique.mockResolvedValue({ ...survey, followUps: [{ id: "followup_123" }] });
      mockPrismaUserFindMany.mockResolvedValue([{ email: "owner@example.com", locale: "en" }]);
      await processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext);
    };

    test("counts a follow-up error entry as a failure, though the send returned ok", async () => {
      mockSendFollowUpsForResponse.mockResolvedValue({
        ok: true,
        data: [
          { followUpId: "a", status: "success" },
          { followUpId: "b", status: "error", error: "no recipient" },
        ],
      });

      await runFinished();

      expect(sinkOutcomes.get("follow_ups")).toBe("failure");
      expect(sinkOutcomes.get("notification_emails")).toBe("success");
    });

    test("counts sent follow-ups as a success", async () => {
      mockSendFollowUpsForResponse.mockResolvedValue({
        ok: true,
        data: [{ followUpId: "a", status: "success" }],
      });

      await runFinished();

      expect(sinkOutcomes.get("follow_ups")).toBe("success");
    });

    test.each([
      ["every follow-up was skipped", { ok: true, data: [{ followUpId: "a", status: "skipped" }] }],
      [
        "the plan has no follow-ups",
        { ok: false, error: { code: FollowUpSendError.FOLLOW_UP_NOT_ALLOWED, message: "not allowed" } },
      ],
    ])("counts follow-ups as skipped when %s", async (_case, result) => {
      mockSendFollowUpsForResponse.mockResolvedValue(result);

      await runFinished();

      expect(sinkOutcomes.get("follow_ups")).toBe("skipped");
    });

    test("counts both email sinks as skipped without SMTP, where sendEmail sends nothing", async () => {
      smtp.configured = false;
      mockSendFollowUpsForResponse.mockResolvedValue({
        ok: true,
        data: [{ followUpId: "a", status: "success" }],
      });

      await runFinished();

      expect(sinkOutcomes.get("follow_ups")).toBe("skipped");
      expect(sinkOutcomes.get("notification_emails")).toBe("skipped");
    });

    test("counts a follow-up error entry as skipped without SMTP, since no provider was called", async () => {
      smtp.configured = false;
      mockSendFollowUpsForResponse.mockResolvedValue({
        ok: true,
        data: [{ followUpId: "a", status: "error", error: "no recipient" }],
      });

      await runFinished();

      expect(sinkOutcomes.get("follow_ups")).toBe("skipped");
    });
  });
});
