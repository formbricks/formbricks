import { NextRequest } from "next/server";
import { beforeEach, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";

const mocks = vi.hoisted(() => ({
  assertCan: vi.fn(),
  getSession: vi.fn(),
  resolveWorkspace: vi.fn(),
  applyRateLimit: vi.fn(),
  queueAuditEvent: vi.fn<typeof import("@/modules/ee/audit-logs/lib/handler").queueAuditEvent>(),
  capturePostHogEvent: vi.fn(),
  getIntegrationByType: vi.fn(),
  saveIntegrationKeepingStoredKey: vi.fn(),
  deleteIntegration: vi.fn(),
  validateGoogleSheetsConnection: vi.fn(),
  getSpreadsheetNameById: vi.fn(),
  getSlackChannels: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ assertCan: mocks.assertCan, can: vi.fn() }));
vi.mock("@/app/api/v3/lib/workspace-context", () => ({ resolveV3WorkspaceContext: mocks.resolveWorkspace }));
vi.mock("@/lib/integration/service", () => ({
  getIntegrationByType: mocks.getIntegrationByType,
  saveIntegrationKeepingStoredKey: mocks.saveIntegrationKeepingStoredKey,
  deleteIntegration: mocks.deleteIntegration,
}));
vi.mock("@/lib/googleSheet/service", () => ({
  validateGoogleSheetsConnection: mocks.validateGoogleSheetsConnection,
  getSpreadsheetNameById: mocks.getSpreadsheetNameById,
}));
vi.mock("@/lib/slack/service", () => ({ getSlackChannels: mocks.getSlackChannels }));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: mocks.capturePostHogEvent }));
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

export const USER_ID = "cluser1111111111111111111";
export const ORG_ID = "clorg11111111111111111111";
export const WORKSPACE_ID = "clwork1111111111111111111";
export const INTEGRATION_ID = "clint11111111111111111111";
export const SURVEY_ID = "clsurv1111111111111111111";
export const STORED_KEY = {
  app_id: "A1",
  authed_user: { id: "U1" },
  token_type: "bot",
  access_token: "stored-access",
  bot_user_id: "B1",
  team: { id: "T1", name: "Acme" },
};

export const slackMapping = {
  createdAt: "2026-10-01T10:00:00.000Z",
  elementIds: ["q1"],
  elements: "All questions",
  surveyId: SURVEY_ID,
  surveyName: "Onboarding",
  channelId: "C123",
  channelName: "feedback",
};
const storedSlack = (overrides: Record<string, unknown> = {}) => ({
  id: INTEGRATION_ID,
  type: "slack",
  workspaceId: WORKSPACE_ID,
  config: { key: STORED_KEY, data: [] },
  ...overrides,
});

export type TOptions = { headers?: Record<string, string> };
export const send = (method: string, url: string, body?: unknown, { headers }: TOptions = {}) =>
  new NextRequest(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(headers ?? SAME_ORIGIN_HEADERS),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
export const base = "http://localhost/api/internal/integrations";
export const typeProps = (type: string) => ({ params: Promise.resolve({ type }) }) as never;
export const query = `?workspaceId=${WORKSPACE_ID}`;

export const lastAudit = () => mocks.queueAuditEvent.mock.calls.at(-1)?.[0];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.assertCan.mockResolvedValue(undefined);
  mocks.resolveWorkspace.mockImplementation((workspaceId: string) =>
    Promise.resolve({
      workspaceId,
      organizationId: ORG_ID,
    })
  );
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.getIntegrationByType.mockResolvedValue(storedSlack());
  mocks.saveIntegrationKeepingStoredKey.mockResolvedValue(
    storedSlack({ config: { key: STORED_KEY, data: [slackMapping] } })
  );
  mocks.deleteIntegration.mockResolvedValue(storedSlack());
  mocks.validateGoogleSheetsConnection.mockResolvedValue(undefined);
  mocks.getSpreadsheetNameById.mockResolvedValue("Q4 feedback");
  mocks.getSlackChannels.mockResolvedValue([{ id: "C123", name: "feedback" }]);
});

export { mocks };
