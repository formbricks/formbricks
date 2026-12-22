import { NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { beforeEach, vi } from "vitest";
import { POST } from "../route";

/**
 * The public Webhook Secret URL (ENG-7177): one test per row of the ED2 status table, the order of
 * checks from spec §3, and the proof that the token never reaches a log line, a problem body or a
 * Sentry event.
 */

vi.unmock("crypto");

export const TOKEN = "q8Zk3vT1xN2yR5wP7mC4bA";
export const OTHER_TOKEN = "Zz9Yy8Xx7Ww6Vv5Uu4Tt3S";
export const WORKFLOW_ID = "cm9zr4t2b000208l8h2m1aq3c";
export const WORKSPACE_ID = "cm9zr4mps000008l8btfy1vtz";
export const ORGANIZATION_ID = "cm9zr5org000008l8abcdefgh";
export const VERSION_ID = "cm9zr4ver000308l8abcdefgh";
export const RUN_ID = "cm9zr4w9d000308l8c5n8xk7e";
export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

const { mocks, flags, logLines, sentryCalls, TooManyRequests } = vi.hoisted(() => {
  class MockTooManyRequests extends Error {
    retryAfter?: number;
    constructor(retryAfter?: number) {
      super("Maximum number of requests reached. Please try again later.");
      this.name = "TooManyRequestsError";
      this.retryAfter = retryAfter;
    }
  }
  return {
    TooManyRequests: MockTooManyRequests,
    mocks: {
      workflowFindUnique: vi.fn(),
      txWorkflowFindUnique: vi.fn(),
      runFindUnique: vi.fn(),
      runCreate: vi.fn(),
      sampleUpsert: vi.fn(),
      applyRateLimit: vi.fn(),
      getIsWorkflowsEnabled: vi.fn(),
      dispatch: vi.fn(),
      markDispatched: vi.fn(),
      meter: vi.fn(),
    },
    flags: { allowPlainHttp: false },
    logLines: [] as unknown[],
    sentryCalls: [] as unknown[],
  };
});

vi.mock("@formbricks/database", () => {
  const tx = {
    workflow: { findUnique: mocks.txWorkflowFindUnique },
    workflowSample: { upsert: mocks.sampleUpsert },
    workflowRun: { create: mocks.runCreate },
  };
  return {
    prisma: {
      workflow: { findUnique: mocks.workflowFindUnique },
      workflowRun: { findUnique: mocks.runFindUnique },
      $transaction: vi.fn((fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    },
  };
});
vi.mock("@formbricks/types/errors", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  TooManyRequestsError: TooManyRequests,
}));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsWorkflowsEnabled: mocks.getIsWorkflowsEnabled,
}));
vi.mock("@/modules/ee/workflows/lib/runner/dispatch", () => ({ dispatchWorkflowRunViaJobs: mocks.dispatch }));
vi.mock("@/modules/ee/workflows/lib/runner/mark-dispatched", () => ({
  markWorkflowRunDispatched: mocks.markDispatched,
}));
vi.mock("@/modules/ee/billing/lib/metering", () => ({ recordWorkflowRunCreatedMeterEvent: mocks.meter }));
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  get ALLOW_WORKFLOW_PLAIN_HTTP() {
    return flags.allowPlainHttp;
  },
  WORKFLOW_WEBHOOK_DAILY_RUN_LIMIT: 10_000,
  WORKFLOW_WEBHOOK_ORG_CALLS_PER_MINUTE: 300,
  SENTRY_DSN: "https://public@sentry.example.com/1",
  IS_PRODUCTION: true,
}));
vi.mock("@sentry/nextjs", () => ({
  captureException: vi.fn((...args: unknown[]) => sentryCalls.push(args)),
}));
vi.mock("@formbricks/logger", () => {
  const record =
    (level: string, context: unknown) =>
    (...args: unknown[]) =>
      logLines.push({ level, context, args });
  interface TRecordingLogger {
    debug: (...args: unknown[]) => number;
    info: (...args: unknown[]) => number;
    warn: (...args: unknown[]) => number;
    error: (...args: unknown[]) => number;
    withContext: (more: unknown) => TRecordingLogger;
  }
  const child = (context: unknown): TRecordingLogger => ({
    debug: record("debug", context),
    info: record("info", context),
    warn: record("warn", context),
    error: record("error", context),
    withContext: (more: unknown) => child({ context, more }),
  });
  return { logger: { ...child(null), withContext: (context: unknown) => child(context) } };
});

export const webhookWorkflow = (overrides: Record<string, unknown> = {}) => ({
  id: WORKFLOW_ID,
  status: "enabled",
  workspaceId: WORKSPACE_ID,
  webhookTokenHash: tokenHash(TOKEN),
  definition: { trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} } },
  versions: [{ id: VERSION_ID }],
  workspace: { organizationId: ORGANIZATION_ID, organization: { billing: { stripeCustomerId: "cus_1" } } },
  ...overrides,
});

export const call = ({
  token = TOKEN,
  workflowId = WORKFLOW_ID,
  body = '{"order":{"id":42}}',
  headers = {},
}: {
  token?: string;
  workflowId?: string;
  body?: string | ReadableStream<Uint8Array>;
  headers?: Record<string, string>;
} = {}) =>
  POST(
    new NextRequest(`https://app.example.com/api/v3/workflows/${workflowId}/webhook/${token}`, {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-forwarded-proto": "https",
        "x-formbricks-client-ip": "203.0.113.9",
        ...headers,
      },
      duplex: "half",
    }),
    { params: Promise.resolve({ workflowId, token }) }
  );

export const problem = async (response: Response) => {
  const { requestId: _requestId, ...rest } = (await response.json()) as Record<string, unknown>;
  return rest;
};

beforeEach(() => {
  vi.clearAllMocks();
  logLines.length = 0;
  sentryCalls.length = 0;
  flags.allowPlainHttp = false;
  mocks.applyRateLimit.mockResolvedValue({ allowed: true });
  mocks.workflowFindUnique.mockResolvedValue(webhookWorkflow());
  mocks.txWorkflowFindUnique.mockResolvedValue({ status: "enabled", versions: [{ id: VERSION_ID }] });
  mocks.runFindUnique.mockResolvedValue(null);
  mocks.runCreate.mockResolvedValue({ id: RUN_ID, createdAt: new Date("2026-11-13T10:00:00.000Z") });
  mocks.sampleUpsert.mockResolvedValue({});
  mocks.getIsWorkflowsEnabled.mockResolvedValue(true);
  mocks.dispatch.mockResolvedValue(undefined);
  mocks.markDispatched.mockResolvedValue(undefined);
  mocks.meter.mockResolvedValue(undefined);
});

export { TooManyRequests, flags, logLines, mocks, sentryCalls };
