import type {
  TV3DashboardChartData,
  TV3DashboardFilterFields,
  TV3DashboardFilterValues,
  TV3DashboardResource,
  TV3DashboardWidget,
} from "@/app/api/v3/dashboards/lib/resources";
import { type TApiFile, fetchApiFile } from "@/modules/api/lib/api-file";
import { getApiData } from "@/modules/api/lib/internal-api-client";
import {
  type TDashboardFilterState,
  appendFilterParams,
} from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-state";
import {
  MAX_DASHBOARD_FILTERS,
  type TDashboardFilter,
  type TLockedDashboardFilter,
  type TOpenDashboardFilter,
} from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import { DEFAULT_IMAGE_CONTENT } from "@/modules/ee/analysis/dashboards/lib/widget-blocks";
import type { TDashboardPage, TDashboardWidget } from "@/modules/ee/analysis/types/analysis";
import {
  type TAppChartData,
  type TChartDateRangeInput,
  type TResponseTablePageInput,
  appendResponseTablePage,
  dateRangeSearchParams,
  toAppChart,
  toAppChartData,
} from "./chart-resources";

export const DASHBOARDS_PATH = "/api/v3/dashboards";

/** The query parameter View as (ENG-7484) is carried in, on the dashboard page and on its reads. */
export const VIEW_AS_PARAM = "viewAs";

/** `url` with the page's View as member, if any. */
const withViewAs = (url: string, viewAs?: string | null): string => {
  if (!viewAs) return url;
  return `${url}${url.includes("?") ? "&" : "?"}${VIEW_AS_PARAM}=${encodeURIComponent(viewAs)}`;
};

export const dashboardPath = (dashboardId: string) => `${DASHBOARDS_PATH}/${encodeURIComponent(dashboardId)}`;

/**
 * A dashboard as the page renders it. `updatedAt` stays the server's ISO string: it is what a full save
 * sends back for the stale-check, and a round trip through `Date` would be one more place to lose it.
 */
export type TAppDashboard = Pick<TV3DashboardResource, "id" | "workspaceId" | "name" | "updatedAt"> & {
  filters: TLockedDashboardFilter[];
  /** The filters pinned for everyone, with the defaults each person starts from. The app applies them. */
  openFilters: TOpenDashboardFilter[];
  /** In tab order. */
  pages: TDashboardPage[];
  widgets: TDashboardWidget[];
  /** What the reader's Dashboard Viewer access leaves them (ENG-7478); only on a dashboard read. */
  viewerAccess?: NonNullable<TV3DashboardResource["viewerAccess"]>;
};

/**
 * A widget as the page renders it, narrowed by kind. A chart widget whose chart did not come back (a row
 * the API could not read whole) is dropped by the caller rather than drawn without one.
 */
const toAppDashboardWidget = (dashboardId: string, widget: TV3DashboardWidget): TDashboardWidget | null => {
  const base = {
    id: widget.id,
    dashboardId,
    pageId: widget.pageId,
    layout: widget.layout,
    order: widget.order,
  };
  const { kind } = widget;
  switch (kind) {
    case "chart":
      return widget.chart && widget.chartId
        ? { ...base, kind: "chart", chartId: widget.chartId, chart: toAppChart(widget.chart), content: null }
        : null;
    case "image":
      return {
        ...base,
        kind: "image",
        chartId: null,
        chart: null,
        content: widget.content && "fit" in widget.content ? widget.content : { ...DEFAULT_IMAGE_CONTENT },
      };
    case "text":
      return {
        ...base,
        kind: "text",
        chartId: null,
        chart: null,
        content:
          widget.content && "headline" in widget.content ? widget.content : { headline: "", description: "" },
      };
    case "separator":
      return { ...base, kind: "separator", chartId: null, chart: null, content: null };
  }
  throw new Error("Unhandled dashboard widget kind", { cause: kind satisfies never });
};

export const requireAppWidget = (dashboardId: string, widget: TV3DashboardWidget): TDashboardWidget => {
  const app = toAppDashboardWidget(dashboardId, widget);
  if (!app) throw new Error("The widget has no chart.");
  return app;
};

export const toAppDashboard = (resource: TV3DashboardResource): TAppDashboard => ({
  id: resource.id,
  workspaceId: resource.workspaceId,
  name: resource.name,
  updatedAt: resource.updatedAt,
  filters: resource.filters,
  // A response of the previous release, during a rolling upgrade, has none.
  openFilters: resource.openFilters ?? [],
  pages: resource.pages,
  viewerAccess: resource.viewerAccess,
  widgets: resource.widgets.flatMap((widget) => {
    const app = toAppDashboardWidget(resource.id, widget);
    return app ? [app] : [];
  }),
});

export const getDashboard = async (
  dashboardId: string,
  signal?: AbortSignal,
  viewAs?: string | null
): Promise<TAppDashboard> =>
  toAppDashboard(
    await getApiData<TV3DashboardResource>(withViewAs(dashboardPath(dashboardId), viewAs), {
      signal,
    })
  );

/** A chart's rows read through its dashboard, and the picked filters its dataset cannot be narrowed by. */
export type TAppDashboardChartData = TAppChartData & {
  unfilterableFilters: TV3DashboardChartData["unfilterableFilters"];
};

/** The dashboard date range and filters a dashboard-bound read is set to. */
const dashboardReadParams = (
  dateRange: TChartDateRangeInput | undefined,
  filters: readonly TDashboardFilterState[] | undefined
): URLSearchParams => appendFilterParams(dateRangeSearchParams(dateRange), filters ?? []);

/**
 * A widget's rows through its dashboard (ADR-0002): the dashboard date range replaces the chart's own, and
 * each filter is ANDed onto its saved filters.
 */
export const getDashboardChartData = async ({
  dashboardId,
  viewAs,
  chartId,
  dateRange,
  filters,
  sort,
  cursor,
  signal,
}: TResponseTablePageInput & {
  dashboardId: string;
  viewAs?: string | null;
  chartId: string;
  dateRange?: TChartDateRangeInput;
  filters?: readonly TDashboardFilterState[];
  signal?: AbortSignal;
}): Promise<TAppDashboardChartData> => {
  const search = appendResponseTablePage(dashboardReadParams(dateRange, filters), {
    sort,
    cursor,
  }).toString();
  const base = `${dashboardPath(dashboardId)}/charts/${encodeURIComponent(chartId)}/data`;
  const url = withViewAs(search ? `${base}?${search}` : base, viewAs);
  const data = await getApiData<TV3DashboardChartData>(url, { signal });
  return { ...toAppChartData(data), unfilterableFilters: data.unfilterableFilters };
};

/** The dashboard's data as an Excel file, read with the date range and filters its charts are read with. */
export const fetchDashboardExport = ({
  dashboardId,
  viewAs,
  dateRange,
  filters,
  signal,
}: {
  dashboardId: string;
  viewAs?: string | null;
  dateRange?: TChartDateRangeInput;
  filters?: readonly TDashboardFilterState[];
  signal?: AbortSignal;
}): Promise<TApiFile> => {
  const search = dashboardReadParams(dateRange, filters).toString();
  const base = `${dashboardPath(dashboardId)}/export`;
  return fetchApiFile(withViewAs(search ? `${base}?${search}` : base, viewAs), {
    fallbackFileName: "dashboard.xlsx",
    signal,
  });
};

/**
 * Up to 100 values a field offers on a dashboard, narrowed by the date range, the `filters` already applied
 * and `search`. The field is asked as the first filter of the request, `f1`, with no values of its own.
 */
export const listDashboardFilterValues = async ({
  dashboardId,
  viewAs,
  field,
  operator,
  dateRange,
  filters,
  search,
  signal,
}: {
  dashboardId: string;
  viewAs?: string | null;
  field: string;
  operator: TDashboardFilter["operator"];
  dateRange?: TChartDateRangeInput;
  filters?: readonly TDashboardFilterState[];
  search?: string;
  signal?: AbortSignal;
}): Promise<TV3DashboardFilterValues> => {
  // The listed filter counts towards the limit of a read, so with a full bar the last one is left out: the
  // list is then a little wider, rather than refused.
  const others = (filters ?? []).slice(0, MAX_DASHBOARD_FILTERS - 1);
  const params = dashboardReadParams(dateRange, [{ field, operator, values: [] }, ...others]);
  if (search) params.set("search", search);
  const query = params.toString();
  const base = `${dashboardPath(dashboardId)}/filters/f1/values`;
  return getApiData<TV3DashboardFilterValues>(withViewAs(query ? `${base}?${query}` : base, viewAs), {
    signal,
  });
};

/**
 * The embedded-data fields a filter on the dashboard can use: the keys of the Feedback Datasets its charts
 * read. A dashboard-bound read, so it answers a Dashboard viewer too, whom the field catalog refuses.
 */
export const listDashboardFilterFields = async (
  dashboardId: string,
  signal?: AbortSignal,
  viewAs?: string | null
): Promise<TV3DashboardFilterFields> =>
  getApiData<TV3DashboardFilterFields>(withViewAs(`${dashboardPath(dashboardId)}/filter-fields`, viewAs), {
    signal,
  });
