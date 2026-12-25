import { NextRequest } from "next/server";
import { beforeEach, expect, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getSession: vi.fn(),
  applyRateLimit: vi.fn(),
  capturePostHogEvent: vi.fn(),
  assertAttachable: vi.fn(),
  getOrganizationIdFromWorkspaceId: vi.fn(),
  getOrganizationIdFromWebhookId: vi.fn(),
  getWorkspaceIdFromWebhookId: vi.fn(),
  getWebhook: vi.fn(),
  getWebhookWithSecret: vi.fn(),
  createWebhook: vi.fn(),
  updateWebhook: vi.fn(),
  deleteWebhook: vi.fn(),
  testEndpoint: vi.fn(),
  generateWebhookSecret: vi.fn(),
  queueAuditEvent: vi.fn<typeof import("@/modules/ee/audit-logs/lib/handler").queueAuditEvent>(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: mocks.capturePostHogEvent }));
vi.mock("@/lib/crypto", () => ({ generateWebhookSecret: mocks.generateWebhookSecret }));
vi.mock("@/lib/survey/visibility/outbound", () => ({
  assertNewlyAttachedSurveysAttachable: mocks.assertAttachable,
}));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: mocks.getOrganizationIdFromWorkspaceId,
  getOrganizationIdFromWebhookId: mocks.getOrganizationIdFromWebhookId,
  getWorkspaceIdFromWebhookId: mocks.getWorkspaceIdFromWebhookId,
}));
vi.mock("@/modules/api/v2/management/webhooks/[webhookId]/lib/webhook", () => ({
  getWebhook: mocks.getWebhook,
  getWebhookWithSecret: mocks.getWebhookWithSecret,
}));
vi.mock("@/modules/integrations/webhooks/lib/webhook", () => ({
  createWebhook: mocks.createWebhook,
  updateWebhook: mocks.updateWebhook,
  deleteWebhook: mocks.deleteWebhook,
  testEndpoint: mocks.testEndpoint,
}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: vi.fn((action: string, targetType: string) => ({
    action,
    targetType,
    status: "failure",
  })),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

export const ORG_ID = "clorg11111111111111111111";
export const WORKSPACE_ID = "clwork1111111111111111111";
export const OTHER_WORKSPACE_ID = "clwork2222222222222222222";
export const USER_ID = "cluser1111111111111111111";
export const WEBHOOK_ID = "clhook1111111111111111111";
export const SURVEY_ID = "clsurv1111111111111111111";

export const settings = {
  name: "Orders",
  url: "https://hooks.example.com/formbricks",
  source: "user",
  triggers: ["responseFinished"],
  surveyIds: [SURVEY_ID],
};

export const storedWebhook = {
  id: WEBHOOK_ID,
  ...settings,
  workspaceId: WORKSPACE_ID,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  secret: "whsec_stored",
};
export const { secret: _storedSecret, ...webhookWithoutSecret } = storedWebhook;

export const request = (method: string, path: string, body?: unknown, headers = SAME_ORIGIN_HEADERS) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(headers as Record<string, string>) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
export const lastAudit = () => mocks.queueAuditEvent.mock.calls.at(-1)?.[0];
export const workspaceWriteOn = (workspaceId: string) =>
  expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "workspace.write", {
    type: "workspace",
    id: workspaceId,
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.assertAttachable.mockResolvedValue(undefined);
  mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue(ORG_ID);
  mocks.getOrganizationIdFromWebhookId.mockResolvedValue(ORG_ID);
  mocks.getWorkspaceIdFromWebhookId.mockResolvedValue(WORKSPACE_ID);
  mocks.getWebhook.mockResolvedValue({ ok: true, data: webhookWithoutSecret });
  mocks.getWebhookWithSecret.mockResolvedValue({ ok: true, data: storedWebhook });
  mocks.createWebhook.mockResolvedValue(storedWebhook);
  mocks.updateWebhook.mockResolvedValue(true);
  mocks.deleteWebhook.mockResolvedValue(true);
  mocks.testEndpoint.mockResolvedValue(true);
  mocks.generateWebhookSecret.mockReturnValue("whsec_generated");
});

export { mocks };
