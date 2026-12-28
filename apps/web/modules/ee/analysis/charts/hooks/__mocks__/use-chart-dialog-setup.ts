import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook as renderHookBase } from "@testing-library/react";
import { type ReactNode, createElement } from "react";
import { vi } from "vitest";
import type { TAppChart, TAppChartData } from "@/modules/ee/analysis/lib/api-client";
import type { AnalyticsResponse } from "@/modules/ee/analysis/types/analysis";

/** The dialog invalidates the chart queries after a save, so it renders inside a query client. */
export const renderHook = <T>(callback: () => T) => {
  const queryClient = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  return renderHookBase(callback, { wrapper });
};

const {
  mockCreateChart,
  mockUpdateChart,
  mockDeleteChart,
  mockGetChart,
  mockGetChartData,
  mockAddDashboardWidget,
  mockToastSuccess,
  mockToastError,
} = vi.hoisted(() => ({
  mockCreateChart: vi.fn<() => Promise<{ id: string }>>(),
  mockUpdateChart: vi.fn<(id: string, update: unknown) => Promise<{ id: string }>>(),
  mockDeleteChart: vi.fn<() => Promise<void>>(),
  mockGetChart: vi.fn<(id: string) => Promise<Partial<TAppChart>>>(),
  mockGetChartData: vi.fn<(input: { chartId: string }) => Promise<TAppChartData>>(),
  mockAddDashboardWidget: vi.fn<() => Promise<{ id: string }>>(),
  mockToastSuccess: vi.fn<(message: string) => void>(),
  mockToastError: vi.fn<(message: string) => void>(),
}));

export const mockRouterPush = vi.fn();
export const mockRouterRefresh = vi.fn();

vi.mock("@/modules/ee/analysis/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/analysis/lib/api-client")>()),
  createChart: mockCreateChart,
  updateChart: mockUpdateChart,
  getChart: mockGetChart,
  getChartData: mockGetChartData,
  addDashboardWidget: mockAddDashboardWidget,
  deleteChart: mockDeleteChart,
}));

vi.mock("@/modules/ee/analysis/charts/lib/chart-utils", () => ({
  resolveChartType: (type: string) => type,
}));

vi.mock("react-hot-toast", () => ({
  default: {
    success: mockToastSuccess,
    error: mockToastError,
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

export const { useChartDialog } = await import("../use-chart-dialog");

export const WORKSPACE_ID = "ws-123";
export const DIRECTORY_ID = "frd-1";
export const CHART_ID = "chart-1";
export const NEW_CHART_ID = "chart-new";
export const DASHBOARD_ID = "dash-1";

export const baseProps = {
  open: true,
  onOpenChange: vi.fn(),
  workspaceId: WORKSPACE_ID,
  directories: [{ id: DIRECTORY_ID, name: "Dir 1" }],
};

export const sampleChartData: AnalyticsResponse = {
  query: { measures: ["FeedbackRecords.count"] },
  chartType: "bar",
  data: [],
};

export const setHookReady = (
  result: { current: ReturnType<typeof useChartDialog> },
  withChartData = true
) => {
  act(() => {
    if (withChartData) {
      result.current.handleChartGenerated(sampleChartData);
    }
    result.current.setChartName("My Chart");
  });
};

export {
  mockAddDashboardWidget,
  mockCreateChart,
  mockDeleteChart,
  mockGetChart,
  mockGetChartData,
  mockToastError,
  mockToastSuccess,
  mockUpdateChart,
};
