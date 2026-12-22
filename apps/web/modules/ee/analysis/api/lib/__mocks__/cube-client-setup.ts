import { vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/modules/ee/audit-logs/lib/request-metadata", () => ({
  UNKNOWN_AUDIT_REQUEST_METADATA: { ipAddress: "unknown", userAgent: "unknown" },
  getAuditRequestMetadata: vi
    .fn()
    .mockResolvedValue({ ipAddress: "203.0.113.7", userAgent: "cube-test-agent" }),
}));

const {
  auditFlags,
  mockGetOrganization,
  mockLoad,
  mockLoggerError,
  mockLoggerWarn,
  mockQueueAuditEventWithoutRequest,
  mockTablePivot,
  mockGetEmbeddedKeysForQuery,
  mockGetAnswerQuestions,
} = vi.hoisted(() => ({
  mockGetEmbeddedKeysForQuery: vi.fn(),
  mockGetAnswerQuestions: vi.fn(),
  auditFlags: { enabled: true },
  mockGetOrganization: vi.fn(),
  mockLoad: vi.fn(),
  mockLoggerError: vi.fn(),
  mockLoggerWarn: vi.fn(),
  mockQueueAuditEventWithoutRequest: vi.fn(),
  mockTablePivot: vi.fn(),
}));

vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  get AUDIT_LOG_ENABLED() {
    return auditFlags.enabled;
  },
}));

vi.mock("@cubejs-client/core", () => ({
  default: vi.fn(() => ({
    load: mockLoad,
  })),
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: mockLoggerError,
    warn: mockLoggerWarn,
  },
}));

vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEventWithoutRequest: mockQueueAuditEventWithoutRequest,
}));

vi.mock("@/lib/organization/service", () => ({
  getOrganization: mockGetOrganization,
}));

vi.mock("@/modules/ee/analysis/lib/dataset-embedded-keys", () => ({
  getEmbeddedKeysForQuery: mockGetEmbeddedKeysForQuery,
}));

vi.mock("@/modules/ee/analysis/charts/lib/answer-questions", () => ({
  getAnswerQuestions: mockGetAnswerQuestions,
}));

export const scopedInput = {
  query: { measures: ["FeedbackRecords.count"] },
  feedbackDirectoryId: "frd-1",
  workspaceId: "workspace-1",
  organizationId: "organization-1",
  actor: { type: "user" as const, id: "user-1" },
  source: "v3.charts.data" as const,
};

/** A stand-in Cube result: `tablePivot` is the mock, and it echoes a query with no time dimension. */
export const stubResultSet = () => ({ tablePivot: mockTablePivot, query: () => ({}), rawData: () => [] });

type TCubeJsMock = {
  mock: { calls: [string, { apiUrl: string }][] };
  (...args: [string, { apiUrl: string }]): unknown;
};

export const getCubeJsMock = async (): Promise<TCubeJsMock> => {
  const cubeModule = (await vi.importMock("@cubejs-client/core")) as { default: TCubeJsMock };
  return cubeModule.default;
};

export {
  auditFlags,
  mockGetAnswerQuestions,
  mockGetEmbeddedKeysForQuery,
  mockGetOrganization,
  mockLoad,
  mockLoggerError,
  mockLoggerWarn,
  mockQueueAuditEventWithoutRequest,
  mockTablePivot,
};
