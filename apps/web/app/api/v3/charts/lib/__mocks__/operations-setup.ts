import { beforeEach, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import {
  refuseUnlessFeedbackDatasetAccess,
  requireDashboardsAccess,
} from "@/app/api/v3/lib/dashboards-access";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { isNewReleaseWorkEnabled } from "@/lib/upgrade/compatibility";
import { type TChartResourceRow, getChartResourceRow, isFeedbackDatasetGrantable } from "../service";

vi.mock("server-only", () => ({}));

// vitestSetup stubs createHash to a constant; the cursor's filter fingerprint needs the real one.
vi.mock("node:crypto", async (importOriginal) => await importOriginal());

vi.mock("@formbricks/logger", () => ({
  logger: {
    withContext: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })),
  },
}));

vi.mock("@/app/api/v3/lib/dashboards-access", () => ({
  requireDashboardsAccess: vi.fn(),
  refuseUnlessFeedbackDatasetAccess: vi.fn(),
}));

// The chart's dataset adds no fields here; dataset-aware validation is covered by the validator's tests.
vi.mock("../dataset-fields", () => ({ loadDatasetChartFields: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../service", () => ({
  getChartResourceRow: vi.fn(),
  listChartResourceRows: vi.fn(),
  createChartRow: vi.fn(),
  updateChartRow: vi.fn(),
  deleteChartRow: vi.fn(),
  isFeedbackDatasetGrantable: vi.fn(),
}));

vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: vi.fn() }));
vi.mock("@/lib/upgrade/compatibility", () => ({ isNewReleaseWorkEnabled: vi.fn() }));
export const internalWorkspaceId = "clws000000000000000000009";
export const organizationId = "clorg00000000000000000001";
export const datasetId = "clds000000000000000000001";
export const chartId = "clch000000000000000000001";
export const requestId = "req_1";
export const instance = "/api/v3/charts";

export const session = { user: { id: "user_1" } } as unknown as TV3Authentication;
export const access = { workspaceId: internalWorkspaceId, organizationId };
export const VALID_QUERY = { measures: ["FeedbackRecords.count"] };
export const TABLE_QUERY = {
  columns: [{ id: "when", type: "field" as const, field: "FeedbackRecords.collectedAt" }],
};

export const rowOf = (overrides: Partial<TChartResourceRow> = {}): TChartResourceRow => ({
  id: chartId,
  workspaceId: internalWorkspaceId,
  feedbackDirectoryId: datasetId,
  name: "NPS by month",
  type: "bar",
  query: VALID_QUERY,
  config: { showLegend: true },
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-02T00:00:00.000Z"),
  creator: { name: "Ada" },
  widgets: [{ dashboard: { id: "cldb000000000000000000001", name: "Alpha" } }],
  ...overrides,
});

export const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError("prisma failure", { code, clientVersion: "7" });

type TProblem = {
  status: number;
  code: string;
  detail?: string;
  invalid_params?: { name: string; reason: string; code?: string }[];
  details?: Record<string, unknown>;
};
export const problemOf = async (response: Response) => (await response.json()) as TProblem;
export const dataOf = async <T = Record<string, unknown>>(response: Response) =>
  ((await response.json()) as { data: T }).data;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireDashboardsAccess).mockResolvedValue(access);
  vi.mocked(refuseUnlessFeedbackDatasetAccess).mockResolvedValue(null);
  vi.mocked(isNewReleaseWorkEnabled).mockResolvedValue(true);
  vi.mocked(getChartResourceRow).mockResolvedValue(rowOf());
  vi.mocked(isFeedbackDatasetGrantable).mockResolvedValue(true);
});
