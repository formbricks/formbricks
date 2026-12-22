import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type TResponsePipelineJobData, UnrecoverableError } from "@formbricks/jobs";
import { selectSurveyEmbeddedDataLinks } from "@/lib/embedded-data/survey-fields";
import { FollowUpSendError } from "@/modules/survey/follow-ups/types/follow-up";
import { ALERT_EMAIL_BATCH_DEADLINE_MS, processResponsePipelineJob } from "./process-response-pipeline-job";

const online = vi.hoisted(() => ({ enabled: true, deliver: vi.fn(async () => {}) }));
const emailLogo = vi.hoisted(() => ({ get: vi.fn() }));
const smtpPool = vi.hoisted(() => {
  const transport = { pool: "smtp-pool" };
  const close = vi.fn();
  return {
    transport,
    close,
    withPooledSmtpTransport: vi.fn(async (fn: (pool: typeof transport) => Promise<unknown>) => {
      try {
        return await fn(transport);
      } finally {
        close();
      }
    }),
  };
});
const posthog = vi.hoisted(() => ({ key: undefined as string | undefined, count: vi.fn() }));
const smtp = vi.hoisted(() => ({ configured: true }));
// The outcome each sink reported to its duration metric, by sink.
const sinkOutcomes = vi.hoisted(() => new Map<string, string>());
vi.mock("./posthog-response-count", () => ({ countSurveyResponseForPostHog: posthog.count }));
vi.mock("@/modules/brand-kits/lib/team-email-logo", () => ({ getTeamEmailLogo: emailLogo.get }));
vi.mock("@/lib/upgrade/compatibility", () => ({
  isNewReleaseWorkEnabled: () => Promise.resolve(online.enabled),
}));
vi.mock("./process-webhook-delivery-job", () => ({ processWebhookDeliveryJob: online.deliver }));

// vitestSetup.ts stubs crypto.createHash to a constant for the license checks. The webhook-id derivation
// is a subject of this suite, so this file uses the real implementation.
vi.mock("node:crypto", async (importOriginal) => await importOriginal());

const {
  mockFilterAuthorizedUserIds,
  mockIsSurveyVisibilityReady,
  mockCaptureSurveyResponsePostHogEvent,
  mockEnqueueResponseCompletedWorkflowRuns,
  mockEnqueueWebhookDeliveryJob,
  mockGetIntegrations,
  mockGetFinishedResponseCountBySurveyId,
  mockGetResponseCountBySurveyId,
  mockHandleIntegrations,
  mockLoggerError,
  mockLoggerWarn,
  mockHandleFeedbackSourcePipeline,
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
} = vi.hoisted(() => {
  process.env.HUB_API_URL ??= "https://hub.test";

  return {
    mockFilterAuthorizedUserIds: vi.fn(),
    mockIsSurveyVisibilityReady: vi.fn(),
    mockCaptureSurveyResponsePostHogEvent: vi.fn(),
    mockEnqueueResponseCompletedWorkflowRuns: vi.fn(),
    mockEnqueueWebhookDeliveryJob: vi.fn(),
    mockGetIntegrations: vi.fn(),
    mockGetFinishedResponseCountBySurveyId: vi.fn(),
    mockGetResponseCountBySurveyId: vi.fn(),
    mockHandleIntegrations: vi.fn(),
    mockLoggerError: vi.fn(),
    mockLoggerWarn: vi.fn(),
    mockHandleFeedbackSourcePipeline: vi.fn(),
    mockPrismaOrganizationFindFirst: vi.fn(),
    mockPrismaResponseFindFirst: vi.fn(),
    mockPrismaResponseFindUnique: vi.fn(),
    mockPrismaSurveyFindUnique: vi.fn(),
    mockPrismaSurveyUpdate: vi.fn(),
    mockPrismaUserFindMany: vi.fn(),
    mockPrismaWebhookFindMany: vi.fn(),
    mockQueueAuditEventWithoutRequest: vi.fn(),
    mockRecordResponseCreatedMeterEvent: vi.fn(),
    mockSendFollowUpsForResponse: vi.fn(),
    mockSendResponseFinishedEmail: vi.fn(),
    mockSendTelemetryEvents: vi.fn(),
  };
});

vi.mock("@formbricks/database", () => ({
  prisma: {
    organization: {
      findFirst: mockPrismaOrganizationFindFirst,
    },
    response: {
      findFirst: mockPrismaResponseFindFirst,
      findUnique: mockPrismaResponseFindUnique,
    },
    survey: {
      findUnique: mockPrismaSurveyFindUnique,
      update: mockPrismaSurveyUpdate,
    },
    webhook: {
      findMany: mockPrismaWebhookFindMany,
    },
    user: {
      findMany: mockPrismaUserFindMany,
    },
  },
}));

vi.mock("@formbricks/jobs", () => ({
  UnrecoverableError: class UnrecoverableError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "UnrecoverableError";
    }
  },
  enqueueWebhookDeliveryJob: mockEnqueueWebhookDeliveryJob,
}));

vi.mock(import("@/lib/constants"), async (importOriginal) => {
  const actual = await importOriginal();

  return {
    ...actual,
    get POSTHOG_KEY() {
      return posthog.key;
    },
    get IS_SMTP_CONFIGURED() {
      return smtp.configured;
    },
  };
});

vi.mock(import("./sink-metrics"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    measurePipelineSink: (sink, run, outcomeOf = () => "success") =>
      actual.measurePipelineSink(sink, run, (result) => {
        const outcome = outcomeOf(result);
        sinkOutcomes.set(sink, outcome);
        return outcome;
      }),
  };
});

vi.mock("./handle-integrations", () => ({
  handleIntegrations: mockHandleIntegrations,
}));

vi.mock("@/lib/telemetry/usage-update", () => ({
  sendTelemetryEvents: mockSendTelemetryEvents,
}));

vi.mock("@/lib/feedback-source/pipeline-handler", () => ({
  handleFeedbackSourcePipeline: mockHandleFeedbackSourcePipeline,
}));

vi.mock("@/lib/integration/service", () => ({
  getIntegrations: mockGetIntegrations,
}));

vi.mock("@/lib/response/service", () => ({
  getResponseCountBySurveyId: mockGetResponseCountBySurveyId,
}));

vi.mock("@/modules/survey/lib/response", () => ({
  getFinishedResponseCountBySurveyId: mockGetFinishedResponseCountBySurveyId,
}));

vi.mock("./posthog", () => ({
  captureSurveyResponsePostHogEvent: mockCaptureSurveyResponsePostHogEvent,
}));

vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEventWithoutRequest: mockQueueAuditEventWithoutRequest,
}));

vi.mock("@/modules/ee/billing/lib/metering", () => ({
  recordResponseCreatedMeterEvent: mockRecordResponseCreatedMeterEvent,
}));

vi.mock("@/modules/email", () => ({
  sendResponseFinishedEmail: mockSendResponseFinishedEmail,
  withPooledSmtpTransport: smtpPool.withPooledSmtpTransport,
}));

vi.mock("@/modules/survey/follow-ups/lib/follow-ups", () => ({
  sendFollowUpsForResponse: mockSendFollowUpsForResponse,
}));

vi.mock("@/modules/ee/workflows/lib/runner/enqueue-response-completed-runs", () => ({
  enqueueResponseCompletedWorkflowRuns: mockEnqueueResponseCompletedWorkflowRuns,
}));

vi.mock("@/modules/ee/workflows/lib/runner/dispatch", () => ({
  dispatchWorkflowRunViaJobs: vi.fn(),
}));

vi.mock("@/lib/authorization/user-list", () => ({ filterAuthorizedUserIds: mockFilterAuthorizedUserIds }));
vi.mock("@/lib/authzed/scope-readiness", () => ({ isSurveyVisibilityReady: mockIsSurveyVisibilityReady }));

vi.mock("@formbricks/logger", () => ({
  logger: {
    debug: vi.fn(),
    error: mockLoggerError,
    info: vi.fn(),
    warn: mockLoggerWarn,
  },
}));

const baseData: TResponsePipelineJobData = {
  workspaceId: "workspace_123",
  event: "responseCreated",
  response: {
    contact: null,
    contactAttributes: null,
    createdAt: new Date("2026-04-08T10:00:00.000Z"),
    data: { answer: "yes" },
    displayId: null,
    endingId: null,
    finished: true,
    id: "response_123",
    language: null,
    meta: {},
    singleUseId: null,
    surveyId: "survey_123",
    tags: [],
    updatedAt: new Date("2026-04-08T10:00:00.000Z"),
    variables: {},
  },
  surveyId: "survey_123",
};

const baseContext = {
  attempt: 1,
  jobId: "job_123",
  jobName: "response-pipeline.process",
  maxAttempts: 3,
  queueName: "background-jobs",
};

const finalAttemptContext = {
  ...baseContext,
  attempt: baseContext.maxAttempts,
};

const organization = {
  billing: {
    stripeCustomerId: "cus_123",
  },
  displayTimeZone: null,
  id: "org_123",
};

const teamEmailLogo = { logoUrl: "https://cdn.example.com/kit-logo.png", hideLogo: false };

const survey = {
  visibility: "workspace",
  visibilityVersion: 0,
  visibilityProjectedVersion: 0,
  blocks: [],
  autoComplete: null,
  createdAt: new Date("2026-04-01T10:00:00.000Z"),
  followUps: [],
  hiddenFields: {
    fieldIds: [],
  },
  id: "survey_123",
  languages: [],
  name: "Test survey",
  status: "inProgress",
  type: "app",
  updatedAt: new Date("2026-04-01T10:00:00.000Z"),
  variables: [],
  workspaceId: "workspace_123",
};

const webhookRow = { id: "webhook_123" };

const expectedWebhookMessageId = (jobId: string, webhookId: string, event: string): string =>
  createHash("sha256").update(`${jobId}:${webhookId}:${event}`).digest("hex");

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
    smtp.configured = true;
    sinkOutcomes.clear();
  });

  describe("Feedback Records and the response's current outcome (ENG-6785)", () => {
    const finished = { ...baseData, event: "responseFinished" as const };

    test("publishes a finished response whose outcome is empty", async () => {
      await processResponsePipelineJob(finished, baseContext);

      expect(mockHandleFeedbackSourcePipeline).toHaveBeenCalledTimes(1);
      expect(mockPrismaResponseFindUnique).toHaveBeenCalledWith({
        where: { id: "response_123" },
        select: { outcome: true },
      });
    });

    // The job carries the copy taken when the response was a partial: marked Low quality afterwards, then
    // finished by the respondent, the copy still says "no outcome". The database is the truth.
    test("publishes nothing for a response marked Low quality after the job's copy was taken", async () => {
      mockPrismaResponseFindUnique.mockResolvedValue({ outcome: "lowQuality" });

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

    test("an unreadable outcome publishes nothing, logs, and does not fail the job", async () => {
      mockPrismaResponseFindUnique.mockRejectedValue(new Error("db blip"));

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
      expect.objectContaining({ err: expect.any(Error) }),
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
