import { vi } from "vitest";
import type { TWorkflowRunJobData } from "@formbricks/jobs";
import type { TWorkflowRunData, TWorkflowRunStatus } from "@formbricks/workflows";

type TRunWrite = {
  status?: TWorkflowRunStatus;
  data?: TWorkflowRunData;
  finishedAt?: Date;
  error?: string;
};

const {
  mockSendEmail,
  mockBuildHtml,
  mockLoggerError,
  mockLoggerInfo,
  mockLoggerWarn,
  mockWorkflowRunFindFirst,
  mockWorkflowRunUpdateMany,
  mockWorkflowRunLogCreate,
  mockWorkflowRunLogUpdate,
  mockWorkflowRunLogUpdateMany,
  mockWorkflowRunLogFindFirst,
  mockGetResponse,
  mockGetSurvey,
  mockGetOrganizationByWorkspaceId,
  mockGetWorkspaceMemberEmails,
  mockCapturePostHogEvent,
  mockAdmitWorkflowRun,
  mockAdmitHttpRequestDelivery,
  mockCheckBeforeWorkflowStep,
  mockRecordWorkflowRunFinished,
  mockRecordWorkflowStepFailure,
} = vi.hoisted(() => ({
  mockRecordWorkflowRunFinished: vi.fn(),
  mockRecordWorkflowStepFailure: vi.fn(),
  mockAdmitWorkflowRun: vi.fn(),
  mockAdmitHttpRequestDelivery: vi.fn(),
  mockCheckBeforeWorkflowStep: vi.fn(),
  mockSendEmail: vi.fn(),
  mockBuildHtml: vi.fn(),
  mockLoggerError: vi.fn(),
  mockLoggerInfo: vi.fn(),
  mockLoggerWarn: vi.fn(),
  mockWorkflowRunFindFirst: vi.fn(),
  mockWorkflowRunUpdateMany: vi.fn<(args: { data: TRunWrite }) => Promise<{ count: number }>>(),
  mockWorkflowRunLogCreate: vi.fn(),
  mockWorkflowRunLogUpdate: vi.fn(),
  mockWorkflowRunLogUpdateMany: vi.fn(),
  mockWorkflowRunLogFindFirst: vi.fn(),
  mockGetResponse: vi.fn(),
  mockGetSurvey: vi.fn(),
  mockGetOrganizationByWorkspaceId: vi.fn(),
  mockGetWorkspaceMemberEmails: vi.fn(),
  mockCapturePostHogEvent: vi.fn(),
}));

// The cap per organization and the checks before each step read Postgres; their rows are proven in
// run-admission.integration.test.ts and the worker test. Here they say what the run may do.
vi.mock("../run-admission", () => ({
  admitWorkflowRun: mockAdmitWorkflowRun,
  admitHttpRequestDelivery: mockAdmitHttpRequestDelivery,
}));
// The attributes each metric records are proven in run-metrics.test.ts; here, which run is counted.
vi.mock("../run-metrics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../run-metrics")>()),
  recordWorkflowRunFinished: mockRecordWorkflowRunFinished,
  recordWorkflowStepFailure: mockRecordWorkflowStepFailure,
}));
vi.mock("../run-step-gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../run-step-gate")>()),
  checkBeforeWorkflowStep: mockCheckBeforeWorkflowStep,
}));

// Each Send email step's kit is read from Postgres (send-email-styles.test.ts covers the fallback); here
// every step gets one resolved style.
const runBrandKit = vi.hoisted(() => ({ id: "clkitretail0000000000001", name: "Retail Banking" }));
const runEmailStyle = vi.hoisted(() => ({
  brandColor: "#0f766e",
  brandTextColor: "#ffffff",
  cardBackgroundColor: "#ffffff",
  cardTextColor: "#0f172a",
  canvasBackgroundColor: "#e2e8f0",
  canvasTextColor: "#334155",
  logoUrl: "https://cdn.example.com/kit-logo.png",
  footerHtml: null,
  showFormbricksBranding: true,
}));
vi.mock("../send-email-styles", () => ({
  loadSendEmailStyles: vi.fn(
    ({ definition }: { definition: { nodes: { id: string; actionType?: string }[] } }) =>
      Promise.resolve(
        new Map(
          definition.nodes
            .filter((node) => node.actionType === "send_email")
            .map((node) => [node.id, { style: runEmailStyle, brandKit: runBrandKit }])
        )
      )
  ),
}));

// Survey visibility (ENG-3282) is not enforced here: the readiness marker is off, not read from a database.
vi.mock("@/lib/authzed/scope-readiness", () => ({
  isSurveyVisibilityReady: vi.fn(() => Promise.resolve(false)),
}));

// The run's starting data asks whether contacts are licensed (`response.contactId`). Left real, that reaches
// the licence fetch, whose instance lookup hits this file's partial Prisma mock after a test has finished
// and fails the whole suite with an unhandled rejection.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(true)),
}));
// The live effects enqueue "Don't wait" HTTP calls (ENG-7179); no test here reaches the queue.
vi.mock("@formbricks/jobs", () => ({
  enqueueWorkflowHttpRequestDeliveryJob: vi.fn(),
  putJobBackFirst: () => ({ putBack: "front" }),
  putJobBackLater: (delayMs: number) => ({ putBack: "later", delayMs }),
}));
export const writtenStatuses = () => mockWorkflowRunUpdateMany.mock.calls.map(([args]) => args.data.status);
export const lastRunWrite = () => {
  const [write] = mockWorkflowRunUpdateMany.mock.lastCall ?? [];
  if (!write) throw new Error("Expected a workflow run update");
  return write;
};

vi.mock("@formbricks/database", () => ({
  prisma: {
    workflowRun: {
      findFirst: mockWorkflowRunFindFirst,
      updateMany: mockWorkflowRunUpdateMany,
    },
    workflowRunLog: {
      create: mockWorkflowRunLogCreate,
      update: mockWorkflowRunLogUpdate,
      updateMany: mockWorkflowRunLogUpdateMany,
      findFirst: mockWorkflowRunLogFindFirst,
    },
    // Better Auth 1.7's oauthProvider plugin seeds resources at boot (ENG-2343); this module's import
    // graph reaches auth.ts, and a boot-time seed against a model this mock doesn't declare throws an
    // unhandled BetterAuthError.
    oauthResource: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockImplementation((args: { data: unknown }) => Promise.resolve(args.data)),
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
      update: vi.fn().mockImplementation((args: { data: unknown }) => Promise.resolve(args.data)),
      upsert: vi.fn().mockImplementation((args: { create: unknown }) => Promise.resolve(args.create)),
    },
  },
}));

// Prisma's known-request-error shape the claim path checks for a P2002 unique-constraint conflict.
vi.mock("@formbricks/database/prisma", () => ({
  // The workflow runner's merged import graph reaches the AuthZed projectors, which map these
  // Prisma enums to relation names at module scope. Values mirror the Prisma schema.
  ApiKeyPermission: { manage: "manage", read: "read", write: "write" },
  OrganizationRole: { billing: "billing", manager: "manager", member: "member", owner: "owner" },
  TeamUserRole: { admin: "admin", contributor: "contributor" },
  WorkspaceTeamPermission: { manage: "manage", read: "read", readWrite: "readWrite" },
  Prisma: {
    PrismaClientKnownRequestError: class PrismaClientKnownRequestError extends Error {
      code: string;
      constructor(message: string, { code }: { code: string }) {
        super(message);
        this.code = code;
      }
    },
  },
}));

vi.mock("@formbricks/database/types/error", () => ({
  PrismaErrorType: { UniqueConstraintViolation: "P2002" },
}));

vi.mock("@/modules/email", () => ({
  sendEmail: mockSendEmail,
}));

// Keep the real recipient resolution (pure zod) so `to`-resolution is exercised end-to-end;
// only the HTML builder (i18n + render) is stubbed.
vi.mock("@/modules/email/lib/survey-response-email", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/email/lib/survey-response-email")>();
  return { ...actual, buildSurveyResponseEmailHtml: mockBuildHtml };
});

vi.mock("@/lib/response/service", () => ({
  getResponse: mockGetResponse,
}));

vi.mock("@/lib/survey/service", () => ({
  getSurvey: mockGetSurvey,
}));

vi.mock("@/modules/email/lib/email-actor", () => ({
  resolveEmailActorUserId: vi.fn((ownerUserId: string | null) => Promise.resolve(ownerUserId ?? "org-owner")),
}));

vi.mock("@/lib/organization/service", () => ({
  getOrganizationByWorkspaceId: mockGetOrganizationByWorkspaceId,
}));

vi.mock("@/lib/workspace/service", () => ({
  getWorkspaceMemberEmails: mockGetWorkspaceMemberEmails,
}));

vi.mock("@/lib/posthog", () => ({
  capturePostHogEvent: mockCapturePostHogEvent,
}));

vi.mock("@/lib/getPublicUrl", () => ({ getPublicDomain: () => "https://surveys.example.com" }));

vi.mock("@formbricks/logger", () => {
  const mockLogger = {
    debug: vi.fn(),
    error: mockLoggerError,
    info: mockLoggerInfo,
    warn: mockLoggerWarn,
    // Better Auth 1.7 (ENG-2343) warns during init() — via our betterAuthLogger, which calls
    // logger.withContext(...) — for the oauthAuthServerConfig discovery warning silenceWarnings used
    // to suppress. Mirror the real logger's child-logger shape so that doesn't crash as unhandled.
    withContext: vi.fn(() => mockLogger),
  };
  return { logger: mockLogger };
});

export const triggerPayload = {
  type: "response.completed" as const,
  workspaceId: "cm9zr4wsp000508l8y6nh9r2v",
  surveyId: "cm9zr4mps000008l8btfy1vtz",
  responseId: "cm9zr4rsp000708l8bqccpfrx",
  endingCardId: "cm9zr4q7i000108l84gozfggr",
  data: { response: { email: "jane@example.com", score: 9 } },
  triggeredAt: "2026-06-09T12:01:00.000Z",
};

// `to` is a question/hidden-field id resolved against the response (Follow-Ups parity).
export const makeDefinition = (to = "email", overrides: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  entryNodeId: "trigger",
  trigger: {
    id: "trigger",
    type: "trigger",
    triggerType: "response.completed",
    config: { surveyId: "cm9zr4mps000008l8btfy1vtz", endingCardIds: [] },
  },
  nodes: [
    {
      id: "send-email",
      type: "action",
      actionType: "send_email",
      label: "Send thank you email",
      config: {
        to,
        from: "noreply@example.com",
        replyTo: ["support@example.com"],
        subject: "Thanks for your response",
        body: "<p>Hi #recall:name/fallback:there#</p>",
        attachResponseData: true,
        includeVariables: true,
        includeHiddenFields: true,
        ...overrides,
      },
    },
  ],
  edges: [{ id: "trigger-send-email", source: "trigger", target: "send-email" }],
});

export const executableDefinition = makeDefinition();

export const baseRun = {
  id: "cm9zr4run000908l8q9b9d3pm",
  status: "queued",
  attempt: 0,
  triggerType: "response.completed",
  triggerPayload,
  workflowVersion: { definition: executableDefinition },
  workflow: { definition: executableDefinition, createdBy: "creator-1" },
};

export const mockResponse = {
  id: "cm9zr4rsp000708l8bqccpfrx",
  surveyId: "cm9zr4mps000008l8btfy1vtz",
  data: { email: "jane@example.com", name: "Jane" },
  variables: {},
  language: "en-US",
};

export const mockSurvey = {
  visibility: "workspace",
  visibilityVersion: 0,
  visibilityProjectedVersion: 0,
  id: "cm9zr4mps000008l8btfy1vtz",
  workspaceId: "cm9zr4wsp000508l8y6nh9r2v",
  blocks: [],
  languages: [],
};

export const data: TWorkflowRunJobData = {
  workflowRunId: "cm9zr4run000908l8q9b9d3pm",
  workflowId: "cm9zr4wfl000008l8q9b9d3pm",
  workspaceId: "cm9zr4wsp000508l8y6nh9r2v",
};

export const baseContext = {
  attempt: 1,
  jobId: "job_123",
  jobName: "workflow-run.process",
  maxAttempts: 3,
  queueName: "background-jobs",
};

export const finalAttemptContext = { ...baseContext, attempt: baseContext.maxAttempts };

// A single-attempt context — the real prod queue config (attempts: 1), where attempt 1 IS the final one.
export const singleAttemptContext = { ...baseContext, attempt: 1, maxAttempts: 1 };

// A persisted WorkflowRunLog row for `(runId, "send-email")` in a given state, as findFirst returns it.
export const existingStepLog = (status: string, overrides: Record<string, unknown> = {}) => ({
  stepId: "send-email",
  stepType: "send_email",
  status,
  input: { to: "email", subject: "Thanks for your response" },
  output: status === "succeeded" ? { provider: "smtp", messageId: "<deadbeef@example.com>" } : {},
  error: null,
  startedAt: new Date("2026-06-09T12:01:00.000Z"),
  finishedAt: status === "succeeded" ? new Date("2026-06-09T12:01:01.000Z") : null,
  ...overrides,
});

/** Every run is admitted and every step may start unless a test says otherwise. */
export const resetRunQueueMocks = () => {
  mockAdmitWorkflowRun.mockImplementation(({ now }: { now: Date }) =>
    Promise.resolve({
      kind: "admitted",
      startedAt: now,
    })
  );
  mockAdmitHttpRequestDelivery.mockResolvedValue({ kind: "admitted" });
  mockCheckBeforeWorkflowStep.mockResolvedValue("go");
};

export const resetProcessWorkflowRunJobMocks = () => {
  vi.clearAllMocks();
  resetRunQueueMocks();
  mockWorkflowRunFindFirst.mockResolvedValue(baseRun);
  mockWorkflowRunUpdateMany.mockResolvedValue({ count: 1 });
  // No prior step log by default → the step gets claimed via create({status:"running"}) then sent.
  mockWorkflowRunLogFindFirst.mockResolvedValue(null);
  mockWorkflowRunLogCreate.mockResolvedValue(undefined);
  mockWorkflowRunLogUpdate.mockResolvedValue(undefined);
  mockWorkflowRunLogUpdateMany.mockResolvedValue({ count: 1 });
  mockSendEmail.mockResolvedValue(true);
  mockBuildHtml.mockResolvedValue("<html>branded</html>");
  mockGetResponse.mockResolvedValue(mockResponse);
  mockGetSurvey.mockResolvedValue(mockSurvey);
  mockGetOrganizationByWorkspaceId.mockResolvedValue({ id: "org1", whitelabel: { logoUrl: "logo.png" } });
  // Recipient allowlist (ENG-2029): the literal addresses the send tests target are org members.
  mockGetWorkspaceMemberEmails.mockResolvedValue(new Set(["teammate@example.com", "jane@example.com"]));
};

export {
  mockAdmitWorkflowRun,
  mockBuildHtml,
  mockCapturePostHogEvent,
  mockCheckBeforeWorkflowStep,
  mockGetOrganizationByWorkspaceId,
  mockGetResponse,
  mockGetSurvey,
  mockGetWorkspaceMemberEmails,
  mockLoggerError,
  mockLoggerInfo,
  mockLoggerWarn,
  mockRecordWorkflowRunFinished,
  mockRecordWorkflowStepFailure,
  mockSendEmail,
  mockWorkflowRunFindFirst,
  mockWorkflowRunLogCreate,
  mockWorkflowRunLogFindFirst,
  mockWorkflowRunLogUpdate,
  mockWorkflowRunLogUpdateMany,
  mockWorkflowRunUpdateMany,
  runBrandKit,
  runEmailStyle,
};
