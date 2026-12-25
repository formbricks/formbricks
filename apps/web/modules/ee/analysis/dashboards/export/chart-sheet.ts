import type { TChartQuery } from "@formbricks/types/analysis";
import type { TXlsxCell } from "@/lib/analysis-export/xlsx-writer";
import { formatDateTimeForDisplay } from "@/lib/utils/datetime";
import { computeBigNumberValue } from "@/modules/ee/analysis/charts/lib/big-number";
import { isChartResultEmpty } from "@/modules/ee/analysis/charts/lib/chart-emptiness";
import { formatPeriod } from "@/modules/ee/analysis/charts/lib/comparison-change";
import { getChartDimensionValueLabel } from "@/modules/ee/analysis/charts/lib/dimension-value-label";
import { getKeyDriversTexts } from "@/modules/ee/analysis/charts/lib/key-drivers-texts";
import { getMeasureFormat } from "@/modules/ee/analysis/charts/lib/measure-format";
import { isInjectedResponseBaseColumn } from "@/modules/ee/analysis/charts/lib/response-base";
import { COLLECTED_AT_DIMENSION } from "@/modules/ee/analysis/dashboards/lib/dashboard-date-filter";
import { formatFilterLabels } from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-editing";
import {
  DRIVER_SCORES,
  IMPACT_COLUMN,
  readKeyDriversQuery,
} from "@/modules/ee/analysis/lib/key-drivers/query";
import {
  getResponseTableCellText,
  readResponseTableColumn,
} from "@/modules/ee/analysis/lib/response-table/cell-text";
import type { TResponseTableQuery } from "@/modules/ee/analysis/lib/response-table/query";
import {
  TIME_GRANULARITIES,
  formatCubeColumnHeader,
  getFieldById,
} from "@/modules/ee/analysis/lib/schema-definition";
import { isSubtopicDimensionId } from "@/modules/ee/analysis/lib/topic-field-definitions";
import type { TChartDataRow } from "@/modules/ee/analysis/types/analysis";
import { dateRangeText } from "./date-range-text";
import type { TExportChart, TExportChartData, TExportContext, TExportSheet } from "./types";

type TTable = Pick<TExportSheet, "header" | "rows"> & { notes?: string[] };

/** A number as a number, with the two decimals the app's own tables keep; null for a missing one. */
const toNumberCell = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 100) / 100 : null;
};

/** A share is written 0–100 without a sign, so its heading says what it is. */
const measureHeader = (measure: string, { t }: TExportContext, memberLabels?: Record<string, string>) => {
  const label = formatCubeColumnHeader(measure, t, memberLabels);
  return getMeasureFormat(measure) === "percent" && !label.includes("%") ? `${label} (%)` : label;
};

const BUCKET_FORMATS: Record<(typeof TIME_GRANULARITIES)[number], Intl.DateTimeFormatOptions> = {
  hour: { dateStyle: "medium", timeStyle: "short" },
  day: { dateStyle: "medium" },
  week: { dateStyle: "medium" },
  month: { month: "short", year: "numeric" },
  quarter: { month: "short", year: "numeric" },
  year: { year: "numeric" },
};

/** The start of a time bucket. Cube has already cut it in the reporting zone, and writes it without one. */
const bucketText = (value: unknown, granularity: keyof typeof BUCKET_FORMATS, locale: string): TXlsxCell => {
  if (typeof value !== "string") return null;
  const date = new Date(/(?:Z|[+-]\d\d:?\d\d)$/.test(value) ? value : `${value}Z`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, { ...BUCKET_FORMATS[granularity], timeZone: "UTC" }).format(date);
};

const dimensionCell = (
  key: string,
  value: TChartDataRow[string],
  data: TExportChartData,
  { t, locale, timeZone }: TExportContext
): TXlsxCell => {
  const granularity = TIME_GRANULARITIES.find((unit) => key.endsWith(`.${unit}`));
  if (granularity) return bucketText(value, granularity, locale);
  if (key === "FeedbackRecords.valueId" && typeof value === "string")
    return data.optionLabels[value] ?? value;
  if (key === "FeedbackRecords.fieldId" && typeof value === "string") return data.fieldLabels[value] ?? value;
  const label = getChartDimensionValueLabel(key, value, t);
  if (label !== undefined) return label;
  if (value === null || value === undefined || value === "") return t("workspace.analysis.charts.no_value");
  const type = getFieldById(key)?.type;
  if (type === "number") return toNumberCell(value);
  const time = type === "time" ? new Date(String(value)) : null;
  if (time && !Number.isNaN(time.getTime())) {
    return formatDateTimeForDisplay(time, locale, { dateStyle: "medium", timeStyle: "short", timeZone });
  }
  return String(value);
};

/** Any chart that is one query: its groups and measures, a row per group, as its data view lists them. */
const groupedTable = (data: TExportChartData, context: TExportContext): TTable => {
  const query = data.query as TChartQuery;
  const measures = new Set(query.measures ?? []);
  const columns = [...new Set(data.rows.flatMap((row) => Object.keys(row)))].filter(
    (key) => !isInjectedResponseBaseColumn(key, query)
  );
  return {
    header: columns.map((key) =>
      measures.has(key)
        ? measureHeader(key, context, data.memberLabels)
        : formatCubeColumnHeader(key, context.t, data.memberLabels)
    ),
    rows: data.rows.map((row) =>
      columns.map((key) =>
        measures.has(key) ? toNumberCell(row[key]) : dimensionCell(key, row[key], data, context)
      )
    ),
  };
};

/** A Big number: its value, and beside it the earlier one it is compared with and the dates of both. */
const bigNumberTable = (data: TExportChartData, context: TExportContext): TTable => {
  const { t, locale, timeZone } = context;
  const [measure = ""] = (data.query as TChartQuery).measures ?? [];
  const value = toNumberCell(computeBigNumberValue(data.rows, measure));
  const { comparison } = data;
  if (!comparison) return { header: [measureHeader(measure, context)], rows: [[value]] };
  const earlier = toNumberCell(comparison.earlierValue);
  return {
    header: [
      measureHeader(measure, context),
      t("workspace.analysis.dashboards.export_dates"),
      t("workspace.analysis.dashboards.export_earlier_value"),
      t("workspace.analysis.dashboards.export_earlier_dates"),
      t("workspace.analysis.dashboards.export_change"),
    ],
    rows: [
      [
        value,
        formatPeriod(comparison.currentPeriod, locale, timeZone),
        earlier,
        formatPeriod(comparison.earlierPeriod, locale, timeZone),
        value === null || earlier === null ? null : toNumberCell(value - earlier),
      ],
    ],
    notes: earlier === null ? [t("workspace.analysis.charts.comparison_no_earlier_data")] : [],
  };
};

const keyDriversTable = (
  drivers: NonNullable<TExportChartData["keyDrivers"]>,
  data: TExportChartData,
  context: TExportContext
): TTable => {
  const { t, locale } = context;
  const read = readKeyDriversQuery(data.query);
  if (!read) return groupedTable(data, context);
  const { family, answers } = DRIVER_SCORES[read.score];
  const isSubtopic = isSubtopicDimensionId(read.dimension);
  const { footer, empty } = getKeyDriversTexts(t, {
    family,
    isSubtopic,
    count: drivers.minimumAnswers,
  });
  if (data.rows.length === 0) {
    const [topic] = drivers.mentionedByAll;
    const reason = topic ? t("workspace.analysis.charts.key_drivers_mentioned_by_all", { topic }) : empty;
    return { header: [], rows: [], notes: [reason] };
  }
  const ignored = [...new Set(drivers.ignoredFilters.map(({ label }) => context.fieldLabel(label)))];
  return {
    header: [
      isSubtopic
        ? t("workspace.analysis.charts.key_drivers_by_subtopic")
        : t("workspace.analysis.charts.key_drivers_by_topic"),
      t("workspace.analysis.charts.key_drivers_impact"),
      measureHeader(read.score, context),
      formatCubeColumnHeader(answers, t),
    ],
    rows: data.rows.map((row) => [
      String(row[read.dimension] ?? ""),
      toNumberCell(row[IMPACT_COLUMN]),
      toNumberCell(row[read.score]),
      toNumberCell(row[answers]),
    ]),
    notes: [
      footer,
      ...(ignored.length > 0
        ? [
            t("workspace.analysis.dashboards.key_drivers_filter_not_applied", {
              label: formatFilterLabels(ignored, locale),
            }),
          ]
        : []),
    ],
  };
};

/** A Response table: one row per response, its scores as numbers and everything else as people read it. */
const responseTable = (
  table: NonNullable<TExportChartData["table"]>,
  data: TExportChartData,
  { t, locale, timeZone }: TExportContext
): TTable => {
  const columns = table.columns.map((column) => ({
    ...column,
    ...readResponseTableColumn(column, (data.query as TResponseTableQuery).columns, t),
  }));
  const total = table.totalResponses;
  return {
    header: columns.map(({ header }) => header),
    rows: data.rows.map((row) =>
      columns.map(({ id, type, field }) => {
        const value = row[id];
        if (typeof value === "number") return value;
        return getResponseTableCellText({ type, field }, value, { t, locale, timeZone }) || null;
      })
    ),
    notes:
      total === undefined || total <= data.rows.length
        ? []
        : [
            t("workspace.analysis.dashboards.export_first_responses", {
              n: data.rows.length.toLocaleString(locale),
              total: total.toLocaleString(locale),
            }),
          ],
  };
};

const toTable = (type: TExportChart["type"], data: TExportChartData, context: TExportContext): TTable => {
  // An empty Key drivers chart says why.
  if (data.keyDrivers) return keyDriversTable(data.keyDrivers, data, context);
  const isEmpty = data.table ? data.rows.length === 0 : isChartResultEmpty(data.rows, data.query);
  if (isEmpty) {
    return { header: [], rows: [], notes: [context.t("workspace.analysis.charts.no_data_available")] };
  }
  if (data.table) return responseTable(data.table, data, context);
  return type === "big_number" ? bigNumberTable(data, context) : groupedTable(data, context);
};

/** The dates a chart was read for: the dashboard's, or the chart's own, which differ from chart to chart. */
const chartDateRange = (query: TExportChartData["query"]) =>
  (query as TChartQuery).timeDimensions?.find(({ dimension }) => dimension === COLLECTED_AT_DIMENSION)
    ?.dateRange ?? null;

/** A chart's sheet: its name, pages and dates above its table, or why it has none. */
export const buildChartSheet = (
  { name, type, pages, result }: TExportChart,
  context: TExportContext
): TExportSheet => {
  const { t, locale } = context;
  const about = [
    name,
    ...(pages.length > 0
      ? [t("workspace.analysis.dashboards.export_page", { pages: formatFilterLabels(pages, locale) })]
      : []),
  ];
  const withoutTable = (...lines: string[]): TExportSheet => ({
    name,
    intro: [...about, ...lines],
    header: [],
    rows: [],
  });

  if ("error" in result) {
    const failed = t("workspace.analysis.dashboards.failed_to_load_chart_data");
    return result.error ? withoutTable(failed, result.error) : withoutTable(failed);
  }
  const { data } = result;
  if (data.unfilterableFilters.length > 0) {
    const labels = [...new Set(data.unfilterableFilters.map(({ label }) => context.fieldLabel(label)))];
    return withoutTable(
      t("workspace.analysis.dashboards.chart_cannot_be_filtered_by", {
        label: formatFilterLabels(labels, locale),
      })
    );
  }
  const dates = t("workspace.analysis.dashboards.export_date_range", {
    dates: dateRangeText(chartDateRange(data.query), context),
  });
  const { header, rows, notes = [] } = toTable(type, data, context);
  return { name, intro: [...about, dates, ...notes], header, rows };
};
