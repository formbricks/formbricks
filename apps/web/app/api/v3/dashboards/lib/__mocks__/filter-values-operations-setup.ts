import { beforeEach, vi } from "vitest";
import type { TChartQuery } from "@formbricks/types/analysis";
import {
  applyV3OperationRateLimit,
  reserveV3OperationRateLimit,
} from "@/app/api/v3/lib/operation-rate-limit";
import { cache } from "@/lib/cache";
import { executeTenantScopedQuery } from "@/modules/ee/analysis/api/lib/cube-client";
import { encodeFilterRule } from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-rules";
import type { TDashboardFilter } from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import { getDatasetFieldMatcher } from "@/modules/ee/analysis/dashboards/lib/dataset-fields";
import { authorizeDashboardRead } from "../chart-data-operations";
import { refuseUnlessDashboardDatasetReadable } from "../dashboard-read-access";
import { listV3DashboardFilterValues } from "../filter-values-operations";
import { ZV3DashboardFilterValuesQuery } from "../schemas";

/**
 * The value-list operation with its collaborators faked: which lists it refuses before Cube (C1, C6, C9),
 * how its cache key moves with the charts (S7), how many Cube queries one list may take (C8), and the
 * two steps a top-N chart takes (S6).
 */

vi.mock("server-only", () => ({}));
// The unit setup fakes hashing; the key's digest is what this suite checks, so hash for real.
vi.mock("node:crypto", async (importOriginal) => await importOriginal());
vi.mock("../service", () => ({
  getDashboardChartsRow: vi.fn(),
  keepChartsOnPages: <TRow>(row: TRow) => row,
}));
vi.mock("../dashboard-read-access", () => ({
  keepChartsOfReadableDatasets: vi.fn(<TRow>(row: TRow) => Promise.resolve(row)),
  refuseUnlessDashboardDatasetReadable: vi.fn(),
  getReadablePageIdsCached: vi.fn((_access: unknown, _row: unknown, pageIds: string[]) =>
    Promise.resolve(new Set(pageIds))
  ),
}));
vi.mock("@/modules/ee/dashboard-access/lib/viewer-data-access", () => ({
  getViewerAccessClaimForDataset: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("@/app/api/v3/lib/dashboards-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/api/v3/lib/dashboards-access")>()),
  requireDashboardsAccess: vi.fn(),
}));
vi.mock("../chart-data-operations", () => ({
  authorizeDashboardRead: vi.fn(),
}));
vi.mock("@/app/api/v3/lib/operation-rate-limit", () => ({
  applyV3OperationRateLimit: vi.fn(() => Promise.resolve(null)),
  getV3RateLimitPrincipal: vi.fn(() => "clus000000000000000000001"),
  reserveV3OperationRateLimit: vi.fn(() => Promise.resolve({ settle: settleMock })),
}));
vi.mock("@/app/api/v3/charts/lib/query-run", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/api/v3/charts/lib/query-run")>()),
  holdChartQuerySlot: vi.fn(async (_context: unknown, run: () => Promise<unknown>) => ({
    value: await run(),
  })),
  getOrganizationReportingTimeZone: vi.fn(() => Promise.resolve("UTC")),
}));
vi.mock("@/lib/cache", () => ({ cache: { get: vi.fn(), set: vi.fn(), tryLock: vi.fn(), del: vi.fn() } }));
const { settleMock } = vi.hoisted(() => ({ settleMock: vi.fn(() => Promise.resolve(undefined)) }));
vi.mock("@/modules/ee/analysis/api/lib/cube-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/analysis/api/lib/cube-client")>()),
  executeTenantScopedQuery: vi.fn(),
}));
vi.mock("@/modules/ee/analysis/dashboards/lib/dataset-fields", () => ({ getDatasetFieldMatcher: vi.fn() }));
vi.mock("@/modules/ee/analysis/charts/lib/option-grouping", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/analysis/charts/lib/option-grouping")>()),
  resolveDatasetValueLabels: vi.fn(() => Promise.resolve({})),
}));
vi.mock("@/modules/ee/analysis/lib/dataset-embedded-keys", () => ({
  getEmbeddedKeysForQuery: vi.fn(() => Promise.resolve(["Plan"])),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })) },
}));

export const SOURCE = "FeedbackRecords.sourceName";
const SCORE = "FeedbackRecords.valueNumber";
export const COUNT = "FeedbackRecords.count";
export const filterId = (n: number) => `f${n}`;
export const SOURCE_FILTER: TDashboardFilter = {
  id: filterId(1),
  field: SOURCE,
  operator: "equals",
  label: "Source",
};
export const SCORE_FILTER: TDashboardFilter = {
  id: filterId(2),
  field: SCORE,
  operator: "gt",
  label: "Score",
};
export const TEXT_FILTER: TDashboardFilter = {
  id: filterId(3),
  field: "FeedbackRecords.valueText",
  operator: "equals",
  label: "Text",
};

const context = {
  authentication: { user: { id: "user_1" } } as never,
  requestId: "req",
  instance: "/api/v3/dashboards",
};

export const chartOf = (
  n: number,
  query: TChartQuery,
  datasetId = "clds000000000000000000001",
  updatedAt?: Date
) => ({
  chart: {
    id: `clch${String(n).padStart(21, "0")}`,
    type: "bar",
    query,
    feedbackDirectoryId: datasetId,
    updatedAt: updatedAt ?? new Date("2026-11-01T00:00:00Z"),
  },
});

// `filters` is what the dashboard stores: the filters an editor locked, with their values. None by default.
export const rowWith = (widgets: ReturnType<typeof chartOf>[], filters: unknown[] = []) => ({
  id: "cldb000000000000000000001",
  workspaceId: "clws000000000000000000001",
  updatedAt: new Date("2026-11-02T00:00:00Z"),
  filters,
  widgets,
});

// The filters belong to the request: the three of the dashboard these tests are about.
const RULES = Object.fromEntries(
  [SOURCE_FILTER, SCORE_FILTER, TEXT_FILTER].map((filter) => [
    `filter[${filter.id}]`,
    encodeFilterRule(filter),
  ])
);

export const list = (filter: string, params: Record<string, string | string[]> = {}) =>
  listV3DashboardFilterValues({
    dashboardId: "cldb000000000000000000001",
    filterId: filter,
    query: ZV3DashboardFilterValuesQuery.parse({ ...RULES, ...params }),
    ...context,
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(authorizeDashboardRead).mockResolvedValue({
    workspaceId: "clws000000000000000000009",
    organizationId: "clorg00000000000000000001",
  });
  vi.mocked(refuseUnlessDashboardDatasetReadable).mockResolvedValue(null);
  vi.mocked(getDatasetFieldMatcher).mockResolvedValue(() => true);
  vi.mocked(cache.get).mockResolvedValue({ ok: true, data: null } as never);
  vi.mocked(cache.set).mockResolvedValue({ ok: true } as never);
  vi.mocked(cache.tryLock).mockResolvedValue({ ok: true, data: true } as never);
  vi.mocked(cache.del).mockResolvedValue({ ok: true } as never);
  vi.mocked(applyV3OperationRateLimit).mockResolvedValue(null);
  vi.mocked(reserveV3OperationRateLimit).mockResolvedValue({ settle: settleMock });
  vi.mocked(executeTenantScopedQuery).mockResolvedValue([] as never);
});

export { settleMock };
