import { beforeEach, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { requireDashboardsAccess } from "@/app/api/v3/lib/dashboards-access";
import { problemForbidden } from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { findUnknownEmbeddedFilterFields } from "../embedded-filter-fields";
import { type TDashboardResourceRow } from "../service";

vi.mock("server-only", () => ({}));
// vitestSetup fakes createHash; the cursor's filter fingerprint needs the real one to round-trip.
vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("@formbricks/database", () => ({ prisma: {} }));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })) },
}));
vi.mock("@/app/api/v3/lib/dashboards-access", () => ({
  requireDashboardsAccess: vi.fn(),
  refuseUnlessFeedbackDatasetAccess: vi.fn(),
  getDashboardReadSubject: vi.fn(() => null),
  getViewerAccessReader: vi.fn(() => null),
  queueViewedAsAudit: vi.fn(() => Promise.resolve(undefined)),
}));
vi.mock("../dashboard-read-access", () => ({
  refuseUnlessDashboardOpenable: vi.fn(() => Promise.resolve(null)),
  getReadablePageIds: vi.fn((_access: unknown, pageIds: string[]) => Promise.resolve(new Set(pageIds))),
  createViewerDashboardListScope: vi.fn(),
  limitEmbeddedChartDashboards: vi.fn((_access: unknown, widgets: unknown[]) => Promise.resolve(widgets)),
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEventBackground: vi.fn() }));
vi.mock("@/modules/ee/dashboard-access/lib/viewer-data-access", () => ({
  getViewerAccessSummary: vi.fn(() => Promise.resolve({ status: "unrestricted", chips: [] })),
}));
vi.mock("../embedded-filter-fields", () => ({ findUnknownEmbeddedFilterFields: vi.fn() }));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: vi.fn() }));
vi.mock("../service", () => ({
  createDashboardRow: vi.fn(),
  deleteDashboardRow: vi.fn(),
  duplicateDashboardRow: vi.fn(),
  getDashboardResourceRow: vi.fn(),
  getDashboardWorkspaceRow: vi.fn(),
  listDashboardRows: vi.fn(),
  listReadableDashboardRows: vi.fn(),
  renameDashboardRow: vi.fn(),
}));
vi.mock("../replace-service", () => ({ replaceDashboardRow: vi.fn() }));
vi.mock("../page-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../page-access")>()),
  canManageDashboardAccess: vi.fn(() => Promise.resolve(false)),
}));

export const WORKSPACE_ID = "clws000000000000000000001";
export const ORGANIZATION_ID = "clor000000000000000000001";
export const DASHBOARD_ID = "clda000000000000000000001";
export const WIDGET_A = "clwi000000000000000000001";
export const CHART_ID = "clch000000000000000000001";
export const PAGE_ID = "clpg000000000000000000001";
export const USER_ID = "clus000000000000000000001";
export const REQUEST_ID = "req_1";
export const INSTANCE = "/api/v3/dashboards";

export const session = { user: { id: USER_ID } } as never;
export const contextOf = (authentication: never = session) => ({
  authentication,
  requestId: REQUEST_ID,
  instance: INSTANCE,
});

export const granted = { workspaceId: WORKSPACE_ID, organizationId: ORGANIZATION_ID };
export const refused = () => problemForbidden(REQUEST_ID, undefined, INSTANCE);

export const prismaError = (code: PrismaErrorType) =>
  new Prisma.PrismaClientKnownRequestError("prisma", { code, clientVersion: "test" });
export const uniqueViolation = () => prismaError(PrismaErrorType.UniqueConstraintViolation);

const chartRow = {
  id: CHART_ID,
  workspaceId: WORKSPACE_ID,
  feedbackDirectoryId: "clds000000000000000000001",
  name: "NPS",
  type: "bar",
  query: { measures: ["FeedbackRecords.count"] },
  config: {},
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-02T00:00:00.000Z"),
  creator: null,
  widgets: [{ dashboard: { id: DASHBOARD_ID, name: "Board" } }],
};

export const dashboardRow = (overrides: Partial<TDashboardResourceRow> = {}): TDashboardResourceRow =>
  ({
    id: DASHBOARD_ID,
    workspaceId: WORKSPACE_ID,
    name: "Board",
    createdAt: new Date("2026-02-01T00:00:00.000Z"),
    updatedAt: new Date("2026-02-02T00:00:00.000Z"),
    creator: { name: "Editor" },
    pages: [{ id: PAGE_ID, name: "Overview", order: 0, teamLimited: false, teamLimits: [] }],
    widgets: [
      {
        id: WIDGET_A,
        pageId: PAGE_ID,
        kind: "chart",
        chartId: CHART_ID,
        content: null,
        layout: { x: 0, y: 0, w: 6, h: 4 },
        order: 0,
        chart: chartRow,
      },
    ],
    ...overrides,
  }) as TDashboardResourceRow;

export const auditLog = () => ({}) as TV3AuditLog;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireDashboardsAccess).mockResolvedValue(granted);
  vi.mocked(findUnknownEmbeddedFilterFields).mockResolvedValue([]);
});
