import { beforeEach, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import {
  refuseUnlessFeedbackDatasetAccess,
  requireDashboardsAccess,
} from "@/app/api/v3/lib/dashboards-access";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { acquireInFlightSlot } from "@/modules/core/rate-limit/in-flight";
import { runChartQuery } from "@/modules/ee/analysis/lib/run-chart-query";

/**
 * The chart-query budget (ENG-6586): preview and data spend from one 600/min bucket per user or API
 * key, charged inside the operation so REST and MCP share it, and checked before anything else runs.
 */

vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: vi.fn() }));
vi.mock("@/modules/core/rate-limit/in-flight", () => ({
  acquireInFlightSlot: vi.fn(),
  releaseInFlightSlot: vi.fn(),
}));
vi.mock("@/app/api/v3/lib/dashboards-access", () => ({
  requireDashboardsAccess: vi.fn(),
  refuseUnlessFeedbackDatasetAccess: vi.fn(),
}));
vi.mock("../dataset-fields", () => ({ loadDatasetChartFields: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/modules/ee/analysis/lib/dataset-topics", () => ({ getDatasetTopics: vi.fn() }));
vi.mock("../access", () => ({ loadAuthorizedChart: vi.fn() }));
vi.mock("@/modules/ee/analysis/lib/run-chart-query", () => ({ runChartQuery: vi.fn() }));
vi.mock("@/lib/organization/service", () => ({
  getOrganization: vi.fn(() => Promise.resolve({ displayTimeZone: "UTC" })),
}));
vi.mock("@formbricks/logger", () => ({
  logger: {
    withContext: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })),
  },
}));

export const context = {
  authentication: { apiKeyId: "key_1", workspacePermissions: [] } as never,
  requestId: "req",
  instance: "/api/v3/charts",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(applyRateLimit).mockRejectedValue(
    new TooManyRequestsError("Maximum number of requests reached", 30)
  );
});

export const COLLECTED_AT = "FeedbackRecords.collectedAt";
export const internalWorkspaceId = "clws000000000000000000009";
export const organizationId = "clorg00000000000000000001";
export const datasetId = "clds000000000000000000001";
export const access = { workspaceId: internalWorkspaceId, organizationId };
export const BY_SOURCE = { measures: ["FeedbackRecords.count"], dimensions: ["FeedbackRecords.sourceName"] };

/** Two years by the hour: ~17,500 buckets, past the 10,000 limit. */
export const hourlyOver = (dateRange: unknown) => ({
  measures: ["FeedbackRecords.count"],
  timeDimensions: [{ dimension: COLLECTED_AT, granularity: "hour", dateRange }],
});

type TProblem = {
  code: string;
  detail: string;
  invalid_params?: { name: string; reason: string; code?: string }[];
};
export const problemOf = async (response: Response) => (await response.json()) as TProblem;

export const resetDataOperationsMocks = () => {
  vi.mocked(applyRateLimit).mockResolvedValue(undefined as never);
  vi.mocked(acquireInFlightSlot).mockResolvedValue({
    allowed: true,
    slot: { key: "k", member: "m", released: false },
  });
  vi.mocked(requireDashboardsAccess).mockResolvedValue(access);
  vi.mocked(refuseUnlessFeedbackDatasetAccess).mockResolvedValue(null);
  vi.mocked(runChartQuery).mockImplementation(({ query }) =>
    Promise.resolve({
      rows: [{ "FeedbackRecords.sourceName": "Web", "FeedbackRecords.count": 3 }],
      optionLabels: undefined as never,
      fieldLabels: { "FeedbackRecords.count": "Responses" },
      effectiveQuery: query,
    })
  );
};
