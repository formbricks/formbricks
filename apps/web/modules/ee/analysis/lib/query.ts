import type { InfiniteData } from "@tanstack/react-query";
import type { TDashboardFilterState } from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-state";
import type {
  TAppChart,
  TAppDashboardListItem,
  TChartDateRangeInput,
  TChartListFilters,
  TDashboardListFilters,
  TV3ListPage,
} from "./api-client";

/** Query keys for the analysis module. Invalidate by the broad keys after a write; read by the narrow. */
export const chartKeys = {
  all: ["charts"] as const,
  lists: () => [...chartKeys.all, "list"] as const,
  list: (input: { workspaceId: string; limit: number } & TChartListFilters) =>
    [...chartKeys.lists(), input] as const,
  details: () => [...chartKeys.all, "detail"] as const,
  detail: (chartId: string) => [...chartKeys.details(), chartId] as const,
  /** Every chart's data; a chart edit invalidates the lot, since dashboards render it in many places. */
  allData: () => [...chartKeys.all, "data"] as const,
  data: (chartId: string, dateRange: TChartDateRangeInput | null) =>
    [...chartKeys.allData(), chartId, dateRange] as const,
  /** A widget's data read through its dashboard: also keyed by the dashboard and the filters. */
  dashboardData: (
    dashboardId: string,
    chartId: string,
    dateRange: TChartDateRangeInput | null,
    filters: readonly TDashboardFilterState[]
  ) => [...chartKeys.allData(), chartId, dateRange, { dashboardId, filters }] as const,
  /** A field's stored values, by search: what a filter's value pick-list lists (`chartFieldValuesQuery`). */
  fieldValues: (workspaceId: string, datasetId: string, field: string, search: string) =>
    ["dimensionValues", workspaceId, datasetId, field, search] as const,
};

export const dashboardKeys = {
  /** Keep ordinary reads under the keys updated by writes. View as gets its own entries. */
  forViewer: (key: readonly unknown[], viewAs?: string | null) =>
    viewAs ? ([...key, { viewAs }] as const) : key,
  all: ["dashboards"] as const,
  lists: () => [...dashboardKeys.all, "list"] as const,
  list: (input: { workspaceId: string; limit: number } & TDashboardListFilters) =>
    [...dashboardKeys.lists(), input] as const,
  /** The workspace's dashboards as a picker offers them: one plain page, not an infinite list. */
  options: (workspaceId: string) => [...dashboardKeys.lists(), "options", workspaceId] as const,
  details: () => [...dashboardKeys.all, "detail"] as const,
  detail: (dashboardId: string) => [...dashboardKeys.details(), dashboardId] as const,
  /** Whether this person may limit the dashboard's pages to teams, and the teams to show (ENG-7481). */
  pageAccess: (dashboardId: string) => [...dashboardKeys.detail(dashboardId), "pageAccess"] as const,
  /**
   * The embedded-data fields a dashboard's filters can use; under the dashboard's detail key so a widget
   * change refreshes it, and keyed by its charts' datasets so a chart moved to another dataset does too.
   */
  filterFields: (dashboardId: string, datasetIds: readonly string[]) =>
    [...dashboardKeys.detail(dashboardId), "filterFields", datasetIds] as const,
  /**
   * One search of a field's value list on a dashboard; under the chart data keys so a chart edit refreshes
   * it too.
   */
  filterValues: (
    dashboardId: string,
    context: {
      dateRange: TChartDateRangeInput | null;
      filters: readonly TDashboardFilterState[];
      search: string;
      field: string;
      operator: string;
    }
  ) => [...chartKeys.allData(), "filterValues", dashboardId, context] as const,
};

export const flattenPages = <T>(data?: InfiniteData<TV3ListPage<T>>): T[] =>
  data?.pages.flatMap((page) => page.data) ?? [];

export type TChartListPage = TV3ListPage<TAppChart>;
export type TDashboardListPage = TV3ListPage<TAppDashboardListItem>;
