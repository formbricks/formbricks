import type { TChartQuery } from "@formbricks/types/analysis";
import type { TXlsxCell } from "@/lib/analysis-export/xlsx-writer";
import { getInstantOfWallClock } from "@/lib/date-ranges";
import { formatDateTimeForDisplay, formatStoredDateValue } from "@/lib/utils/datetime";
import { computeBigNumberValue } from "@/modules/ee/analysis/charts/lib/big-number";
import { resolveChartDisplay, supportsEmptyValues } from "@/modules/ee/analysis/charts/lib/chart-display";
import { isChartResultEmpty } from "@/modules/ee/analysis/charts/lib/chart-emptiness";
import { getShareBarsFamily, isEmptyGroupValue } from "@/modules/ee/analysis/charts/lib/chart-series";
import { formatPeriod } from "@/modules/ee/analysis/charts/lib/comparison-change";
import { getChartDimensionValueLabel } from "@/modules/ee/analysis/charts/lib/dimension-value-label";
import {
  getKeyDriversEmptyReason,
  getKeyDriversSplitLabel,
  getKeyDriversTexts,
} from "@/modules/ee/analysis/charts/lib/key-drivers-texts";
import { getMeasureFormat } from "@/modules/ee/analysis/charts/lib/measure-format";
import { isInjectedResponseBaseColumn } from "@/modules/ee/analysis/charts/lib/response-base";
import { type TShareFamily, readShares } from "@/modules/ee/analysis/charts/lib/share-family";
import { formatTimeBucket, getTimeGranularityFromKey } from "@/modules/ee/analysis/charts/lib/time-axis";
import { COLLECTED_AT_DIMENSION } from "@/modules/ee/analysis/dashboards/lib/dashboard-date-filter";
import { formatFilterLabels } from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-editing";
import { isEmbeddedMemberName } from "@/modules/ee/analysis/lib/embedded-data-fields";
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
import { formatCubeColumnHeader, getFieldById } from "@/modules/ee/analysis/lib/schema-definition";
import { isSubtopicDimensionId } from "@/modules/ee/analysis/lib/topic-field-definitions";
import type { TChartDataRow } from "@/modules/ee/analysis/types/analysis";
import { dateRangeText } from "./date-range-text";
import type { TExportChart, TExportChartData, TExportContext, TExportSheet } from "./types";

type TChartOnDashboard = Pick<TExportChart, "type" | "config">;
type TTable = Pick<TExportSheet, "header" | "rows"> & { notes?: string[] };

/** A number as it is, for what names a group; null for a missing one. */
const toExactNumberCell = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

/** A measured number, with the two decimals the app's own tables keep; null for a missing one. */
const toNumberCell = (value: unknown): number | null => {
  const number = toExactNumberCell(value);
  return number === null ? null : Math.round(number * 100) / 100;
};

/** A share is written 0–100 without a sign, so its heading says what it is. */
const measureHeader = (measure: string, { t }: TExportContext, memberLabels?: Record<string, string>) => {
  const label = formatCubeColumnHeader(measure, t, memberLabels);
  return getMeasureFormat(measure) === "percent" && !label.includes("%") ? `${label} (%)` : label;
};

/**
 * Whether every value of an embedded-data column is a plain number. Embedded data is stored as text, so
 * this is what makes a revenue add up in Excel; "007" and a 20-digit id stay text, as they are no numbers.
 */
const isNumberColumn = (values: readonly unknown[]): boolean => {
  const present = values.filter((value) => value !== null && value !== undefined && value !== "");
  return (
    present.length > 0 &&
    present.every((value) => Number.isFinite(Number(value)) && String(Number(value)) === String(value))
  );
};

const dimensionCell = (
  key: string,
  value: TChartDataRow[string],
  data: TExportChartData,
  { t, locale, timeZone }: TExportContext
): TXlsxCell => {
  const granularity = getTimeGranularityFromKey(key);
  if (granularity) return formatTimeBucket(value, granularity, locale) || null;
  if (key === "FeedbackRecords.valueId" && typeof value === "string")
    return data.optionLabels[value] ?? value;
  if (key === "FeedbackRecords.fieldId" && typeof value === "string") return data.fieldLabels[value] ?? value;
  const label = getChartDimensionValueLabel(key, value, t);
  if (label !== undefined) return label;
  if (value === null || value === undefined || value === "") return t("workspace.analysis.charts.no_value");
  const type = getFieldById(key)?.type;
  if (type === "number") return toExactNumberCell(value);
  // Cube writes a time as the wall clock of the organization's zone. A date answer is a day stored as UTC
  // midnight, so its day is read back from there; any other time is written as that clock shows it.
  if (key === "FeedbackRecords.valueDate") {
    const day = getInstantOfWallClock(String(value), timeZone)?.toISOString().slice(0, 10);
    return (day && formatStoredDateValue(day, locale)) ?? String(value);
  }
  const wallClock = type === "time" ? new Date(`${String(value)}Z`) : null;
  if (wallClock && !Number.isNaN(wallClock.getTime())) {
    return formatDateTimeForDisplay(wallClock, locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    });
  }
  return String(value);
};

/** The grouping that is empty in a row the chart leaves out for it ("Show empty values" is off). */
const getHiddenGroupKey = (
  row: TChartDataRow,
  { type, config }: TChartOnDashboard,
  query: TChartQuery
): string | undefined =>
  supportsEmptyValues(type) && !resolveChartDisplay(config).showEmptyValues
    ? query.dimensions?.find((key) => isEmptyGroupValue(row[key]))
    : undefined;

/**
 * Any chart that is one query: its groups and measures, a row per group, as its data view lists them. A
 * group the dashboard hides keeps its row, marked, so the file and the screen can be told apart.
 */
const groupedTable = (chart: TChartOnDashboard, data: TExportChartData, context: TExportContext): TTable => {
  const query = data.query as TChartQuery;
  const measures = new Set(query.measures ?? []);
  // Cube leaves a measure out of rows it filled in for hours or days without a record.
  const columns = [...new Set([...data.rows.flatMap((row) => Object.keys(row)), ...measures])].filter(
    (key) => !isInjectedResponseBaseColumn(key, query)
  );
  const numberColumns = new Set(
    columns.filter((key) => isEmbeddedMemberName(key) && isNumberColumn(data.rows.map((row) => row[key])))
  );
  const toCell = (key: string, row: TChartDataRow): TXlsxCell => {
    if (measures.has(key)) return toNumberCell(row[key]);
    const number = numberColumns.has(key) ? toExactNumberCell(row[key]) : null;
    return number ?? dimensionCell(key, row[key], data, context);
  };
  return {
    header: columns.map((key) =>
      measures.has(key)
        ? measureHeader(key, context, data.memberLabels)
        : formatCubeColumnHeader(key, context.t, data.memberLabels)
    ),
    rows: data.rows.map((row) => {
      const hiddenKey = getHiddenGroupKey(row, chart, query);
      return columns.map((key) =>
        key === hiddenKey
          ? context.t("workspace.analysis.dashboards.export_group_not_shown", { group: toCell(key, row) })
          : toCell(key, row)
      );
    }),
  };
};

/** Shares drawn as 100% bars, with the score each bar has at its end in a column after them. */
const withShareScores = (
  { header, rows }: TTable,
  family: TShareFamily,
  data: TExportChartData,
  context: TExportContext
): TTable => ({
  header: [...header, measureHeader(family.scoreMeasureId, context)],
  rows: rows.map((row, index) => {
    const shares = readShares(data.rows[index], family);
    return [...row, shares && toNumberCell(family.getScore(...shares))];
  }),
});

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
  chart: TChartOnDashboard,
  drivers: NonNullable<TExportChartData["keyDrivers"]>,
  data: TExportChartData,
  context: TExportContext
): TTable => {
  const { t, locale } = context;
  const read = readKeyDriversQuery(data.query);
  if (!read) return groupedTable(chart, data, context);
  const { family, answers } = DRIVER_SCORES[read.score];
  const isSubtopic = isSubtopicDimensionId(read.dimension);
  const { footer, empty } = getKeyDriversTexts(t, {
    family,
    isSubtopic,
    count: drivers.minimumAnswers,
  });
  if (data.rows.length === 0) {
    const reason = getKeyDriversEmptyReason(t, { empty }, drivers);
    return { header: [], rows: [], notes: [reason] };
  }
  const ignored = [...new Set(drivers.ignoredFilters.map(({ label }) => context.fieldLabel(label)))];
  return {
    header: [
      getKeyDriversSplitLabel(t, isSubtopic),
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
  const numberColumns = new Set(
    columns
      .filter(
        ({ id, field }) =>
          field !== undefined &&
          isEmbeddedMemberName(field) &&
          isNumberColumn(data.rows.map((row) => row[id]))
      )
      .map(({ id }) => id)
  );
  const total = table.totalResponses;
  return {
    header: columns.map(({ header }) => header),
    rows: data.rows.map((row) =>
      columns.map(({ id, type, field }) => {
        const value = row[id];
        if (typeof value === "number") return value;
        if (numberColumns.has(id)) return value ? Number(value) : null;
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

const toTable = (chart: TChartOnDashboard, data: TExportChartData, context: TExportContext): TTable => {
  // An empty Key drivers chart says why.
  if (data.keyDrivers) return keyDriversTable(chart, data.keyDrivers, data, context);
  // A Big number without an answer still has the earlier value it is compared with.
  const hasEarlierValue = (data.comparison?.earlierValue ?? null) !== null;
  const isEmpty = data.table
    ? data.rows.length === 0
    : isChartResultEmpty(data.rows, data.query) && !hasEarlierValue;
  if (isEmpty) {
    return { header: [], rows: [], notes: [context.t("workspace.analysis.charts.no_data_available")] };
  }
  if (data.table) return responseTable(data.table, data, context);
  if (chart.type === "big_number") return bigNumberTable(data, context);
  const { stacked } = resolveChartDisplay(chart.config);
  const shareFamily = getShareBarsFamily(chart.type, data.query, stacked);
  const table = groupedTable(chart, data, context);
  return shareFamily ? withShareScores(table, shareFamily, data, context) : table;
};

const leftOutText = (reason: "size" | "time", t: TExportContext["t"]): string =>
  reason === "size"
    ? t("workspace.analysis.dashboards.export_left_out_size")
    : t("workspace.analysis.dashboards.export_left_out_time");

/** The dates a chart was read for: the dashboard's, or the chart's own, which differ from chart to chart. */
const chartDateRange = (query: TExportChartData["query"]) =>
  (query as TChartQuery).timeDimensions?.find(({ dimension }) => dimension === COLLECTED_AT_DIMENSION)
    ?.dateRange ?? null;

/** A chart's sheet: its name, pages and dates above its table, or why it has none. */
export const buildChartSheet = (
  { name, type, config, pages, result }: TExportChart,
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

  if ("leftOut" in result) return withoutTable(leftOutText(result.leftOut, t));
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
  const { header, rows, notes = [] } = toTable({ type, config }, data, context);
  return { name, intro: [...about, dates, ...notes], header, rows };
};
