import { vi } from "vitest";

const { mockAuthenticateRequest, mockGetSession } = vi.hoisted(() => ({
  mockAuthenticateRequest: vi.fn(),
  mockGetSession: vi.fn(),
}));

const { mockQueueAuditEvent, mockBuildAuditLogBaseObject } = vi.hoisted(() => ({
  mockQueueAuditEvent: vi.fn(() => Promise.resolve()),
  mockBuildAuditLogBaseObject: vi.fn((action: string, targetType: string, apiUrl: string) => ({
    action,
    targetType,
    userId: "unknown",
    targetId: "unknown",
    organizationId: "unknown",
    status: "failure",
    oldObject: undefined,
    newObject: undefined,
    userType: "api",
    apiUrl,
  })),
}));

const { mockLoggerWarn, mockLoggerError } = vi.hoisted(() => ({
  mockLoggerWarn: vi.fn(),
  mockLoggerError: vi.fn(),
}));

vi.mock("@/modules/auth/lib/session", () => ({
  getSession: mockGetSession,
}));

vi.mock("@/app/api/v1/auth", () => ({
  authenticateRequest: mockAuthenticateRequest,
}));

vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEvent: mockQueueAuditEvent,
}));

vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: mockBuildAuditLogBaseObject,
}));

vi.mock("@/app/lib/api/api-error-reporter", () => ({ reportApiError: vi.fn() }));
vi.mock("@formbricks/logger", () => ({
  logger: {
    withContext: vi.fn(() => ({
      error: mockLoggerError,
      warn: mockLoggerWarn,
    })),
  },
}));

export const resetApiWrapperMocks = () => {
  vi.resetAllMocks();
  mockGetSession.mockResolvedValue(null);
  mockAuthenticateRequest.mockResolvedValue(null);
};

export { mockAuthenticateRequest, mockGetSession, mockLoggerWarn, mockQueueAuditEvent };
