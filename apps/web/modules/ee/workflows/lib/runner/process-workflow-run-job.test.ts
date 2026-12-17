import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import type { TWorkflowRunJobData } from "@formbricks/jobs";
import { TooManyRequestsError } from "@formbricks/types/errors";
import type { WorkflowHttpCallResult } from "../http-request/send-http-request";
import { createWorkflowHttpRequestDeliveryJobHandler } from "./deliver-http-request-job";
import type { WorkflowRunEffects } from "./effects";
import { createWorkflowRunJobHandler, processWorkflowRunJob } from "./process-workflow-run-job";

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
  mockWorkflowRunUpdateMany: vi.fn(),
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
vi.mock("./run-admission", () => ({
  admitWorkflowRun: mockAdmitWorkflowRun,
  admitHttpRequestDelivery: mockAdmitHttpRequestDelivery,
}));
// The attributes each metric records are proven in run-metrics.test.ts; here, which run is counted.
vi.mock("./run-metrics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./run-metrics")>()),
  recordWorkflowRunFinished: mockRecordWorkflowRunFinished,
  recordWorkflowStepFailure: mockRecordWorkflowStepFailure,
}));
vi.mock("./run-step-gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./run-step-gate")>()),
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
vi.mock("./send-email-styles", () => ({
  loadSendEmailStyles: vi.fn(
    async ({ definition }: { definition: { nodes: { id: string; actionType?: string }[] } }) =>
      new Map(
        definition.nodes
          .filter((node) => node.actionType === "send_email")
          .map((node) => [node.id, { style: runEmailStyle, brandKit: runBrandKit }])
      )
  ),
}));

// Survey visibility (ENG-3282) is not enforced here: the readiness marker is off, not read from a database.
vi.mock("@/lib/authzed/scope-readiness", () => ({ isSurveyVisibilityReady: vi.fn(async () => false) }));

// The run's starting data asks whether contacts are licensed (`response.contactId`). Left real, that reaches
// the licence fetch, whose instance lookup hits this file's partial Prisma mock after a test has finished
// and fails the whole suite with an unhandled rejection.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(async () => true),
}));
// The live effects enqueue "Don't wait" HTTP calls (ENG-7179); no test here reaches the queue.
vi.mock("@formbricks/jobs", () => ({
  enqueueWorkflowHttpRequestDeliveryJob: vi.fn(),
  putJobBackFirst: () => ({ putBack: "front" }),
  putJobBackLater: (delayMs: number) => ({ putBack: "later", delayMs }),
}));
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
  resolveEmailActorUserId: vi.fn(async (ownerUserId: string | null) => ownerUserId ?? "org-owner"),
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

const triggerPayload = {
  type: "response.completed" as const,
  workspaceId: "cm9zr4wsp000508l8y6nh9r2v",
  surveyId: "cm9zr4mps000008l8btfy1vtz",
  responseId: "cm9zr4rsp000708l8bqccpfrx",
  endingCardId: "cm9zr4q7i000108l84gozfggr",
  data: { response: { email: "jane@example.com", score: 9 } },
  triggeredAt: "2026-06-09T12:01:00.000Z",
};

// `to` is a question/hidden-field id resolved against the response (Follow-Ups parity).
const makeDefinition = (to = "email", overrides: Record<string, unknown> = {}) => ({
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

const executableDefinition = makeDefinition();

const baseRun = {
  id: "cm9zr4run000908l8q9b9d3pm",
  status: "queued",
  attempt: 0,
  triggerType: "response.completed",
  triggerPayload,
  workflowVersion: { definition: executableDefinition },
  workflow: { definition: executableDefinition, createdBy: "creator-1" },
};

const mockResponse = {
  id: "cm9zr4rsp000708l8bqccpfrx",
  surveyId: "cm9zr4mps000008l8btfy1vtz",
  data: { email: "jane@example.com", name: "Jane" },
  variables: {},
  language: "en-US",
};

const mockSurvey = {
  visibility: "workspace",
  visibilityVersion: 0,
  visibilityProjectedVersion: 0,
  id: "cm9zr4mps000008l8btfy1vtz",
  workspaceId: "cm9zr4wsp000508l8y6nh9r2v",
  blocks: [],
  languages: [],
};

const data: TWorkflowRunJobData = {
  workflowRunId: "cm9zr4run000908l8q9b9d3pm",
  workflowId: "cm9zr4wfl000008l8q9b9d3pm",
  workspaceId: "cm9zr4wsp000508l8y6nh9r2v",
};

const baseContext = {
  attempt: 1,
  jobId: "job_123",
  jobName: "workflow-run.process",
  maxAttempts: 3,
  queueName: "background-jobs",
};

const finalAttemptContext = { ...baseContext, attempt: baseContext.maxAttempts };

// A single-attempt context — the real prod queue config (attempts: 1), where attempt 1 IS the final one.
const singleAttemptContext = { ...baseContext, attempt: 1, maxAttempts: 1 };

const makeP2002 = (): Error =>
  new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "test",
  });

// A persisted WorkflowRunLog row for `(runId, "send-email")` in a given state, as findFirst returns it.
const existingStepLog = (status: string, overrides: Record<string, unknown> = {}) => ({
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
const resetRunQueueMocks = () => {
  mockAdmitWorkflowRun.mockImplementation(async ({ now }: { now: Date }) => ({
    kind: "admitted",
    startedAt: now,
  }));
  mockAdmitHttpRequestDelivery.mockResolvedValue({ kind: "admitted" });
  mockCheckBeforeWorkflowStep.mockResolvedValue("go");
};

describe("processWorkflowRunJob", () => {
  beforeEach(() => {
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
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  test("loads the run scoped to the job's workspace", async () => {
    await processWorkflowRunJob(data, baseContext);

    expect(mockWorkflowRunFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: data.workflowRunId, workspaceId: data.workspaceId },
      })
    );
  });

  test("executes a send_email run end-to-end (Follow-Ups parity) and completes it", async () => {
    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    // Survey + response + org loaded once for the run.
    // With the survey invite it came from, which a run reads as `response.inviteId` (ADR 0089).
    expect(mockGetResponse).toHaveBeenCalledWith(triggerPayload.responseId, { withInviteId: true });
    expect(mockGetSurvey).toHaveBeenCalledWith(triggerPayload.surveyId);
    expect(mockGetOrganizationByWorkspaceId).toHaveBeenCalledWith(data.workspaceId);

    // Branded HTML built from the recall body + gating flags, in the step's brand kit (ADR 0097).
    expect(mockBuildHtml).toHaveBeenCalledWith(
      expect.objectContaining({
        body: "<p>Hi #recall:name/fallback:there#</p>",
        survey: mockSurvey,
        response: mockResponse,
        attachResponseData: true,
        includeVariables: true,
        includeHiddenFields: true,
        emailStyle: runEmailStyle,
        locale: "en-US",
      })
    );
    expect(mockBuildHtml.mock.calls[0][0]).not.toHaveProperty("logoUrl");

    // HTML-only send (no `text`), resolved recipient, sanitized subject, stable Message-ID.
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    const sendArgs = mockSendEmail.mock.calls[0][0];
    expect(sendArgs.emailType).toBe("workflow_email");
    expect(sendArgs).toMatchObject({
      to: "jane@example.com",
      replyTo: "support@example.com",
      subject: "Thanks for your response",
      html: "<html>branded</html>",
      auditContext: {
        trigger: "workflow",
        organizationId: "org1",
        surveyId: mockSurvey.id,
        responseId: mockResponse.id,
        workflowRunId: data.workflowRunId,
        workflowId: data.workflowId,
        configuredByUserId: "creator-1",
      },
    });
    // No `from` — the deployment MAIL_FROM default applies (Follow-Ups parity).
    expect(sendArgs.from).toBeUndefined();
    expect(sendArgs.text).toBeUndefined();
    expect(sendArgs.messageId).toMatch(/^<.+@example\.com>$/);

    // Claim-before-send: the step row is created `running` first, then updated to `succeeded` on the
    // same row (never a second create).
    expect(mockWorkflowRunLogCreate).toHaveBeenCalledTimes(1);
    expect(mockWorkflowRunLogCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ runId: baseRun.id, stepId: "send-email", status: "running" }),
      })
    );
    expect(mockWorkflowRunLogUpdate).toHaveBeenCalledTimes(1);
    expect(mockWorkflowRunLogUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { runId_stepId: { runId: baseRun.id, stepId: "send-email" } },
        data: expect.objectContaining({
          status: "succeeded",
          output: {
            provider: "smtp",
            messageId: sendArgs.messageId,
            recipient: "jane@example.com",
            brandKit: runBrandKit,
          },
        }),
      })
    );

    const completion = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(completion.data.status).toBe("completed");
    expect(completion.data.data.steps[0]).toMatchObject({
      stepId: "send-email",
      stepType: "send_email",
      status: "succeeded",
      output: { provider: "smtp", messageId: sendArgs.messageId },
    });
  });

  test("resolves a literal-email `to` directly", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("teammate@example.com") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("teammate@example.com") },
    });

    await processWorkflowRunJob(data, baseContext);

    // Rate-limited by the organization and the workflow's creator. The author chose the address, so
    // there is no per-recipient cap (ENG-3823).
    expect(mockSendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "teammate@example.com",
        rateLimit: { organizationId: "org1", actorUserId: "creator-1", externalRecipient: false },
      })
    );
  });

  test("does not send to a literal recipient outside the workspace allowlist (ENG-2029)", async () => {
    // A literal external recipient with no workspace access: the step fails and no email is sent,
    // even though the address resolves fine — the send-time backstop to the enable-time check.
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set(["teammate@example.com"]));
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("attacker@external-evil.example") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("attacker@external-evil.example") },
    });

    await processWorkflowRunJob(data, finalAttemptContext);

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "failed",
          error: expect.stringContaining("cannot access this workspace"),
        }),
      })
    );
  });

  test("stops sending to a member whose team lost access to this workspace (ENG-2186)", async () => {
    // The workflow was enabled while the recipient still had access; the allowlist is workspace-
    // scoped, so once their team is unlinked from the workspace the live run must stop delivering
    // this workspace's response data to them — even though they are still in the organization.
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set(["still-has-access@example.com"]));
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("revoked-member@example.com") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("revoked-member@example.com") },
    });

    await processWorkflowRunJob(data, finalAttemptContext);

    expect(mockGetWorkspaceMemberEmails).toHaveBeenCalledWith(data.workspaceId);
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "failed",
          error: expect.stringContaining("cannot access this workspace"),
        }),
      })
    );
  });

  test("matches a literal recipient against the allowlist case-insensitively (ENG-2029)", async () => {
    // The member allowlist is lowercased; a mixed-case literal `to` must still match and send.
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set(["teammate@example.com"]));
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("Teammate@Example.com") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("Teammate@Example.com") },
    });

    await processWorkflowRunJob(data, baseContext);

    expect(mockSendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "Teammate@Example.com" }));
  });

  test("fails closed for a literal recipient when the workspace resolves to nobody (ENG-2029)", async () => {
    // Empty allowlist → a literal recipient is rejected rather than sent unchecked.
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set());
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("teammate@example.com") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("teammate@example.com") },
    });

    await processWorkflowRunJob(data, finalAttemptContext);

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "failed",
          error: expect.stringContaining("cannot access this workspace"),
        }),
      })
    );
  });

  // A workflow created with an API key has no creator; its organization's owner is charged instead.
  test("charges the organization's owner for a workflow without a creator", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("contact") },
      workflow: { createdBy: null, definition: makeDefinition("contact") },
    });
    mockGetResponse.mockResolvedValue({
      ...mockResponse,
      data: { contact: ["Jane", "Doe", "jane@example.com", "+1"] },
    });

    await processWorkflowRunJob(data, baseContext);

    expect(mockSendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ rateLimit: expect.objectContaining({ actorUserId: "org-owner" }) })
    );
  });

  // With no organization there is no owner to fall back to and no organization to count against, so the
  // email reaches the limiter without one, which refuses it rather than skipping its caps.
  test("passes no organization and the creator unchanged when the workspace has no organization", async () => {
    mockGetOrganizationByWorkspaceId.mockResolvedValue(null);
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("contact") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("contact") },
    });
    mockGetResponse.mockResolvedValue({
      ...mockResponse,
      data: { contact: ["Jane", "Doe", "jane@example.com", "+1"] },
    });

    await processWorkflowRunJob(data, baseContext);

    expect(mockSendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        rateLimit: { organizationId: undefined, actorUserId: "creator-1", externalRecipient: true },
      })
    );
  });

  test("still sends to a respondent-field recipient even when it is outside the member allowlist", async () => {
    // A field-resolved recipient is the respondent's own address, always allowed regardless of the
    // workspace allowlist — only literal addresses are gated.
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set());
    mockGetResponse.mockResolvedValue({
      ...mockResponse,
      data: { contact: ["Jane", "Doe", "jane@example.com", "+1"] },
    });
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("contact") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("contact") },
    });

    await processWorkflowRunJob(data, baseContext);

    // A respondent typed this address in, so it is also capped per recipient (ENG-3823).
    expect(mockSendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "jane@example.com",
        rateLimit: { organizationId: "org1", actorUserId: "creator-1", externalRecipient: true },
      })
    );
  });

  test("does not query the member allowlist when no step has a literal recipient", async () => {
    // The allowlist only gates literal addresses, so the common respondent-field run must not pay an
    // unbounded membership query on every completed response.
    mockGetResponse.mockResolvedValue({
      ...mockResponse,
      data: { contact: ["Jane", "Doe", "jane@example.com", "+1"] },
    });
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("contact") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("contact") },
    });

    await processWorkflowRunJob(data, baseContext);

    expect(mockGetWorkspaceMemberEmails).not.toHaveBeenCalled();
    expect(mockSendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "jane@example.com" }));
  });

  test("queries the member allowlist once when a step has a literal recipient", async () => {
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set(["teammate@example.com"]));
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("teammate@example.com") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("teammate@example.com") },
    });

    await processWorkflowRunJob(data, baseContext);

    expect(mockGetWorkspaceMemberEmails).toHaveBeenCalledTimes(1);
    expect(mockSendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "teammate@example.com" }));
  });

  test("resolves a contact-info array `to` using index [2]", async () => {
    mockGetResponse.mockResolvedValue({
      ...mockResponse,
      data: { contact: ["Jane", "Doe", "jane@example.com", "+1"] },
    });
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("contact") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("contact") },
    });

    await processWorkflowRunJob(data, baseContext);

    expect(mockSendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "jane@example.com" }));
  });

  test("fails the step (no send) when the recipient cannot be resolved (final attempt → failed)", async () => {
    mockGetResponse.mockResolvedValue({ ...mockResponse, data: { name: "Jane" } });

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockBuildHtml).not.toHaveBeenCalled();
    const failure = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(failure.data.status).toBe("failed");
    expect(failure.data.data.steps[0]).toMatchObject({ status: "failed" });
  });

  test("claims a WorkflowRunLog row per executed step (running → succeeded, no duplicate create)", async () => {
    await processWorkflowRunJob(data, baseContext);

    // Exactly one row claimed (create running) and one terminal update — never two creates for a step.
    expect(mockWorkflowRunLogCreate).toHaveBeenCalledTimes(1);
    expect(mockWorkflowRunLogCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          runId: baseRun.id,
          sequence: 1,
          stepId: "send-email",
          stepType: "send_email",
          status: "running",
        }),
      })
    );
    expect(mockWorkflowRunLogUpdate).toHaveBeenCalledTimes(1);
    expect(mockWorkflowRunLogUpdate.mock.calls[0][0].data.status).toBe("succeeded");
  });

  test("no-ops on a run that is already terminal (replay safe)", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, status: "completed" });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockWorkflowRunUpdateMany).not.toHaveBeenCalled();
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      expect.objectContaining({ status: "completed" }),
      "Workflow run already terminal; skipping"
    );
  });

  test("drops the job when the run cannot be found for the workspace", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue(null);

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockWorkflowRunUpdateMany).not.toHaveBeenCalled();
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.any(Object),
      "Workflow run not found for workspace; dropping job"
    );
  });

  test("fails the run when the response is missing (final attempt → failed)", async () => {
    mockGetResponse.mockResolvedValue(null);

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    const failure = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(failure.data.status).toBe("failed");
    expect(failure.data.error).toMatch(/Response .* not found/);
  });

  test("fails the run when the survey is missing (final attempt → failed)", async () => {
    mockGetSurvey.mockResolvedValue(null);

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    const failure = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(failure.data.status).toBe("failed");
    expect(failure.data.error).toMatch(/Survey .* not found/);
  });

  test("fails the run when the survey belongs to another workspace (final attempt → failed)", async () => {
    mockGetSurvey.mockResolvedValue({ ...mockSurvey, workspaceId: "cm9zr4wsp000000000foreign" });

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    const failure = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(failure.data.status).toBe("failed");
    expect(failure.data.error).toMatch(/does not belong to workspace/);
  });

  test("fails the run when the response belongs to another survey (final attempt → failed)", async () => {
    mockGetResponse.mockResolvedValue({ ...mockResponse, surveyId: "cm9zr4mps00000000foreign" });

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    const failure = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(failure.data.status).toBe("failed");
    expect(failure.data.error).toMatch(/does not belong to survey/);
  });

  test("returns without double-processing when the queued -> running claim loses the race", async () => {
    mockAdmitWorkflowRun.mockResolvedValue({ kind: "not_claimable" });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockWorkflowRunUpdateMany).not.toHaveBeenCalled();
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      expect.any(Object),
      "Workflow run already claimed by another delivery; skipping"
    );
  });

  test("falls back to the workflow definition when no version snapshot exists", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, workflowVersion: null });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
  });

  test("runs the draft a Test run saved, not the workflow's current definition", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      isDryRun: true,
      workflowVersion: null,
      testRunDefinition: executableDefinition,
      // The draft changed after the Test run was saved; the saved one is what runs.
      workflow: { definition: { not: "executable" }, createdBy: "creator-1" },
    });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
  });

  test("resume: does NOT re-send a step that already has a succeeded log", async () => {
    // Retry of a run mid-flight: run already `running`, its only step already `succeeded`.
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, status: "running" });
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 0 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(existingStepLog("succeeded"));

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    // No claim create and no re-update for an already-succeeded step.
    expect(mockWorkflowRunLogCreate).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogUpdate).not.toHaveBeenCalled();
    const completion = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(completion.data.status).toBe("completed");
    expect(completion.data.data.steps[0]).toMatchObject({
      stepId: "send-email",
      status: "succeeded",
      output: { provider: "smtp", messageId: "<deadbeef@example.com>" },
    });
  });

  test("retry of a failed send: claims the failed row and re-sends (it never went out)", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, status: "running" });
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 0 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(existingStepLog("failed", { error: "prev SMTP error" }));
    mockWorkflowRunLogUpdateMany.mockResolvedValue({ count: 1 });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    // Claimed the failed row via updateMany (failed→running), then re-sent, then updated to succeeded.
    expect(mockWorkflowRunLogUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { runId: baseRun.id, stepId: "send-email", status: { in: ["failed", "pending", "skipped"] } },
        data: expect.objectContaining({ status: "running" }),
      })
    );
    expect(mockWorkflowRunLogCreate).not.toHaveBeenCalled();
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    const completion = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(completion.data.status).toBe("completed");
    expect(completion.data.data.steps[0]).toMatchObject({ status: "succeeded" });
  });

  test("a rate-limited send is recorded as skipped and completes the run, not as a failure", async () => {
    mockSendEmail.mockRejectedValue(new TooManyRequestsError("Maximum number of requests reached"));
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 1 });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    // The step says why it did not send, and it is not a `failed` row: no error trace, no run failure.
    expect(mockWorkflowRunLogUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "skipped",
          error: null,
          output: { reason: "email_rate_limited" },
        }),
      })
    );
    const completion = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(completion.data.status).toBe("completed");
    expect(completion.data.data.steps[0]).toMatchObject({ status: "skipped" });
    expect(mockCapturePostHogEvent).not.toHaveBeenCalled();
  });

  test("retry of a throttled step: claims the skipped row and re-sends (it never went out)", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, status: "running" });
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 0 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(existingStepLog("skipped"));
    mockWorkflowRunLogUpdateMany.mockResolvedValue({ count: 1 });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockWorkflowRunLogUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { runId: baseRun.id, stepId: "send-email", status: { in: ["failed", "pending", "skipped"] } },
        data: expect.objectContaining({ status: "running" }),
      })
    );
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    const completion = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(completion.data.status).toBe("completed");
    expect(completion.data.data.steps[0]).toMatchObject({ status: "succeeded" });
  });

  test("crash-mid-send / concurrent: a running row → bail (no send, run left running, NOT finalized)", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, status: "running" });
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 0 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(existingStepLog("running"));

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    // At-most-once: never re-send a step already claimed (running). And bail: never finalize a run the
    // owner still holds — no completed/failed write, so it's left `running` for the owner to finish.
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogCreate).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogUpdate).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogUpdateMany).not.toHaveBeenCalled();
    const runStatuses = mockWorkflowRunUpdateMany.mock.calls.map((call) => call[0].data.status);
    expect(runStatuses).not.toContain("completed");
    expect(runStatuses).not.toContain("failed");
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ stepId: "send-email" }),
      "Workflow step already in-flight (running); another delivery owns this run — bailing"
    );
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      expect.any(Object),
      "Workflow run owned by another delivery; leaving it running without finalizing"
    );
  });

  test("concurrent claim lost (create P2002): bail, no send, run not finalized", async () => {
    // No row on first read → attempt create → a concurrent worker created it first (P2002) → bail.
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, status: "running" });
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 0 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(null);
    mockWorkflowRunLogCreate.mockRejectedValueOnce(makeP2002());

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    const runStatuses = mockWorkflowRunUpdateMany.mock.calls.map((call) => call[0].data.status);
    expect(runStatuses).not.toContain("completed");
    expect(runStatuses).not.toContain("failed");
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ stepId: "send-email" }),
      "Workflow step claim lost to a concurrent delivery — bailing"
    );
  });

  test("concurrent claim lost (failed row, updateMany count 0): bail, no send, run not finalized", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, status: "running" });
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 0 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(existingStepLog("failed"));
    mockWorkflowRunLogUpdateMany.mockResolvedValue({ count: 0 });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogCreate).not.toHaveBeenCalled();
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ stepId: "send-email" }),
      "Workflow step claim lost to a concurrent delivery — bailing"
    );
    const runStatuses = mockWorkflowRunUpdateMany.mock.calls.map((call) => call[0].data.status);
    expect(runStatuses).not.toContain("completed");
    expect(runStatuses).not.toContain("failed");
  });

  test("keeps the run non-terminal and rethrows on a non-final attempt when SMTP is not configured", async () => {
    mockSendEmail.mockResolvedValue(false);

    await expect(processWorkflowRunJob(data, baseContext)).rejects.toThrow(/SMTP is not configured/);

    const statuses = mockWorkflowRunUpdateMany.mock.calls.map((call) => call[0].data.status);
    expect(statuses).not.toContain("failed");
  });

  test("marks the run failed on the final attempt when SMTP is not configured (sendEmail returns false)", async () => {
    mockSendEmail.mockResolvedValue(false);

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    const failure = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(failure.data.status).toBe("failed");
    expect(failure.data.error).toMatch(/SMTP is not configured/);
    expect(failure.data.data.steps[0]).toMatchObject({ status: "failed" });
  });

  test("keeps the run non-terminal and rethrows on a non-final attempt when sendEmail throws", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));

    await expect(processWorkflowRunJob(data, baseContext)).rejects.toThrow(/SMTP provider rejected/);

    const statuses = mockWorkflowRunUpdateMany.mock.calls.map((call) => call[0].data.status);
    expect(statuses).not.toContain("failed");
  });

  test("marks the run failed on the final attempt when sendEmail throws", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    const failure = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(failure.data.status).toBe("failed");
    expect(failure.data.data.steps[0]).toMatchObject({
      status: "failed",
      error: "SMTP provider rejected the message",
    });
  });

  test("reports one workflow_run_failed with the failed step on the final attempt (ENG-2851)", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message for jane@example.com"));
    mockGetOrganizationByWorkspaceId.mockResolvedValue({ id: "org_1" });

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockCapturePostHogEvent).toHaveBeenCalledTimes(1);
    const [distinctId, event, properties, groups] = mockCapturePostHogEvent.mock.calls[0];
    expect(distinctId).toBe("org_1");
    expect(event).toBe("workflow_run_failed");
    expect(properties).toEqual({
      workflow_id: data.workflowId,
      workspace_id: data.workspaceId,
      organization_id: "org_1",
      run_id: baseRun.id,
      trigger_type: "response.completed",
      failed_step_type: "send_email",
      error_kind: "step_failed",
      attempt: finalAttemptContext.attempt,
    });
    // The message can name a recipient, so it never travels; only the coarse kind does.
    expect(JSON.stringify(properties)).not.toContain("jane@example.com");
    expect(groups).toEqual({ organizationId: "org_1", workspaceId: data.workspaceId });
  });

  test("does not report a failure on a non-final attempt (retries must not inflate the rate)", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));

    await expect(processWorkflowRunJob(data, baseContext)).rejects.toThrow(
      "SMTP provider rejected the message"
    );

    expect(mockCapturePostHogEvent).not.toHaveBeenCalled();
  });

  test("does not report a failure when another delivery already finalized the run (0-row terminal write)", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));
    mockGetOrganizationByWorkspaceId.mockResolvedValue({ id: "org_1" });
    // The claim is the admission's; this delivery's terminal write loses.
    mockWorkflowRunUpdateMany.mockResolvedValueOnce({ count: 0 });

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockCapturePostHogEvent).not.toHaveBeenCalled();
  });

  test("does not report a Test run's failure: it is not a workflow failing in production", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, isDryRun: true });
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0].data.status).toBe("failed");
    expect(mockCapturePostHogEvent).not.toHaveBeenCalled();
  });

  describe("If/else", () => {
    const emailNode = (id: string, subject: string, body = "<p>Hi</p>") => ({
      id,
      type: "action",
      actionType: "send_email",
      config: {
        to: "email",
        from: "noreply@example.com",
        replyTo: [],
        subject,
        body,
        attachResponseData: false,
      },
    });

    // trigger → check → then: then-email | else: else-email
    const branchingDefinition = (condition: Record<string, unknown>, thenBody?: string) => ({
      schemaVersion: 1,
      entryNodeId: "trigger",
      trigger: executableDefinition.trigger,
      nodes: [
        {
          id: "check",
          type: "if_else",
          config: { condition: { id: "group", connector: "and", conditions: [condition] } },
        },
        emailNode("then-email", "Then", thenBody),
        emailNode("else-email", "Else"),
      ],
      edges: [
        { id: "e1", source: "trigger", target: "check" },
        { id: "e2", source: "check", target: "then-email", sourceHandle: "then" },
        { id: "e3", source: "check", target: "else-email", sourceHandle: "else" },
      ],
    });

    const runWith = (definition: unknown) =>
      mockWorkflowRunFindFirst.mockResolvedValue({
        ...baseRun,
        workflowVersion: { definition },
        workflow: { createdBy: "creator-1", definition },
      });

    const scoreAbove8 = (operator: string) => ({
      id: "c1",
      left: { path: "response.score" },
      operator,
      right: 8,
    });

    test("takes the Then branch when the conditions hold, with survey operator names", async () => {
      // A number sent as text compares as a number, as in survey logic.
      mockGetResponse.mockResolvedValue({ ...mockResponse, data: { ...mockResponse.data, score: "9" } });
      runWith(branchingDefinition(scoreAbove8("isGreaterThan")));

      await processWorkflowRunJob(data, baseContext);

      expect(mockSendEmail).toHaveBeenCalledTimes(1);
      expect(mockSendEmail.mock.calls[0][0].subject).toBe("Then");

      const completion = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
      expect(completion.data.status).toBe("completed");
      expect((completion.data.data.steps as { stepId: string }[]).map((step) => step.stepId)).toEqual([
        "check",
        "then-email",
      ]);
      expect(completion.data.data.steps[0]).toMatchObject({
        stepType: "if_else",
        status: "succeeded",
        output: { branch: "then", matched: true, conditions: [{ id: "c1", matched: true }] },
      });
      // The If/else is recorded like any step, so run detail and resume see it.
      expect(mockWorkflowRunLogCreate).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ stepId: "check", sequence: 1 }) })
      );
      expect(mockWorkflowRunLogCreate).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ stepId: "then-email", sequence: 2 }) })
      );
    });

    test("records the steps on the branch not taken, for run detail", async () => {
      mockGetResponse.mockResolvedValue({ ...mockResponse, data: { ...mockResponse.data, score: 9 } });
      runWith(branchingDefinition(scoreAbove8("isGreaterThan")));

      await processWorkflowRunJob(data, baseContext);

      const completion = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
      expect(completion.data.data.notTaken).toEqual([{ stepId: "else-email", stepType: "send_email" }]);
    });

    test("takes the Else branch with the legacy operator names", async () => {
      mockGetResponse.mockResolvedValue({ ...mockResponse, data: { ...mockResponse.data, score: 5 } });
      runWith(branchingDefinition(scoreAbove8("greaterThan")));

      await processWorkflowRunJob(data, baseContext);

      expect(mockSendEmail).toHaveBeenCalledTimes(1);
      expect(mockSendEmail.mock.calls[0][0].subject).toBe("Else");
    });

    test("a missing Variable is not set, so a presence check takes Else", async () => {
      runWith(branchingDefinition({ id: "c1", left: { path: "response.nope" }, operator: "isSet" }));

      await processWorkflowRunJob(data, baseContext);

      expect(mockSendEmail.mock.calls[0][0].subject).toBe("Else");
    });

    test.each([
      ["contains", "Else"],
      ["doesNotContain", "Then"],
      ["notContains", "Then"],
    ])("routes a missing Variable with %s to %s", async (operator, subject) => {
      runWith(branchingDefinition({ id: "c1", left: { path: "response.nope" }, operator, right: "def" }));

      await processWorkflowRunJob(data, baseContext);

      expect(mockSendEmail).toHaveBeenCalledTimes(1);
      expect(mockSendEmail.mock.calls[0][0].subject).toBe(subject);
    });

    test("resumes an If/else from its log instead of deciding again", async () => {
      // The response changed since the first attempt took Else; the run must stay on Else.
      mockGetResponse.mockResolvedValue({ ...mockResponse, data: { ...mockResponse.data, score: 9 } });
      runWith(branchingDefinition(scoreAbove8("isGreaterThan")));
      mockWorkflowRunLogFindFirst.mockImplementation(async ({ where }: { where: { stepId: string } }) =>
        where.stepId === "check"
          ? existingStepLog("succeeded", {
              stepId: "check",
              stepType: "if_else",
              output: { branch: "else", matched: false, conditions: [] },
            })
          : null
      );

      await processWorkflowRunJob(data, baseContext);

      expect(mockSendEmail).toHaveBeenCalledTimes(1);
      expect(mockSendEmail.mock.calls[0][0].subject).toBe("Else");
    });

    test("an email body can use a response answer through a Variable path", async () => {
      runWith(
        branchingDefinition(
          { id: "c1", left: { path: "response.email" }, operator: "isSet" },
          "<p>#recall:response.name/fallback:there#</p>"
        )
      );

      await processWorkflowRunJob(data, baseContext);

      // Response answers go to survey recall as bare question ids.
      expect(mockBuildHtml).toHaveBeenCalledWith(
        expect.objectContaining({ body: "<p>#recall:name/fallback:there#</p>" })
      );
    });

    test("an If/else's branch is not a Variable: a body reading it is not executable", async () => {
      runWith(
        branchingDefinition(
          { id: "c1", left: { path: "response.email" }, operator: "isSet" },
          "<p>#recall:steps.check.branch/fallback:x#</p>"
        )
      );

      await processWorkflowRunJob(data, finalAttemptContext);

      expect(mockSendEmail).not.toHaveBeenCalled();
    });
  });

  test("marks the run failed for an invalid / non-executable definition (final attempt)", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: { not: "a workflow" } },
      workflow: { definition: { not: "a workflow" } },
    });

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    const failure = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(failure.data.status).toBe("failed");
  });

  test("sanitizes control characters out of the subject before sending", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("email", { subject: "Hi\r\nBcc: evil@example.com" }) },
      workflow: {
        createdBy: "creator-1",
        definition: makeDefinition("email", { subject: "Hi\r\nBcc: evil@example.com" }),
      },
    });

    await processWorkflowRunJob(data, baseContext);

    const sendArgs = mockSendEmail.mock.calls[0][0];
    expect(sendArgs.subject).toBe("HiBcc: evil@example.com");
    expect(sendArgs.subject).not.toContain("\r");
    expect(sendArgs.subject).not.toContain("\n");
  });

  test("swallows the failure on the final attempt after recording it", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      "Workflow run job failed after final attempt"
    );
  });

  test("rethrows a transient DB pool exhaustion so BullMQ retries (no failed status persisted)", async () => {
    mockAdmitWorkflowRun.mockRejectedValue(
      new Error("Timed out fetching a new connection from the connection pool")
    );

    await expect(processWorkflowRunJob(data, baseContext)).rejects.toThrow(/connection pool/i);

    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      "Workflow run job hit database pool exhaustion; will retry"
    );
    const statuses = mockWorkflowRunUpdateMany.mock.calls.map((call) => call[0].data.status);
    expect(statuses).not.toContain("failed");
  });

  test("maxAttempts:1 — pool exhaustion on the only attempt records failed (never stuck running)", async () => {
    // The real prod config: attempts:1, so the first attempt is also the final one. A pool-exhaustion
    // here must be recorded terminal `failed`, not rethrown into the void leaving the run `running`.
    mockAdmitWorkflowRun.mockRejectedValue(
      new Error("Timed out fetching a new connection from the connection pool")
    );

    // Swallowed on the final attempt (no rethrow into BullMQ with nothing left to retry).
    await expect(processWorkflowRunJob(data, singleAttemptContext)).resolves.toBeUndefined();

    const failure = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(failure.data.status).toBe("failed");
    expect(failure.data.finishedAt).toBeInstanceOf(Date);
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      "Workflow run job failed after final attempt"
    );
  });

  describe("a Webhook run emailing a payload address (ENG-7180)", () => {
    const webhookDefinition = {
      schemaVersion: 1,
      entryNodeId: "trigger",
      trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
      nodes: [
        {
          id: "send-email",
          type: "action",
          actionType: "send_email",
          config: {
            to: { type: "variable", ref: "payload.customer.email" },
            from: "noreply@example.com",
            replyTo: [],
            subject: "How was your call?",
            body: "<p>Thanks for calling.</p>",
            attachResponseData: false,
          },
        },
      ],
      edges: [{ id: "trigger-send-email", source: "trigger", target: "send-email" }],
    };
    const webhookRun = (customer: Record<string, unknown>) => ({
      ...baseRun,
      triggerType: "webhook",
      triggerPayload: {
        type: "webhook",
        workspaceId: data.workspaceId,
        payload: { customer, call: { id: "K-771" } },
        triggeredAt: "2026-11-13T12:01:00.000Z",
      },
      workflowVersion: { definition: webhookDefinition },
      workflow: { definition: webhookDefinition, createdBy: "creator-1" },
    });

    test("emails the payload address, recording the recipient and no body", async () => {
      mockWorkflowRunFindFirst.mockResolvedValue(webhookRun({ email: "lena@example.com" }));

      await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

      expect(mockGetResponse).not.toHaveBeenCalled();
      expect(mockSendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: "lena@example.com",
          rateLimit: expect.objectContaining({ workflowId: data.workflowId, externalRecipient: true }),
        })
      );
      const completion = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
      expect(completion.data.status).toBe("completed");
      expect(completion.data.data.steps[0].output).toEqual({
        messageId: expect.any(String),
        provider: "smtp",
        recipient: "lena@example.com",
        brandKit: runBrandKit,
      });
    });

    test("an invalid payload address fails the run at once, with no retry left to the queue", async () => {
      mockWorkflowRunFindFirst.mockResolvedValue(webhookRun({ email: "not-an-address" }));

      // A non-final attempt: a retryable failure would rethrow so BullMQ retries.
      await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

      expect(mockSendEmail).not.toHaveBeenCalled();
      const failure = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
      expect(failure.data.status).toBe("failed");
      expect(failure.data.data.steps[0]).toMatchObject({
        status: "failed",
        error: "Recipient payload.customer.email is not a valid email address",
      });
      // Counted as a step failure no attempt will retry, though attempts are left (ENG-8220).
      expect(mockRecordWorkflowStepFailure.mock.calls).toEqual([["send_email", false]]);
    });
  });
});

describe("the cap per organization and the run time limit (ADR 0087, 0088)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRunQueueMocks();
    mockWorkflowRunFindFirst.mockResolvedValue(baseRun);
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 1 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(null);
    mockWorkflowRunLogCreate.mockResolvedValue(undefined);
    mockWorkflowRunLogUpdate.mockResolvedValue(undefined);
    mockWorkflowRunLogUpdateMany.mockResolvedValue({ count: 1 });
    mockSendEmail.mockResolvedValue(true);
    mockBuildHtml.mockResolvedValue("<html>branded</html>");
    mockGetResponse.mockResolvedValue(mockResponse);
    mockGetSurvey.mockResolvedValue(mockSurvey);
    mockGetOrganizationByWorkspaceId.mockResolvedValue({ id: "org1", whitelabel: null });
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set());
  });

  const terminalWrites = () =>
    mockWorkflowRunUpdateMany.mock.calls.map(([args]) => args.data).filter((write) => write.status);

  test("a run over its organization's cap runs no step and goes back to wait, without using an attempt", async () => {
    mockAdmitWorkflowRun.mockResolvedValue({
      kind: "wait",
      delayMs: 5_000,
      nextCheckAt: new Date("2026-12-04T10:00:05.000Z"),
    });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toEqual({
      putBack: "later",
      delayMs: 5_000,
    });

    expect(mockWorkflowRunLogCreate).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(terminalWrites()).toEqual([]);
  });

  test("a run that waited 24 hours ends without a step, reported once as a failure", async () => {
    mockAdmitWorkflowRun.mockResolvedValue({ kind: "waited_too_long" });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockCapturePostHogEvent).toHaveBeenCalledTimes(1);
  });

  test("a Test run takes no slot under the cap: it is claimed as before", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, isDryRun: true });

    await processWorkflowRunJob(data, baseContext);

    expect(mockAdmitWorkflowRun).not.toHaveBeenCalled();
    expect(mockWorkflowRunUpdateMany.mock.calls[0][0]).toMatchObject({
      where: { id: baseRun.id, status: { in: ["queued"] } },
      data: { status: "running" },
    });
  });

  test("a run past its deadline fails with Run time limit reached before its next step, and is not retried", async () => {
    mockCheckBeforeWorkflowStep.mockResolvedValue("time_limit");

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockWorkflowRunLogCreate).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(terminalWrites()).toEqual([
      expect.objectContaining({ status: "failed", error: "Run time limit reached" }),
    ]);
  });

  test("the deadline is one clock from the run's first start, passed to each check", async () => {
    const startedAt = new Date("2026-12-04T10:00:00.000Z");
    mockAdmitWorkflowRun.mockResolvedValue({ kind: "admitted", startedAt });

    await createWorkflowRunJobHandler(effectsForLimits(), {
      organizationConcurrency: 5,
      timeLimitMs: 300_000,
      now: () => new Date("2026-12-04T10:01:00.000Z"),
    })(data, baseContext);

    expect(mockCheckBeforeWorkflowStep).toHaveBeenCalledWith(
      expect.objectContaining({
        limits: expect.objectContaining({ deadline: new Date("2026-12-04T10:05:00.000Z") }),
      })
    );
  });

  test("on a stopping server the run starts no further step and goes back to the front, still running", async () => {
    mockCheckBeforeWorkflowStep.mockResolvedValue("stopping");

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toEqual({ putBack: "front" });

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(terminalWrites()).toEqual([]);
  });

  test("a run something else ended (the repair job failed it) stops at its next step without a write", async () => {
    mockCheckBeforeWorkflowStep.mockResolvedValue("not_running");

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(terminalWrites()).toEqual([]);
  });

  test("an HTTP request cut at the deadline fails its step with what happened, and the run with the time limit, not retried", async () => {
    const definition = {
      schemaVersion: 1,
      entryNodeId: "trigger",
      trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
      nodes: [
        {
          id: "call",
          type: "action",
          actionType: "http_request",
          config: {
            method: "GET",
            url: "https://api.example.com/slow",
            queryParameters: [],
            headers: [],
            body: "",
            responseMode: "wait",
            continueOnError: true,
          },
        },
      ],
      edges: [{ id: "trigger-call", source: "trigger", target: "call" }],
    };
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      triggerType: "webhook",
      triggerPayload: {
        type: "webhook",
        workspaceId: data.workspaceId,
        payload: {},
        triggeredAt: "2026-06-09T12:01:00.000Z",
      },
      workflowVersion: { definition },
      workflow: { definition, createdBy: "creator-1" },
    });
    const effects = effectsForLimits();
    effects.sendHttpRequest.mockResolvedValue({
      response: null,
      error: "The request timed out after 4 s",
      attempts: 1,
      cutAtDeadline: true,
    });

    await expect(createWorkflowRunJobHandler(effects)(data, baseContext)).resolves.toBeUndefined();

    expect(mockWorkflowRunLogUpdate.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: "failed",
      error:
        "Run time limit reached. The request was cut off while it waited for an answer, so it may or may not have reached its target.",
    });
    expect(terminalWrites()).toEqual([
      expect.objectContaining({ status: "failed", error: "Run time limit reached" }),
    ]);
  });
});

/** Effects whose HTTP call a test sets; email goes through the module mock. */
const effectsForLimits = () => ({
  sendEmail: mockSendEmail,
  sendHttpRequest: vi.fn<WorkflowRunEffects["sendHttpRequest"]>(),
  enqueueHttpRequestDelivery: vi.fn(),
  createSurveyInvite: vi.fn(),
});

describe("HTTP request steps in a run (ENG-7179)", () => {
  // trigger → call (HTTP request) → send-email, whose body reads the call's response.
  const httpDefinition = (responseMode: "wait" | "dont_wait") => {
    const base = makeDefinition("email", {
      body: "<p>Customer #recall:steps.call.body.id/fallback:none#</p>",
    });
    return {
      ...base,
      nodes: [
        {
          id: "call",
          type: "action",
          actionType: "http_request",
          config: {
            method: "GET",
            url: "https://api.example.com/customers",
            queryParameters: [],
            headers: [],
            responseMode,
            continueOnError: false,
          },
        },
        ...base.nodes,
      ],
      edges: [
        { id: "e1", source: "trigger", target: "call" },
        { id: "e2", source: "call", target: "send-email" },
      ],
    };
  };

  const effects = {
    sendEmail: mockSendEmail,
    sendHttpRequest: vi.fn<WorkflowRunEffects["sendHttpRequest"]>(),
    enqueueHttpRequestDelivery: vi.fn<NonNullable<WorkflowRunEffects["enqueueHttpRequestDelivery"]>>(),
    createSurveyInvite: vi.fn(),
  };
  const handler = createWorkflowRunJobHandler(effects);

  const runWith = (definition: unknown) =>
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition },
      workflow: { definition, createdBy: "creator-1" },
    });

  beforeEach(() => {
    vi.clearAllMocks();
    resetRunQueueMocks();
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 1 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(null);
    mockWorkflowRunLogCreate.mockResolvedValue(undefined);
    mockWorkflowRunLogUpdate.mockResolvedValue(undefined);
    mockWorkflowRunLogUpdateMany.mockResolvedValue({ count: 1 });
    mockSendEmail.mockResolvedValue(true);
    mockBuildHtml.mockResolvedValue("<html>branded</html>");
    mockGetResponse.mockResolvedValue(mockResponse);
    mockGetSurvey.mockResolvedValue(mockSurvey);
    mockGetOrganizationByWorkspaceId.mockResolvedValue({ id: "org1", whitelabel: null });
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set());
    effects.enqueueHttpRequestDelivery.mockResolvedValue(undefined);
  });

  test("a later step reads the whole response, even past what the run log keeps", async () => {
    runWith(httpDefinition("wait"));
    // Larger than the 64 KB the log keeps, so only the in-memory copy still has `id` as a field.
    const body = JSON.stringify({ id: "c_42", padding: "x".repeat(70 * 1024) });
    effects.sendHttpRequest.mockResolvedValue({
      response: { status: 200, contentType: "application/json", bodyText: body, truncated: false },
      error: null,
      attempts: 1,
    });

    await handler(data, baseContext);

    expect(mockBuildHtml).toHaveBeenCalledWith(expect.objectContaining({ body: "<p>Customer c_42</p>" }));
    expect(mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0].data.status).toBe("completed");
  });

  test("Don't wait: the run goes on and completes while the call is still sending", async () => {
    runWith(httpDefinition("dont_wait"));

    await handler(data, baseContext);

    expect(effects.sendHttpRequest).not.toHaveBeenCalled();
    expect(effects.enqueueHttpRequestDelivery).toHaveBeenCalledTimes(1);
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    expect(mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0].data.status).toBe("completed");
    // The hand-off write leaves the row's output alone, so it never erases a claim the job already stamped.
    const handOff = mockWorkflowRunLogUpdateMany.mock.calls
      .map((call) => call[0] as { where: { stepId: string; status?: unknown }; data: object })
      .find((args) => args.where.stepId === "call" && args.where.status === "running");
    expect(handOff?.data).toEqual(expect.objectContaining({ status: "running" }));
    expect(handOff?.data).not.toHaveProperty("output");
  });

  test("a call that failed fails the run at once: the queue never sends it again", async () => {
    runWith(httpDefinition("wait"));
    effects.sendHttpRequest.mockResolvedValue({
      response: null,
      error: "The request timed out after 10 s",
      attempts: 4,
    });

    // A non-final attempt: a retryable failure would rethrow so BullMQ runs the job, and the call, again.
    await expect(handler(data, baseContext)).resolves.toBeUndefined();

    expect(effects.sendHttpRequest).toHaveBeenCalledTimes(1);
    expect(mockSendEmail).not.toHaveBeenCalled();
    const failure = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(failure.data.status).toBe("failed");
    expect(failure.data.data.steps[0]).toMatchObject({
      stepId: "call",
      status: "failed",
      error: "The request timed out after 10 s",
    });
  });

  test("a resumed run never re-sends a call that already failed, and fails with its error", async () => {
    // The job died after the step's row was written `failed` and before the run was ended.
    const definition = httpDefinition("wait");
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      status: "running",
      workflowVersion: { definition },
      workflow: { definition, createdBy: "creator-1" },
    });
    mockWorkflowRunLogFindFirst.mockImplementation(({ where }: { where: { stepId: string } }) =>
      Promise.resolve(
        where.stepId === "call"
          ? {
              stepId: "call",
              stepType: "http_request",
              status: "failed",
              input: {},
              output: { mode: "wait", status: 503, attempts: 4 },
              error: "The HTTP request was answered with status 503",
              startedAt: new Date("2026-06-09T12:01:00.000Z"),
              finishedAt: new Date("2026-06-09T12:01:40.000Z"),
            }
          : null
      )
    );

    await expect(handler(data, baseContext)).resolves.toBeUndefined();

    expect(effects.sendHttpRequest).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogUpdateMany).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
    const failure = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(failure.data.status).toBe("failed");
    expect(failure.data.error).toBe("The HTTP request was answered with status 503");
  });

  test.each([
    ["the enqueue returns", false],
    ["the enqueue then reports an error", true],
  ])(
    "Don't wait: a delivery job that runs before the step returns still sends the request, and %s keeps it sent (ENG-7354)",
    async (_case, enqueueThrows) => {
      runWith(httpDefinition("dont_wait"));
      // The step's log rows as the database would hold them, so the delivery job reads what the runner wrote.
      const rows = new Map<string, Record<string, unknown>>();
      const matches = (row: Record<string, unknown>, where: { stepId: string; status?: unknown }) =>
        row.stepId === where.stepId &&
        (where.status === undefined ||
          (typeof where.status === "string"
            ? row.status === where.status
            : (where.status as { in: unknown[] }).in.includes(row.status)));
      mockWorkflowRunLogFindFirst.mockImplementation(({ where }: { where: { stepId: string } }) =>
        Promise.resolve(rows.get(where.stepId) ?? null)
      );
      mockWorkflowRunLogCreate.mockImplementation(({ data: row }: { data: Record<string, unknown> }) => {
        rows.set(row.stepId as string, { output: {}, error: null, finishedAt: null, ...row });
        return Promise.resolve(row);
      });
      mockWorkflowRunLogUpdate.mockImplementation(
        ({ where, data: patch }: { where: { runId_stepId: { stepId: string } }; data: object }) => {
          const row = rows.get(where.runId_stepId.stepId);
          if (row) Object.assign(row, patch);
          return Promise.resolve(row);
        }
      );
      mockWorkflowRunLogUpdateMany.mockImplementation(
        ({ where, data: patch }: { where: { stepId: string; status?: unknown }; data: object }) => {
          const row = rows.get(where.stepId);
          if (!row || !matches(row, where)) return Promise.resolve({ count: 0 });
          Object.assign(row, patch);
          return Promise.resolve({ count: 1 });
        }
      );
      const send = vi.fn(
        async (): Promise<WorkflowHttpCallResult> => ({
          response: { status: 200, contentType: "text/plain", bodyText: "ok", truncated: false },
          error: null,
          attempts: 1,
        })
      );
      const deliver = createWorkflowHttpRequestDeliveryJobHandler({ send });
      // The earliest the job can run: a free worker slot picks it up while the step is being enqueued.
      effects.enqueueHttpRequestDelivery.mockImplementation(async (jobData) => {
        await deliver(jobData, { ...baseContext, jobName: "workflow-http-request.deliver" });
        // A queue can report an error after the job was accepted: the job's result must stand.
        if (enqueueThrows) throw new Error("Command timed out");
      });

      await handler(data, baseContext);

      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ method: "GET", url: "https://api.example.com/customers" }),
        expect.anything()
      );
      expect(rows.get("call")).toMatchObject({
        status: "succeeded",
        output: { mode: "dont_wait", delivery: "sent", status: 200 },
      });
      const completion = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
      expect(completion.data.status).toBe("completed");
      // The run's copy of the step follows its log row, never the enqueue error.
      const mirrored = (completion.data.data.steps as { stepId: string }[]).find((s) => s.stepId === "call");
      expect(mirrored).toMatchObject({ status: "succeeded" });
      expect(mirrored).not.toHaveProperty("error");
    }
  );

  test.each(["running", "failed"])(
    "a resumed run never re-sends a Don't wait call its job owns (%s), and its outcome doesn't fail the run",
    async (status) => {
      runWith(httpDefinition("dont_wait"));
      mockWorkflowRunLogFindFirst.mockImplementation(({ where }: { where: { stepId: string } }) =>
        Promise.resolve(
          where.stepId === "call"
            ? {
                stepId: "call",
                stepType: "http_request",
                status,
                input: {},
                output: { mode: "dont_wait", delivery: status === "failed" ? "failed" : "sending" },
                error: status === "failed" ? "The request timed out after 10 s" : null,
                startedAt: new Date("2026-06-09T12:01:00.000Z"),
                finishedAt: null,
              }
            : null
        )
      );

      await handler(data, baseContext);

      expect(effects.enqueueHttpRequestDelivery).not.toHaveBeenCalled();
      expect(mockSendEmail).toHaveBeenCalledTimes(1);
      expect(mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0].data.status).toBe("completed");
    }
  );
});

describe("run outcome metrics (ENG-8220)", () => {
  const startedAt = new Date("2026-12-15T10:00:00.000Z");

  beforeEach(() => {
    vi.clearAllMocks();
    resetRunQueueMocks();
    mockAdmitWorkflowRun.mockResolvedValue({ kind: "admitted", startedAt });
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, isDryRun: false, startedAt: null });
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 1 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(null);
    mockWorkflowRunLogCreate.mockResolvedValue(undefined);
    mockWorkflowRunLogUpdate.mockResolvedValue(undefined);
    mockWorkflowRunLogUpdateMany.mockResolvedValue({ count: 1 });
    mockSendEmail.mockResolvedValue(true);
    mockBuildHtml.mockResolvedValue("<html>branded</html>");
    mockGetResponse.mockResolvedValue(mockResponse);
    mockGetSurvey.mockResolvedValue(mockSurvey);
    mockGetOrganizationByWorkspaceId.mockResolvedValue({ id: "org1", whitelabel: null });
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set());
  });

  test("a completed run is counted once, live, from its first start to the completion write", async () => {
    await processWorkflowRunJob(data, baseContext);

    const completion = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(completion.data.status).toBe("completed");
    expect(mockRecordWorkflowRunFinished.mock.calls).toEqual([
      [
        {
          status: "completed",
          triggerType: "response.completed",
          isDryRun: false,
          startedAt,
          finishedAt: completion.data.finishedAt,
        },
      ],
    ]);
    expect(mockRecordWorkflowStepFailure).not.toHaveBeenCalled();
  });

  test("a completion another delivery already wrote is not counted again", async () => {
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 0 });

    await processWorkflowRunJob(data, baseContext);

    expect(mockRecordWorkflowRunFinished).not.toHaveBeenCalled();
  });

  test("a Test run is counted as one", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, isDryRun: true, startedAt });

    await processWorkflowRunJob(data, baseContext);

    expect(mockRecordWorkflowRunFinished).toHaveBeenCalledTimes(1);
    expect(mockRecordWorkflowRunFinished).toHaveBeenCalledWith(
      expect.objectContaining({ status: "completed", isDryRun: true, startedAt })
    );
  });

  test("a failure on the final attempt counts the run failed once, and the failed step by its type", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));

    await processWorkflowRunJob(data, finalAttemptContext);

    const failure = mockWorkflowRunUpdateMany.mock.calls.at(-1)?.[0];
    expect(failure.data.status).toBe("failed");
    expect(mockRecordWorkflowRunFinished.mock.calls).toEqual([
      [
        {
          status: "failed",
          triggerType: "response.completed",
          isDryRun: false,
          startedAt,
          finishedAt: failure.data.finishedAt,
        },
      ],
    ]);
    // The last attempt: no attempt will send it again.
    expect(mockRecordWorkflowStepFailure.mock.calls).toEqual([["send_email", false]]);
  });

  test("an earlier attempt that will be retried counts its failed step but not the run", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));

    await expect(processWorkflowRunJob(data, baseContext)).rejects.toThrow("SMTP provider rejected");

    expect(mockRecordWorkflowRunFinished).not.toHaveBeenCalled();
    // A failed email never went out, and the next attempt sends it again.
    expect(mockRecordWorkflowStepFailure.mock.calls).toEqual([["send_email", true]]);
  });

  test("a Test run's failed step is not counted: it is the author trying a draft", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, isDryRun: true, startedAt: null });
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));

    await processWorkflowRunJob(data, singleAttemptContext);

    expect(mockRecordWorkflowRunFinished).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", isDryRun: true })
    );
    expect(mockRecordWorkflowStepFailure).not.toHaveBeenCalled();
  });

  test("a final failure another delivery already finalized is not counted again", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));
    mockWorkflowRunUpdateMany.mockResolvedValueOnce({ count: 0 });

    await processWorkflowRunJob(data, finalAttemptContext);

    expect(mockRecordWorkflowRunFinished).not.toHaveBeenCalled();
  });

  test("a run that fails before it was ever claimed is counted without a start", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      isDryRun: false,
      startedAt: null,
      triggerPayload: { type: "nonsense" },
    });

    await processWorkflowRunJob(data, singleAttemptContext);

    expect(mockRecordWorkflowRunFinished).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", startedAt: null })
    );
    expect(mockRecordWorkflowStepFailure).not.toHaveBeenCalled();
  });

  test("a run admission failed for waiting too long is counted by the admission, not again here", async () => {
    mockAdmitWorkflowRun.mockResolvedValue({ kind: "waited_too_long" });

    await processWorkflowRunJob(data, baseContext);

    expect(mockRecordWorkflowRunFinished).not.toHaveBeenCalled();
  });
});
