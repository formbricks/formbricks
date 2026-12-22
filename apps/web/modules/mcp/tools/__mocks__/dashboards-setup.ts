import { beforeEach, vi } from "vitest";
import { ApiKeyPermission } from "@formbricks/database/prisma";
import { previewV3Chart } from "@/app/api/v3/charts/lib/data-operations";
import { getV3ChartFieldCatalog } from "@/app/api/v3/charts/lib/field-operations";
import { createV3Chart, getV3Chart, listV3Charts, updateV3Chart } from "@/app/api/v3/charts/lib/operations";
import { successResponse } from "@/app/api/v3/lib/response";
import { registerDashboardTools } from "../dashboards";

vi.mock("@/app/api/v3/charts/lib/field-operations", () => ({
  getV3ChartFieldCatalog: vi.fn(),
  listV3ChartFieldValues: vi.fn(),
}));
vi.mock("@/app/api/v3/charts/lib/operations", () => ({
  createV3Chart: vi.fn(),
  getV3Chart: vi.fn(),
  listV3Charts: vi.fn(),
  updateV3Chart: vi.fn(),
}));
vi.mock("@/app/api/v3/charts/lib/duplicate-operations", () => ({ duplicateV3Chart: vi.fn() }));
vi.mock("@/app/api/v3/charts/lib/data-operations", () => ({
  getV3ChartData: vi.fn(),
  previewV3Chart: vi.fn(),
}));
vi.mock("@/app/api/v3/dashboards/lib/chart-data-operations", () => ({
  getV3DashboardChartData: vi.fn(),
}));
vi.mock("@/app/api/v3/dashboards/lib/filter-fields-operations", () => ({
  listV3DashboardFilterFields: vi.fn(),
}));
vi.mock("@/app/api/v3/dashboards/lib/filter-values-operations", () => ({
  listV3DashboardFilterValues: vi.fn(),
}));
vi.mock("@/app/api/v3/dashboards/lib/operations", () => ({
  createV3Dashboard: vi.fn(),
  duplicateV3Dashboard: vi.fn(),
  getV3Dashboard: vi.fn(),
  listV3Dashboards: vi.fn(),
  renameV3Dashboard: vi.fn(),
  setV3DashboardFilters: vi.fn(),
  updateV3DashboardLayout: vi.fn(),
}));
vi.mock("@/app/api/v3/dashboards/lib/page-operations", () => ({
  createV3DashboardPage: vi.fn(),
  deleteV3DashboardPage: vi.fn(),
  updateV3DashboardPage: vi.fn(),
}));
vi.mock("@/app/api/v3/dashboards/lib/widget-operations", () => ({
  addV3DashboardWidget: vi.fn(),
  removeV3DashboardWidget: vi.fn(),
  updateV3DashboardWidget: vi.fn(),
}));
vi.mock("../chart-time-zone", () => ({ getMcpChartReportingTimeZone: vi.fn() }));
vi.mock("@/app/api/v3/lib/audit", () => ({
  buildV3AuditLog: vi.fn(),
  queueV3AuditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })) },
}));

export const WORKSPACE_ID = "clws000000000000000000001";
export const DATASET_ID = "clds000000000000000000001";
export const CHART_ID = "clch000000000000000000001";
export const DASHBOARD_ID = "cldb000000000000000000001";
export const WIDGET_ID = "clwg000000000000000000001";

const authInfoWith = (scopes: string[], dashboardViewerOnly = false) => ({
  token: "key_1",
  clientId: "key_1",
  scopes,
  extra: {
    formbricksAuthentication: {
      type: "apiKey" as const,
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: true, write: true } },
      workspacePermissions: [
        { workspaceId: WORKSPACE_ID, workspaceName: "W", permission: ApiKeyPermission.manage },
      ],
    },
    requestId: "req_tool",
    ...(dashboardViewerOnly ? { dashboardViewerOnly: true } : {}),
  },
});

type TRegisteredTool = {
  config: Record<string, unknown>;
  handler: (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
};

export const createToolServer = () => {
  const tools = new Map<string, TRegisteredTool>();
  const server = {
    registerTool: vi.fn((name: string, config: Record<string, unknown>, handler: never) => {
      tools.set(name, { config, handler });
    }),
  };
  registerDashboardTools(server as never);
  return tools;
};

/**
 * Dashboard and widget writes answer with charts on their widgets, so they need Charts: Read
 * (`dashboards:read`) as well, as `get_dashboard` does.
 */
export const DASHBOARD_WRITE_SCOPES = ["dashboards:read", "dashboards:write"];

export const call = async (name: string, input: unknown, scopes: string[], dashboardViewerOnly = false) => {
  const tool = createToolServer().get(name);
  if (!tool) throw new Error(`${name} is not registered`);
  return await tool.handler(input, {
    http: { authInfo: authInfoWith(scopes, dashboardViewerOnly) },
    mcpReq: { method: "tools/call" },
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getV3ChartFieldCatalog).mockResolvedValue(
    successResponse({ fields: [], datePresets: [] }, { requestId: "req" })
  );
  vi.mocked(listV3Charts).mockResolvedValue(successResponse([], { requestId: "req" }));
  vi.mocked(getV3Chart).mockResolvedValue(successResponse({}, { requestId: "req" }));
  vi.mocked(previewV3Chart).mockResolvedValue(successResponse({}, { requestId: "req" }));
  vi.mocked(createV3Chart).mockResolvedValue(successResponse({}, { requestId: "req" }));
  vi.mocked(updateV3Chart).mockResolvedValue(successResponse({}, { requestId: "req" }));
});
