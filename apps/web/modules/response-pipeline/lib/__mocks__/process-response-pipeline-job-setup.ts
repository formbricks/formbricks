import { createHash } from "node:crypto";
import { vi } from "vitest";
import { type TResponsePipelineJobData } from "@formbricks/jobs";

const online = vi.hoisted(() => ({ enabled: true, deliver: vi.fn(async () => {}) }));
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
vi.mock("../posthog-response-count", () => ({ countSurveyResponseForPostHog: posthog.count }));
vi.mock("@/lib/upgrade/compatibility", () => ({
  isNewReleaseWorkEnabled: () => Promise.resolve(online.enabled),
}));
vi.mock("../process-webhook-delivery-job", () => ({ processWebhookDeliveryJob: online.deliver }));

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
  mockDrainAfterCommit,
  mockEnqueueResponseOutcomeCleanups,
  mockPrismaMappingFindFirst,
  mockGetResponseSnapshotForPipeline,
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
    mockDrainAfterCommit: vi.fn(),
    mockEnqueueResponseOutcomeCleanups: vi.fn(),
    mockPrismaMappingFindFirst: vi.fn(),
    mockGetResponseSnapshotForPipeline: vi.fn(),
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
    $transaction: (run: (tx: string) => unknown) => run("tx"),
    feedbackSourceFormbricksMapping: { findFirst: mockPrismaMappingFindFirst },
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

vi.mock(import("../sink-metrics"), async (importOriginal) => {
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

vi.mock("../handle-integrations", () => ({
  handleIntegrations: mockHandleIntegrations,
}));

vi.mock("@/lib/telemetry/usage-update", () => ({
  sendTelemetryEvents: mockSendTelemetryEvents,
}));

vi.mock("@/lib/feedback-source/pipeline-handler", () => ({
  handleFeedbackSourcePipeline: mockHandleFeedbackSourcePipeline,
}));

vi.mock("@/modules/deletion-cleanup/lib/drain-after-commit", () => ({
  drainAfterCommit: mockDrainAfterCommit,
}));

vi.mock("@/modules/deletion-cleanup/lib/enqueue", () => ({
  enqueueResponseOutcomeCleanups: mockEnqueueResponseOutcomeCleanups,
}));

vi.mock("@/lib/integration/service", () => ({
  getIntegrations: mockGetIntegrations,
}));

vi.mock("@/lib/response/service", () => ({
  getResponseCountBySurveyId: mockGetResponseCountBySurveyId,
  getResponseSnapshotForPipeline: mockGetResponseSnapshotForPipeline,
}));

vi.mock("@/modules/survey/lib/response", () => ({
  getFinishedResponseCountBySurveyId: mockGetFinishedResponseCountBySurveyId,
}));

vi.mock("../posthog", () => ({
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

export const baseData: TResponsePipelineJobData = {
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

export const baseContext = {
  attempt: 1,
  jobId: "job_123",
  jobName: "response-pipeline.process",
  maxAttempts: 3,
  queueName: "background-jobs",
};

export const finalAttemptContext = {
  ...baseContext,
  attempt: baseContext.maxAttempts,
};

export const organization = {
  billing: {
    stripeCustomerId: "cus_123",
  },
  displayTimeZone: null,
  id: "org_123",
};

export const survey = {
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

export const webhookRow = { id: "webhook_123" };

export const expectedWebhookMessageId = (jobId: string, webhookId: string, event: string): string =>
  createHash("sha256").update(`${jobId}:${webhookId}:${event}`).digest("hex");

export const resetProcessResponsePipelineJobMocks = () => {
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
  mockEnqueueResponseOutcomeCleanups.mockResolvedValue({ drainNowIds: ["cleanup_123"] });
  mockGetResponseSnapshotForPipeline.mockResolvedValue(baseData.response);
  mockPrismaResponseFindUnique.mockResolvedValue(null);
  mockPrismaResponseFindFirst.mockResolvedValue({ id: "response_123" });
  mockHandleFeedbackSourcePipeline.mockResolvedValue(undefined);
};

export {
  mockCaptureSurveyResponsePostHogEvent,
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
  mockDrainAfterCommit,
  mockEnqueueResponseOutcomeCleanups,
  mockPrismaMappingFindFirst,
  mockGetResponseSnapshotForPipeline,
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
  posthog,
  sinkOutcomes,
  smtp,
  smtpPool,
};
