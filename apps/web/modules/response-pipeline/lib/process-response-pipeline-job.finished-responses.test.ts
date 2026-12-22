import {
  baseContext,
  baseData,
  emailLogo,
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
import { FollowUpSendError } from "@/modules/survey/follow-ups/types/follow-up";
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

  test("sends nothing out of the app for a restricted survey, even to a wildcard webhook", async () => {
    mockIsSurveyVisibilityReady.mockResolvedValue(true);
    mockPrismaSurveyFindUnique.mockResolvedValue({
      ...survey,
      followUps: [{ id: "followup_123" }],
      visibility: "restricted",
      visibilityProjectedVersion: 2,
      visibilityVersion: 2,
    });
    // An all-surveys webhook matches every survey in the workspace, the restricted one included.
    mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);
    mockGetIntegrations.mockResolvedValue([{ id: "integration_123", type: "slack" }]);

    await processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext);

    expect(mockEnqueueWebhookDeliveryJob).not.toHaveBeenCalled();
    expect(mockGetIntegrations).not.toHaveBeenCalled();
    expect(mockHandleIntegrations).not.toHaveBeenCalled();
    expect(mockSendFollowUpsForResponse).not.toHaveBeenCalled();
    expect(mockEnqueueResponseCompletedWorkflowRuns).not.toHaveBeenCalled();
  });

  test("alerts only authorized subscribers for a restricted survey", async () => {
    mockPrismaSurveyFindUnique.mockResolvedValue({ ...survey, visibility: "restricted" });
    mockPrismaUserFindMany.mockResolvedValue([
      { email: "owner@example.com", id: "user_owner", locale: "en" },
      { email: "member@example.com", id: "user_member", locale: "en" },
    ]);
    mockFilterAuthorizedUserIds.mockResolvedValue(new Set(["user_owner"]));

    await processResponsePipelineJob({ ...baseData, event: "responseFinished" }, baseContext);

    expect(mockFilterAuthorizedUserIds).toHaveBeenCalledWith(
      ["user_owner", "user_member"],
      "survey.response_read",
      {
        id: "survey_123",
        type: "survey",
      }
    );
    expect(mockSendResponseFinishedEmail).toHaveBeenCalledTimes(1);
    expect(mockSendResponseFinishedEmail.mock.calls[0][0]).toEqual(
      expect.objectContaining({ email: "owner@example.com" })
    );
  });

  test("processes responseFinished jobs and preserves legacy side effects", async () => {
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

    await expect(
      processResponsePipelineJob(
        {
          ...baseData,
          event: "responseFinished",
          locale: "de-DE",
        },
        baseContext
      )
    ).resolves.toBeUndefined();

    expect(mockHandleIntegrations).toHaveBeenCalledWith(
      [{ id: "integration_123", type: "slack" }],
      expect.objectContaining({ event: "responseFinished" }),
      {
        ...survey,
        autoComplete: 1,
        followUps: [{ id: "followup_123" }],
      },
      "UTC"
    );
    expect(mockPrismaUserFindMany).toHaveBeenCalledWith({
      select: { email: true, id: true, locale: true },
      where: {
        memberships: {
          some: {
            organization: {
              workspaces: {
                some: {
                  id: "workspace_123",
                },
              },
            },
          },
        },
        notificationSettings: {
          equals: true,
          path: ["alert", "survey_123"],
        },
        NOT: {
          memberships: {
            some: {
              role: "dashboard_viewer",
              organization: { workspaces: { some: { id: "workspace_123" } } },
            },
          },
        },
        OR: [
          {
            memberships: {
              some: {
                role: {
                  in: ["owner", "manager"],
                },
                organization: {
                  workspaces: {
                    some: {
                      id: "workspace_123",
                    },
                  },
                },
              },
            },
          },
          {
            teamUsers: {
              some: {
                team: {
                  workspaceTeams: {
                    some: {
                      workspace: {
                        id: "workspace_123",
                      },
                    },
                  },
                },
              },
            },
          },
        ],
      },
    });
    // ENG-7960: the job's own response, survey and organization, so follow-ups read none of them again.
    expect(mockSendFollowUpsForResponse).toHaveBeenCalledWith({
      response: baseData.response,
      survey: expect.objectContaining({ id: "survey_123", followUps: [{ id: "followup_123" }] }),
      organizationId: "org_123",
      locale: "de-DE",
    });
    expect(mockSendResponseFinishedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ email: "owner@example.com", locale: "en-US" }),
      "workspace_123",
      { id: "org_123", logo: teamEmailLogo },
      expect.objectContaining({ id: "survey_123" }),
      baseData.response,
      // The notification email deliberately reports the *total* response count, not the
      // completed-only count the response limit uses.
      7,
      smtpPool.transport
    );
    expect(mockPrismaSurveyUpdate).toHaveBeenCalledWith({
      data: {
        status: "completed",
      },
      where: {
        id: "survey_123",
      },
    });
    expect(mockQueueAuditEventWithoutRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        organizationId: "org_123",
        status: "success",
        targetId: "survey_123",
        targetType: "survey",
        userType: "system",
      })
    );
    expect(mockSendTelemetryEvents).not.toHaveBeenCalled();
  });

  test("only counts finished responses towards the auto-complete response limit", async () => {
    // Total responses (starts) far exceed the limit, but finished responses do not.
    mockGetResponseCountBySurveyId.mockResolvedValue(500);
    mockGetFinishedResponseCountBySurveyId.mockResolvedValue(3);
    mockPrismaSurveyFindUnique.mockResolvedValue({
      ...survey,
      autoComplete: 5,
    });

    await expect(
      processResponsePipelineJob(
        {
          ...baseData,
          event: "responseFinished",
        },
        baseContext
      )
    ).resolves.toBeUndefined();

    // The auto-complete decision must be based on finished responses only.
    expect(mockGetFinishedResponseCountBySurveyId).toHaveBeenCalledWith("survey_123");
    // 3 finished responses < limit of 5 → the survey must stay open.
    expect(mockPrismaSurveyUpdate).not.toHaveBeenCalled();
  });

  test("auto-completes the survey once finished responses reach the limit", async () => {
    mockGetFinishedResponseCountBySurveyId.mockResolvedValue(5);
    mockPrismaSurveyFindUnique.mockResolvedValue({
      ...survey,
      autoComplete: 5,
    });

    await expect(
      processResponsePipelineJob(
        {
          ...baseData,
          event: "responseFinished",
        },
        baseContext
      )
    ).resolves.toBeUndefined();

    expect(mockPrismaSurveyUpdate).toHaveBeenCalledWith({
      data: {
        status: "completed",
      },
      where: {
        id: "survey_123",
      },
    });
  });

  test("does not count finished responses when no response limit is set", async () => {
    // The default survey fixture has autoComplete: null.
    await expect(
      processResponsePipelineJob(
        {
          ...baseData,
          event: "responseFinished",
        },
        baseContext
      )
    ).resolves.toBeUndefined();

    expect(mockGetFinishedResponseCountBySurveyId).not.toHaveBeenCalled();
    expect(mockPrismaSurveyUpdate).not.toHaveBeenCalled();
  });

  test("does not re-close a survey that is already completed", async () => {
    mockGetFinishedResponseCountBySurveyId.mockResolvedValue(50);
    mockPrismaSurveyFindUnique.mockResolvedValue({
      ...survey,
      autoComplete: 5,
      status: "completed",
    });

    await expect(
      processResponsePipelineJob(
        {
          ...baseData,
          event: "responseFinished",
        },
        baseContext
      )
    ).resolves.toBeUndefined();

    expect(mockGetFinishedResponseCountBySurveyId).not.toHaveBeenCalled();
    expect(mockPrismaSurveyUpdate).not.toHaveBeenCalled();
    expect(mockQueueAuditEventWithoutRequest).not.toHaveBeenCalled();
  });

  test("does not count total responses when nobody subscribes to notifications", async () => {
    // No user has response notifications enabled, so nothing consumes the total count.
    await expect(
      processResponsePipelineJob(
        {
          ...baseData,
          event: "responseFinished",
        },
        baseContext
      )
    ).resolves.toBeUndefined();

    expect(mockPrismaUserFindMany).toHaveBeenCalled();
    expect(mockGetResponseCountBySurveyId).not.toHaveBeenCalled();
    expect(mockSendResponseFinishedEmail).not.toHaveBeenCalled();
  });

  test("skips auto-complete when the finished response count cannot be loaded", async () => {
    const countError = new Error("count offline");
    mockPrismaSurveyFindUnique.mockResolvedValue({
      ...survey,
      autoComplete: 1,
    });
    mockGetFinishedResponseCountBySurveyId.mockRejectedValue(countError);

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
        autoCompleteThreshold: 1,
        err: countError,
      }),
      "Response pipeline survey auto-complete skipped because the finished response count could not be loaded"
    );
    expect(mockPrismaSurveyUpdate).not.toHaveBeenCalled();
  });

  test("logs responseFinished side-effect failures without failing the job", async () => {
    mockPrismaUserFindMany.mockResolvedValue([
      {
        email: "owner@example.com",
        locale: "en",
      },
    ]);
    mockSendResponseFinishedEmail.mockRejectedValue(new Error("smtp failed"));
    mockSendFollowUpsForResponse.mockResolvedValue({
      ok: false,
      error: {
        code: FollowUpSendError.FOLLOW_UP_NOT_ALLOWED,
        message: "not allowed",
      },
    });
    mockPrismaSurveyUpdate.mockRejectedValue(new Error("update failed"));
    mockPrismaSurveyFindUnique.mockResolvedValue({
      ...survey,
      autoComplete: 1,
      followUps: [{ id: "followup_123" }],
    });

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
      // Name and frames only: a send failure's message can carry the recipient's address.
      expect.objectContaining({ err: expect.objectContaining({ errName: "Error" }) }),
      "Response pipeline notification email failed"
    );
    expect(JSON.stringify(mockLoggerError.mock.calls)).not.toContain("owner@example.com");
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        err: expect.any(Error),
      }),
      "Response pipeline survey auto-complete update failed"
    );
    const auditCall = mockQueueAuditEventWithoutRequest.mock.calls.at(-1)?.[0];
    expect(auditCall).toEqual(
      expect.objectContaining({
        status: "failure",
      })
    );
    expect(auditCall).not.toHaveProperty("newObject");
  });

  test("delivers webhooks inline during overlap without exposing the new job type to old workers", async () => {
    online.enabled = false;
    mockPrismaWebhookFindMany.mockResolvedValue([webhookRow]);
    await processResponsePipelineJob(baseData, baseContext);
    expect(mockEnqueueWebhookDeliveryJob).not.toHaveBeenCalled();
    expect(online.deliver).toHaveBeenCalledOnce();
    expect(online.deliver).toHaveBeenCalledWith(
      expect.objectContaining({ webhookId: webhookRow.id }),
      expect.objectContaining({ attempt: baseContext.attempt })
    );
  });
});
