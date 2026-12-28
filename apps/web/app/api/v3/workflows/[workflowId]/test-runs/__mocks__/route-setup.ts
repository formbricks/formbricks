import { NextRequest } from "next/server";
import { beforeEach, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { POST } from "../route";

/**
 * The whole Test run path behind the route, with the real runner: authentication, the per-principal
 * budget, write access, the package operation, the walker, the step executors and the fake effects.
 * The database is an in-memory fake of the workflow, run and run-log tables; the real email and HTTP
 * transports, the job queue and billing are mocked only to prove nothing reaches them.
 */
const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  authenticateRequest: vi.fn(),
  applyRateLimit: vi.fn(),
  requireV3WorkspaceAccess: vi.fn(),
  getIsWorkflowsEnabled: vi.fn(),
  queueAuditEvent: vi.fn(),
  sendEmail: vi.fn(),
  sendHttp: vi.fn(),
  enqueueDelivery: vi.fn(),
  enqueueRun: vi.fn(),
  meter: vi.fn(),
  getResponse: vi.fn(),
  getSurvey: vi.fn(),
  isOrganizationAdmin: vi.fn(),
  db: {
    responses: [] as { id: string; surveyId: string; workspaceId: string; endingId: string | null }[],
    hiddenSurveyIds: [] as string[],
    workflow: null as Record<string, unknown> | null,
    samples: [] as { source: string; sample: Record<string, unknown> }[],
    runs: new Map<string, Record<string, unknown>>(),
    logs: [] as Record<string, unknown>[],
  },
}));

vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: mocks.authenticateRequest }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/app/api/v3/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/api/v3/lib/auth")>()),
  requireV3WorkspaceAccess: mocks.requireV3WorkspaceAccess,
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsWorkflowsEnabled: mocks.getIsWorkflowsEnabled,
  getIsContactsEnabled: () => Promise.resolve(false),
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@/lib/utils/helper", () => ({ getOrganizationIdFromWorkspaceId: () => Promise.resolve("org_1") }));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: vi.fn() }));
vi.mock("@formbricks/logger", () => {
  const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  return { logger: { ...log, withContext: vi.fn(() => log) } };
});

// What a run could reach outside the app: none of it may be called.
vi.mock("@/modules/email", () => ({ sendEmail: mocks.sendEmail }));
vi.mock("@/modules/ee/workflows/lib/http-request/send-http-request", () => ({
  sendWorkflowHttpRequest: mocks.sendHttp,
}));
vi.mock("@formbricks/jobs", () => ({
  enqueueWorkflowHttpRequestDeliveryJob: mocks.enqueueDelivery,
  enqueueWorkflowRunJob: mocks.enqueueRun,
}));
vi.mock("@/modules/ee/billing/lib/metering", () => ({ recordWorkflowRunCreatedMeterEvent: mocks.meter }));

// The run environment's reads, none of which matter to a Webhook workflow with a payload recipient.
vi.mock("@/modules/email/lib/survey-response-email", () => ({
  buildWorkflowEmailHtml: () => Promise.resolve("<p>Welcome</p>"),
  buildSurveyResponseEmailHtml: vi.fn(),
  resolveResponseRecipient: vi.fn(),
}));
vi.mock("@/lib/organization/service", () => ({
  getOrganizationByWorkspaceId: () => Promise.resolve({ id: "org_1", whitelabel: null }),
}));
vi.mock("@/lib/workspace/service", () => ({ getWorkspaceMemberEmails: () => Promise.resolve(new Set()) }));
vi.mock("@/modules/email/lib/email-actor", () => ({ resolveEmailActorUserId: () => Promise.resolve(null) }));
// Each Send email step's brand kit is read from Postgres (send-email-styles.test.ts); any style does here.
vi.mock("@/modules/ee/workflows/lib/runner/send-email-styles", () => ({
  loadSendEmailStyles: ({ definition }: { definition: { nodes: { id: string }[] } }) =>
    Promise.resolve(
      new Map(
        definition.nodes.map((node) => [
          node.id,
          { style: {}, brandKit: { id: "clkitretail0000000000001", name: "Retail Banking" } },
        ])
      )
    ),
}));
vi.mock("@/lib/response/service", () => ({ getResponse: mocks.getResponse }));
vi.mock("@/lib/survey/service", () => ({ getSurvey: mocks.getSurvey }));
// Survey visibility (ENG-3282): an organization administrator sees every survey; anyone else not the
// surveys listed in `db.hiddenSurveyIds`.
vi.mock("@/lib/authzed/scope-readiness", () => ({ isSurveyVisibilityReady: () => Promise.resolve(true) }));
vi.mock("@/lib/authorization", () => ({ can: mocks.isOrganizationAdmin }));
vi.mock("@/modules/ee/workflows/lib/secret-headers/workflow-secret-store", () => ({
  loadWorkflowSecretValues: () => Promise.resolve(new Map()),
  workflowSecretStore: {},
}));

export const WORKFLOW_ID = "cm9zr4t2b000208l8h2m1aq3c";
export const WORKSPACE_ID = "cm9zr4mps000008l8btfy1vtz";
const VERSION_ID = "cm9zr4ver000008l8btfy1vtz";
export const USER_ID = "cm9zr52kh000508l8e3q7bw9j";

const emailNode = (id: string, subject: string) => ({
  id,
  type: "action",
  actionType: "send_email",
  config: {
    to: { type: "variable", ref: "payload.email" },
    from: "noreply@example.com",
    replyTo: [],
    subject,
    body: "<p>Welcome</p>",
    attachResponseData: false,
  },
});

export const httpNode = (id: string, responseMode: "wait" | "dont_wait") => ({
  id,
  type: "action",
  actionType: "http_request",
  config: {
    method: "POST",
    url: `https://api.example.com/${id}`,
    queryParameters: [],
    headers: [],
    body: '{"plan":"#recall:payload.plan/fallback:#"}',
    responseMode,
    continueOnError: false,
  },
});

/** The draft: Webhook → If/else (plan is pro) → then: email + HTTP | else: Don't wait HTTP. */
export const draftDefinition = {
  schemaVersion: 1,
  entryNodeId: "trigger",
  trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
  nodes: [
    {
      id: "check",
      type: "if_else",
      config: {
        condition: {
          id: "group",
          connector: "and",
          conditions: [{ id: "is-pro", left: { path: "payload.plan" }, operator: "equals", right: "pro" }],
        },
      },
    },
    emailNode("welcome", "Welcome to Pro"),
    httpNode("crm", "wait"),
    httpNode("notify", "dont_wait"),
  ],
  edges: [
    { id: "e1", source: "trigger", target: "check" },
    { id: "e2", source: "check", target: "welcome", sourceHandle: "then" },
    { id: "e3", source: "welcome", target: "crm" },
    { id: "e4", source: "check", target: "notify", sourceHandle: "else" },
  ],
};

/** The enabled version: Webhook → one email. A Test run must never walk this one. */
const versionDefinition = {
  ...draftDefinition,
  nodes: [emailNode("version-email", "From the enabled version")],
  edges: [{ id: "v1", source: "trigger", target: "version-email" }],
};

const matchesStatus = (status: unknown, where: unknown): boolean => {
  if (where === undefined) return true;
  if (typeof where === "string") return status === where;
  const filter = where as { in?: unknown[]; notIn?: unknown[] };
  if (filter.in) return filter.in.includes(status);
  if (filter.notIn) return !filter.notIn.includes(status);
  return true;
};

const findLog = (runId: string, stepId: string) =>
  mocks.db.logs.find((log) => log.runId === runId && log.stepId === stepId) ?? null;

vi.mock("@formbricks/database", () => ({
  prisma: {
    workflow: { findUnique: vi.fn(() => Promise.resolve(mocks.db.workflow)) },
    // The tenant check under test: a response by id, within a survey, within a workspace.
    response: {
      findFirst: vi.fn(
        ({
          where,
        }: {
          where: { id: string; surveyId: string; survey: { id: string; workspaceId: string } };
        }) => {
          const row = mocks.db.responses.find(
            (response) =>
              response.id === where.id &&
              response.surveyId === where.surveyId &&
              response.surveyId === where.survey.id &&
              response.workspaceId === where.survey.workspaceId
          );
          return Promise.resolve(
            row ? { id: row.id, surveyId: row.surveyId, endingId: row.endingId, data: { nps: 9 } } : null
          );
        }
      ),
    },
    survey: {
      findMany: vi.fn(({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(
          where.id.in.filter((id) => mocks.db.hiddenSurveyIds.includes(id)).map((id) => ({ id }))
        )
      ),
    },
    workflowSample: {
      findUnique: vi.fn(() => {
        const trigger = mocks.db.samples.find((row) => row.source === "trigger");
        return Promise.resolve(
          trigger
            ? { workflowId: WORKFLOW_ID, workspaceId: WORKSPACE_ID, ...trigger, updatedAt: new Date() }
            : null
        );
      }),
      findMany: vi.fn(() => Promise.resolve(mocks.db.samples.filter((row) => row.source !== "trigger"))),
    },
    workflowRun: {
      create: vi.fn(({ data }: { data: Record<string, unknown> }) => {
        const id = `cm9zr5run00000000000000${mocks.db.runs.size}a`;
        const now = new Date();
        mocks.db.runs.set(id, {
          responseId: null,
          surveyId: null,
          ...data,
          id,
          createdAt: now,
          updatedAt: now,
          error: null,
          data: {},
          idempotencyKey: null,
          nextAttemptAt: null,
          lastErrorAt: null,
          callerIp: null,
          contentDeletedAt: null,
          contentRetentionDays: null,
          startedAt: null,
          finishedAt: null,
        });
        return Promise.resolve({ id });
      }),
      findFirst: vi.fn(({ where }: { where: { id: string; workspaceId: string } }) => {
        const run = mocks.db.runs.get(where.id);
        if (!run || run.workspaceId !== where.workspaceId) return Promise.resolve(null);
        return Promise.resolve({
          ...run,
          // The relation the runner resolves its definition through: the version only when the run has one.
          workflowVersion: run.workflowVersionId === VERSION_ID ? { definition: versionDefinition } : null,
          workflow: {
            definition: (mocks.db.workflow as { definition: unknown }).definition,
            createdBy: USER_ID,
          },
        });
      }),
      updateMany: vi.fn(
        ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          const run = mocks.db.runs.get(where.id as string);
          if (!run || !matchesStatus(run.status, where.status)) return Promise.resolve({ count: 0 });
          Object.assign(run, data);
          return Promise.resolve({ count: 1 });
        }
      ),
      findUnique: vi.fn(({ where }: { where: { id: string } }) => {
        const run = mocks.db.runs.get(where.id);
        if (!run) return Promise.resolve(null);
        return Promise.resolve({
          ...run,
          workflowVersion: run.workflowVersionId ? { version: 3 } : null,
          logs: mocks.db.logs
            .filter((log) => log.runId === where.id)
            .sort((a, b) => (a.sequence as number) - (b.sequence as number)),
        });
      }),
    },
    workflowRunLog: {
      findFirst: vi.fn(({ where }: { where: { runId: string; stepId: string } }) =>
        Promise.resolve(findLog(where.runId, where.stepId))
      ),
      create: vi.fn(({ data }: { data: Record<string, unknown> }) => {
        mocks.db.logs.push({
          id: `cm9zr5log0000000000000000${mocks.db.logs.length}`,
          output: {},
          error: null,
          finishedAt: null,
          ...data,
        });
        return Promise.resolve();
      }),
      update: vi.fn(
        ({
          where,
          data,
        }: {
          where: { runId_stepId: { runId: string; stepId: string } };
          data: Record<string, unknown>;
        }) => {
          Object.assign(findLog(where.runId_stepId.runId, where.runId_stepId.stepId) ?? {}, data);
          return Promise.resolve();
        }
      ),
      updateMany: vi.fn(() => Promise.resolve({ count: 0 })),
    },
  },
}));

export const post = (body: unknown = {}) =>
  POST(
    new NextRequest(`http://localhost/api/v3/workflows/${WORKFLOW_ID}/test-runs`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({ workflowId: WORKFLOW_ID }) }
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.db.responses = [];
  mocks.db.hiddenSurveyIds = [];
  mocks.isOrganizationAdmin.mockResolvedValue(true);
  mocks.db.runs.clear();
  mocks.db.logs.length = 0;
  mocks.db.samples = [
    { source: "trigger", sample: { plan: "free", email: "sample@example.com" } },
    { source: "crm", sample: { status: 201, contentType: "application/json", body: { id: "c_1" } } },
  ];
  mocks.db.workflow = {
    id: WORKFLOW_ID,
    workspaceId: WORKSPACE_ID,
    name: "Onboarding",
    description: null,
    status: "enabled",
    createdAt: new Date("2026-11-01T09:30:00.000Z"),
    updatedAt: new Date("2026-11-02T09:30:00.000Z"),
    createdBy: USER_ID,
    creator: null,
    definition: draftDefinition,
    runs: [],
    _count: { runs: 0 },
  };
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID }, expires: "2099-01-01" });
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.requireV3WorkspaceAccess.mockResolvedValue({ workspaceId: WORKSPACE_ID, organizationId: "org_1" });
  mocks.getIsWorkflowsEnabled.mockResolvedValue(true);
});

export { mocks };
