import { NextRequest } from "next/server";
import { beforeEach, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { POST } from "../route";

/**
 * The whole Send test request path behind the route: authentication, the per-user budget, write
 * access, the step lookup, secret resolution, the outbound call (faked at the transport), the saved
 * sample and the audit detail.
 */
const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  authenticateRequest: vi.fn(),
  applyRateLimit: vi.fn(),
  requireV3WorkspaceAccess: vi.fn(),
  getIsWorkflowsEnabled: vi.fn(),
  workflowFindUnique: vi.fn(),
  sampleFindMany: vi.fn(),
  sampleUpsert: vi.fn(),
  loadSecrets: vi.fn(),
  send: vi.fn(),
  queueAuditEvent: vi.fn(),
  responseFindFirst: vi.fn(),
  getResponse: vi.fn(),
  getSurvey: vi.fn(),
  getIsContactsEnabled: vi.fn(),
  isSurveyOutboundAllowed: vi.fn(),
  buildHiddenSurveyWhere: vi.fn(),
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
  getIsContactsEnabled: mocks.getIsContactsEnabled,
}));
vi.mock("@/lib/response/service", () => ({ getResponse: mocks.getResponse }));
vi.mock("@/lib/survey/service", () => ({ getSurvey: mocks.getSurvey }));
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  WEBAPP_URL: "https://app.example.com",
}));
vi.mock("@/lib/survey/visibility/outbound", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/survey/visibility/outbound")>()),
  isSurveyOutboundAllowed: mocks.isSurveyOutboundAllowed,
}));
vi.mock("@/lib/survey/visibility/actor-context", () => ({ resolveSurveyActorContext: vi.fn() }));
vi.mock("@/lib/survey/visibility/predicate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/survey/visibility/predicate")>()),
  buildHiddenSurveyWhere: mocks.buildHiddenSurveyWhere,
}));
vi.mock("@formbricks/database", () => ({
  prisma: {
    workflow: { findUnique: mocks.workflowFindUnique },
    workflowSample: { findMany: mocks.sampleFindMany, upsert: mocks.sampleUpsert },
    response: { findFirst: mocks.responseFindFirst },
    survey: { findMany: vi.fn().mockResolvedValue([]) },
  },
}));
vi.mock("@/modules/ee/workflows/lib/secret-headers/workflow-secret-store", () => ({
  loadWorkflowSecretValues: mocks.loadSecrets,
  workflowSecretStore: {},
}));
vi.mock("@/modules/ee/workflows/lib/http-request/send-http-request", () => ({
  sendWorkflowHttpRequest: mocks.send,
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: vi.fn().mockResolvedValue("org_1"),
}));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: vi.fn() }));
vi.mock("@formbricks/logger", () => {
  const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  return { logger: { ...log, withContext: vi.fn(() => log) } };
});

export const WORKFLOW_ID = "cm9zr4t2b000208l8h2m1aq3c";
export const WORKSPACE_ID = "cm9zr4mps000008l8btfy1vtz";
export const SECRET = "Bearer sk_live_route";

export const definition = {
  schemaVersion: 1,
  trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
  nodes: [
    {
      id: "call",
      type: "action",
      actionType: "http_request",
      config: {
        method: "POST",
        url: "https://api.example.com/customers",
        queryParameters: [{ name: "email", value: "#recall:payload.email/fallback:#" }],
        headers: [{ name: "Authorization", secret: true, secretId: "sec_1" }],
        body: '{"plan":"pro"}',
        responseMode: "wait",
        continueOnError: false,
      },
    },
    { id: "check", type: "if_else", config: { condition: { id: "g", connector: "and", conditions: [] } } },
  ],
  edges: [{ id: "e1", source: "trigger", target: "call" }],
  entryNodeId: "trigger",
};

export const request = (stepId: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost/api/v3/workflows/${WORKFLOW_ID}/steps/${stepId}/test-request`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json", ...headers },
  });
export const props = (stepId: string) =>
  ({ params: Promise.resolve({ workflowId: WORKFLOW_ID, stepId }) }) as never;
export const post = (stepId = "call", body: unknown = {}) => POST(request(stepId, body), props(stepId));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: "cm9zr52kh000508l8e3q7bw9j" }, expires: "2099-01-01" });
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.requireV3WorkspaceAccess.mockResolvedValue({ workspaceId: WORKSPACE_ID, organizationId: "org_1" });
  mocks.getIsWorkflowsEnabled.mockResolvedValue(true);
  mocks.workflowFindUnique.mockResolvedValue({
    id: WORKFLOW_ID,
    workspaceId: WORKSPACE_ID,
    status: "draft",
    definition,
  });
  mocks.sampleFindMany.mockResolvedValue([{ source: "trigger", sample: { email: "ana@example.com" } }]);
  mocks.sampleUpsert.mockResolvedValue({});
  mocks.loadSecrets.mockResolvedValue(
    new Map([["sec_1", { value: SECRET, boundOrigin: "https://api.example.com" }]])
  );
  mocks.send.mockResolvedValue({
    response: { status: 201, contentType: "application/json", bodyText: '{"id":"c_1"}', truncated: false },
    error: null,
    attempts: 1,
  });
  mocks.getIsContactsEnabled.mockResolvedValue(false);
  mocks.isSurveyOutboundAllowed.mockReturnValue(true);
  mocks.buildHiddenSurveyWhere.mockReturnValue(null);
});

export { mocks };
