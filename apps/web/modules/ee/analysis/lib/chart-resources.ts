import type { TChartQuery } from "@formbricks/types/analysis";
import type {
  TV3ChartComparison,
  TV3ChartData,
  TV3ChartResource,
  TV3KeyDrivers,
  TV3ResponseTable,
} from "@/app/api/v3/charts/lib/resources";
import type { TResponseTableSort } from "@/modules/ee/analysis/lib/response-table/query";
import type { TChartDataRow, TChartWithCreator } from "@/modules/ee/analysis/types/analysis";

/**
 * A chart as the app's components use it. The public resource names its Feedback Dataset `datasetId`;
 * the builder and the rest of the analysis module still call it `feedbackDirectoryId`, so the translation
 * happens once, here at the boundary, instead of in every component.
 */
export type TAppChart = TChartWithCreator & { dashboards: TV3ChartResource["dashboards"] };

export const toAppChart = (resource: TV3ChartResource): TAppChart => ({
  id: resource.id,
  name: resource.name,
  type: resource.type,
  query: resource.query,
  config: resource.config,
  feedbackDirectoryId: resource.datasetId,
  createdAt: new Date(resource.createdAt),
  updatedAt: new Date(resource.updatedAt),
  creator: resource.creator,
  dashboards: resource.dashboards,
});

/** A chart query's result as the renderers take it. */
export type TAppChartData = {
  rows: TChartDataRow[];
  /** Absent rather than empty, as the renderers expect: an empty map would still read as "present". */
  optionLabels?: Record<string, string>;
  fieldLabels?: Record<string, string>;
  memberLabels?: Record<string, string>;
  /** The query as it ran, after option grouping: what the rows' keys follow. */
  query: TChartQuery;
  /** A Big number's earlier value, when the chart compares with one (ENG-8562). */
  comparison?: TV3ChartComparison;
  /** A Response table's columns, order and paging; its `rows` are then keyed by column (ENG-8564). */
  table?: TV3ResponseTable;
  /** How to read the rows of a Key drivers chart (ENG-8565). */
  keyDrivers?: TV3KeyDrivers;
};

const presentOrUndefined = (labels: Record<string, string> | undefined) =>
  labels && Object.keys(labels).length > 0 ? labels : undefined;

export const toAppChartData = (data: TV3ChartData): TAppChartData => ({
  rows: data.rows,
  optionLabels: presentOrUndefined(data.optionLabels),
  fieldLabels: presentOrUndefined(data.fieldLabels),
  memberLabels: presentOrUndefined(data.memberLabels),
  query: data.query,
  comparison: data.comparison,
  table: data.table,
  keyDrivers: data.keyDrivers,
});

/** The same result as the chart builder keeps it, with the rows under `data`. */
export type TBuilderChartData = Omit<TAppChartData, "rows"> & { data: TChartDataRow[] };

export const toBuilderChartData = ({ rows, ...result }: TAppChartData): TBuilderChartData => ({
  ...result,
  data: rows,
});

/** A date range to read a chart for: a preset, `all-time`, or two ISO calendar dates. */
export type TChartDateRangeInput = string | { from: string; to: string };

/** Which page of a Response table to read, and in which order; without either, its first page as saved. */
export type TResponseTablePageInput = { sort?: TResponseTableSort; cursor?: string };

/** Adds a Response table's order and page to a data read's query string, as the routes spell them. */
export const appendResponseTablePage = (
  params: URLSearchParams,
  { sort, cursor }: TResponseTablePageInput
): URLSearchParams => {
  if (sort) {
    params.set("sortColumn", sort.columnId);
    params.set("sortDirection", sort.direction);
  }
  if (cursor) params.set("cursor", cursor);
  return params;
};

/** A date range as the data route's query string spells it. */
export const dateRangeSearchParams = (dateRange?: TChartDateRangeInput): URLSearchParams => {
  if (dateRange === undefined) return new URLSearchParams();
  return typeof dateRange === "string"
    ? new URLSearchParams({ dateRange })
    : new URLSearchParams({ from: dateRange.from, to: dateRange.to });
};
