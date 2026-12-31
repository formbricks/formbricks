// PROTOTYPE (ENG-8637), throwaway. The module mocks of `app/api/internal/languages/__mocks__/route-setup.ts`,
// minus the request builders: each port's test builds requests its own way. Import this first in a test.
import { beforeEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  assertCan: vi.fn(),
  can: vi.fn(),
  getWorkspaceLanguages: vi.fn(),
  getSession: vi.fn(),
  resolveWorkspace: vi.fn(),
  getOrganizationIdFromWorkspaceId: vi.fn(),
  getWorkspaceIdFromLanguageId: vi.fn(),
  applyRateLimit: vi.fn(),
  queueAuditEvent: vi.fn(),
  capturePostHogEvent: vi.fn(),
  language: {
    createLanguage: vi.fn(),
    deleteLanguage: vi.fn(),
    getLanguage: vi.fn(),
    getSurveysUsingGivenLanguage: vi.fn(),
    updateLanguage: vi.fn(),
  },
}));

vi.mock("@/lib/authorization", () => ({ assertCan: mocks.assertCan, can: mocks.can }));
vi.mock("@/modules/survey/editor/lib/workspace", () => ({
  getWorkspaceLanguages: mocks.getWorkspaceLanguages,
}));
vi.mock("@/app/api/v3/lib/workspace-context", () => ({ resolveV3WorkspaceContext: mocks.resolveWorkspace }));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: mocks.getOrganizationIdFromWorkspaceId,
  getWorkspaceIdFromLanguageId: mocks.getWorkspaceIdFromLanguageId,
}));
vi.mock("@/lib/language/service", () => mocks.language);
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: mocks.capturePostHogEvent }));
vi.mock("@/lib/survey/visibility/actor-context", () => ({ getUserVisibleSurveyWhere: vi.fn() }));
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
export const WORKSPACE_ID = "clwork1111111111111111111";
export const ORG_ID = "clorg11111111111111111111";
export const LANGUAGE_ID = "cllang1111111111111111111";
export const CREATED_AT = new Date("2026-10-01T10:00:00.000Z");
export const BASE_URL = "http://localhost/api/internal/languages";
export const SAME_ORIGIN = { "sec-fetch-site": "same-origin" };

export const row = (overrides: Record<string, unknown> = {}) => ({
  id: LANGUAGE_ID,
  code: "de-DE",
  alias: null,
  workspaceId: WORKSPACE_ID,
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.assertCan.mockResolvedValue(undefined);
  mocks.can.mockResolvedValue(true);
  mocks.resolveWorkspace.mockImplementation((workspaceId: string) =>
    Promise.resolve({ workspaceId, organizationId: ORG_ID })
  );
  mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue(ORG_ID);
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.getWorkspaceLanguages.mockResolvedValue([row()]);
  mocks.language.createLanguage.mockResolvedValue(row());
});

export { mocks };
