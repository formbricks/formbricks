"use client";

import type { TFunction, i18n } from "i18next";
import { useTranslation } from "react-i18next";
import type { TChartConfig, TChartQuery } from "@formbricks/types/analysis";
import type { TV3ChartComparison, TV3KeyDrivers } from "@/app/api/v3/charts/lib/resources";
import { AreaChartView } from "@/modules/ee/analysis/charts/components/area-chart-view";
import { BarChartView } from "@/modules/ee/analysis/charts/components/bar-chart-view";
import { BreakdownBars } from "@/modules/ee/analysis/charts/components/breakdown-bars";
import { ChartEmptyState } from "@/modules/ee/analysis/charts/components/chart-empty-state";
import { ComparisonBadge, ComparisonLine } from "@/modules/ee/analysis/charts/components/comparison-line";
import { KeyDriversChart } from "@/modules/ee/analysis/charts/components/key-drivers-chart";
import { MatrixChart } from "@/modules/ee/analysis/charts/components/matrix-chart";
import { PieChartView } from "@/modules/ee/analysis/charts/components/pie-chart-view";
import { ResponseBaseFooter } from "@/modules/ee/analysis/charts/components/response-base-footer";
import { ShareBars } from "@/modules/ee/analysis/charts/components/share-bars";
import { useTopicPicks } from "@/modules/ee/analysis/charts/components/topic-pick";
import { computeBigNumberValue } from "@/modules/ee/analysis/charts/lib/big-number";
import { resolveChartDisplay } from "@/modules/ee/analysis/charts/lib/chart-display";
import { isChartResultEmpty } from "@/modules/ee/analysis/charts/lib/chart-emptiness";
import {
  type TChartGrouping,
  canStackBars,
  drawsShareBars,
  getChartGrouping,
  prepareGroupedRows,
  stripSharedLabelPrefix,
} from "@/modules/ee/analysis/charts/lib/chart-series";
import { NO_DATA_PLACEHOLDER } from "@/modules/ee/analysis/charts/lib/matrix-pivot";
import {
  formatMeasureAxisTick,
  formatMeasureValue,
  getSharedMeasureFormatId,
} from "@/modules/ee/analysis/charts/lib/measure-format";
import {
  type TValueFormatter,
  pivotsMeasuresIntoCategories,
} from "@/modules/ee/analysis/charts/lib/measure-pivot";
import {
  computeResponseBase,
  isResponseBaseMisleading,
} from "@/modules/ee/analysis/charts/lib/response-base";
import {
  buildSeriesModel,
  createGroupValueFormatter,
  getSeriesValueScales,
  orderMeasureKeys,
} from "@/modules/ee/analysis/charts/lib/series-model";
import { getShareFamily } from "@/modules/ee/analysis/charts/lib/share-family";
import { formatTimeBucket, getTimeGranularityFromKey } from "@/modules/ee/analysis/charts/lib/time-axis";
import {
  formatCubeColumnHeader,
  getMeasureAxisLabel,
  getResponseBaseMeasureId,
} from "@/modules/ee/analysis/lib/schema-definition";
import type { TChartDataRow, TChartType } from "@/modules/ee/analysis/types/analysis";
import type { ChartConfig } from "@/modules/ui/components/chart";

interface ChartRendererProps {
  chartType: TChartType;
  data: TChartDataRow[];
  query: TChartQuery;
  /** value_id → default-language label map, present when the query groups by valueId. */
  optionLabels?: Record<string, string>;
  /** Matrix row field_id → statement map, present when the query groups by fieldId. */
  fieldLabels?: Record<string, string>;
  /** Embedded-data member → key name map, so a legend names the key rather than the member. */
  memberLabels?: Record<string, string>;
  /** Saved display settings. Charts saved before these existed have an empty config and keep
   * the previous behavior (vertical bars). */
  config?: TChartConfig;
  /** The value over an earlier period, which a big number shows its change against. */
  comparison?: TV3ChartComparison;
  /** How to read the rows of a Key drivers chart; there on no other. */
  keyDrivers?: TV3KeyDrivers;
  /** This person may generate Topics, so a Key drivers chart without any links to where. */
  canGenerateTopics?: boolean;
}

type TResponseBase = { key: string; count: number };

/**
 * A single measure value. A measure with nothing to compute comes back as NULL (see
 * restoreNullMeasures in cube-client, which maps the pivot's sentinel back to null); printing it as 0
 * would be a confident "0" for "never asked", so it shows a no-data glyph instead. The value is
 * formatted by its measure — NPS whole, CSAT percent, averages one decimal, counts grouped — the same
 * as the measure's bar labels and tooltips. What it measures is the title's to say, not the tile's.
 */
function BigNumberView({
  value,
  formatted,
  measureId,
  comparison,
  locale,
}: Readonly<{
  value: number | null;
  formatted: string;
  measureId: string;
  comparison?: TV3ChartComparison;
  locale: string;
}>) {
  if (value === null) {
    return (
      <div className="text-muted-foreground text-5xl leading-none font-semibold tracking-tight">
        {NO_DATA_PLACEHOLDER}
      </div>
    );
  }
  return (
    <div className="flex h-full flex-col items-start gap-1.5">
      <div className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-foreground text-5xl leading-none font-semibold tracking-tight tabular-nums">
          {formatted}
        </span>
        {comparison && (
          <ComparisonBadge measureId={measureId} value={value} comparison={comparison} locale={locale} />
        )}
      </div>
      {comparison && <ComparisonLine measureId={measureId} comparison={comparison} locale={locale} />}
    </div>
  );
}

/** Every chart type drawn along a single category or time axis: area, bar, pie and big number. */
function SeriesChartRenderer({
  chartType,
  data,
  query,
  optionLabels,
  memberLabels,
  config,
  comparison,
}: Readonly<Omit<ChartRendererProps, "fieldLabels">>) {
  // Empty groups go before anything is counted, so the response base matches the bars on screen.
  const { showEmptyValues } = resolveChartDisplay(config);
  const { dimensionKeys } = getChartGrouping(query);
  const rows = prepareGroupedRows(data ?? [], dimensionKeys, query.measures ?? [], showEmptyValues);
  const responseBase = resolveResponseBase(query, rows);
  const chart = (
    <SeriesChart
      chartType={chartType}
      data={rows}
      query={query}
      optionLabels={optionLabels}
      memberLabels={memberLabels}
      config={config}
      comparison={comparison}
      responseBase={responseBase}
    />
  );
  // A chart with nothing to show has no base. Every type that has one prints it in the same place.
  if (!responseBase) return chart;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1">{chart}</div>
      <ResponseBaseFooter count={responseBase.count} />
    </div>
  );
}

/**
 * The answers every measure on the chart is computed from, when they share one base count and the
 * rows carry it (the server adds it to the query; see withResponseBaseMeasure).
 */
const resolveResponseBase = (query: TChartQuery, data: TChartDataRow[]): TResponseBase | undefined => {
  // A response in two topics is a row under each, so the base summed over the rows would count it twice.
  if (isResponseBaseMisleading(query)) return undefined;
  const key = getResponseBaseMeasureId(query.measures ?? []);
  if (!key) return undefined;
  const count = computeResponseBase(data ?? [], key);
  return count === null ? undefined : { key, count };
};

const resolveLocale = ({ resolvedLanguage, language }: i18n): string =>
  resolvedLanguage ?? language ?? "en-US";

const drawsGroupsAsSeries = (chartType: TChartType, { categoryKey, groupKeys }: TChartGrouping): boolean =>
  groupKeys.length > 0 && Boolean(categoryKey) && (chartType === "bar" || chartType === "area");

/** The shares a stacked bar chart draws as one 100% bar per category, or undefined for ordinary bars. */
const resolveShareFamily = (chartType: TChartType, query: TChartQuery, isStacked: boolean) =>
  chartType === "bar" && isStacked && drawsShareBars(query)
    ? getShareFamily(query.measures ?? [])
    : undefined;

function SeriesChart({
  chartType,
  data,
  query,
  optionLabels,
  memberLabels,
  config,
  comparison,
  responseBase,
}: Readonly<Omit<ChartRendererProps, "fieldLabels"> & { responseBase?: TResponseBase }>) {
  const responseBaseKey = responseBase?.key;
  const { t, i18n } = useTranslation();
  const grouping = getChartGrouping(query);
  const { categoryPick, getSeriesPick } = useTopicPicks(grouping);
  const { barOrientation, pieDisplay, areaDisplay, stacked } = resolveChartDisplay(config);
  if (data.length === 0) {
    return <ChartEmptyState fitContainer message={t("workspace.analysis.charts.no_data_available")} />;
  }

  const locale = resolveLocale(i18n);
  const rowKeys = Object.keys(data[0] ?? {});
  const timeDimKey = grouping.isTimeCategory ? grouping.categoryKey : undefined;

  const xAxisKey = grouping.categoryKey ?? rowKeys[0] ?? "key";
  // Measure-only charts (e.g. the emotion counts) have no real category: xAxisKey falls back to a
  // measure column, so the single group would otherwise be labelled with that measure's value (a
  // stray "1"). Track that so the x-axis tick and tooltip header are suppressed instead.
  const hasCategoryAxis = Boolean(grouping.categoryKey);

  const pivotMeasures = pivotsMeasuresIntoCategories(chartType, hasCategoryAxis);

  const formatGroupValue = createGroupValueFormatter(t, optionLabels);

  // A time-bucketed x-axis formats by its granularity: the tooltip header keeps an hourly bucket's
  // time, and the axis thins its ticks to a readable density (ENG-3211).
  const timeGranularity = timeDimKey ? getTimeGranularityFromKey(timeDimKey) : undefined;
  const timeAxis = timeGranularity ? { granularity: timeGranularity, locale } : undefined;
  const formatDimensionValue = (value: unknown): string => {
    if (timeGranularity) return formatTimeBucket(value, timeGranularity, locale);
    return formatGroupValue(xAxisKey, value);
  };

  const measureIds = query.measures?.filter((m) => rowKeys.includes(m)) ?? [];
  const measureKeys = orderMeasureKeys(
    measureIds.length > 0 ? measureIds : rowKeys.filter((k) => k !== xAxisKey),
    grouping.dimensionKeys
  );

  if (measureKeys.length === 0) {
    return <ChartEmptyState fitContainer message={t("workspace.analysis.charts.no_data_available")} />;
  }

  // Labels for the measures, without a "NPS: " / "Emotion: " family prefix they all share.
  const measureLabelList = stripSharedLabelPrefix(
    measureKeys.map((key) => formatCubeColumnHeader(key, t, memberLabels))
  );
  const measureLabels = Object.fromEntries(measureKeys.map((key, i) => [key, measureLabelList[i]]));

  // A grouping on top of the category axis is drawn as one series per group value instead of one
  // x tick per (category, group) row. Pie and big number fold their rows themselves.
  const isGrouped = drawsGroupsAsSeries(chartType, grouping);

  const {
    rows: chartRows,
    dataKeys,
    seriesMeasure,
    seriesGroups,
    seriesConfig,
  } = buildSeriesModel({
    data,
    grouping,
    xAxisKey,
    hasCategoryAxis,
    isGrouped,
    measureKeys,
    measureLabels,
    optionLabels,
    formatGroupValue,
  });
  const chartConfig: ChartConfig = seriesConfig;
  const seriesPick = getSeriesPick(seriesGroups);

  const seriesLabels = Object.fromEntries(
    Object.entries(chartConfig).map(([key, entry]) => [
      key,
      typeof entry.label === "string" ? entry.label : key,
    ])
  );
  const formatValue: TValueFormatter = (dataKey, value) =>
    formatMeasureValue(seriesMeasure[dataKey] ?? dataKey, value, locale);
  const tooltipValueFormatter = (dataKey: string, value: unknown) => formatValue(dataKey, value);
  const axisMeasure = getSharedMeasureFormatId(measureKeys);
  const valueAxisTickFormatter = (value: unknown) => formatMeasureAxisTick(axisMeasure, value, locale);

  const dataKey = dataKeys[0];
  const isMultiSeries = dataKeys.length > 1;
  const isStacked = stacked && isMultiSeries && canStackBars(measureKeys, grouping.groupKeys);
  const shareFamily = resolveShareFamily(chartType, query, isStacked);
  const { barScale, areaScale } = getSeriesValueScales({
    data,
    rows: chartRows,
    dataKeys,
    measureKeys,
    isGrouped,
    isStacked,
  });

  if (shareFamily) {
    return (
      <ShareBars
        rows={chartRows}
        family={shareFamily}
        xAxisKey={xAxisKey}
        formatDimensionValue={formatDimensionValue}
        responseBaseKey={responseBaseKey}
        categoryPick={categoryPick}
        locale={locale}
      />
    );
  }

  switch (chartType) {
    case "bar":
      return (
        <BarChartView
          sortedData={chartRows}
          dataKeys={dataKeys}
          // A grouped chart keeps its series colour and legend even when only one group came back.
          isMultiMeasure={isMultiSeries || isGrouped}
          hasCategoryAxis={hasCategoryAxis}
          pivotMeasures={pivotMeasures}
          xAxisKey={xAxisKey}
          chartConfig={chartConfig}
          formatDimensionValue={formatDimensionValue}
          isHorizontal={barOrientation === "horizontal"}
          isStacked={isStacked}
          yAxisScale={barScale}
          timeAxis={timeAxis}
          categoryPick={categoryPick}
          seriesPick={seriesPick}
          responseBaseKey={isGrouped ? undefined : responseBaseKey}
          seriesLabels={seriesLabels}
          tooltipValueFormatter={tooltipValueFormatter}
          valueAxisTickFormatter={valueAxisTickFormatter}
          formatValue={formatValue}
          measureAxisLabels={measureAxisLabelsFor(measureKeys, t)}
          locale={locale}
        />
      );
    // Line is a display style of this type, not a type of its own: both render the same Recharts
    // area series over the same axes and differ only in how the band under the stroke is painted.
    case "area":
      return (
        <AreaChartView
          rows={chartRows}
          xAxisKey={xAxisKey}
          dataKeys={dataKeys}
          chartConfig={chartConfig}
          hasCategoryAxis={hasCategoryAxis}
          formatDimensionValue={formatDimensionValue}
          timeAxis={timeAxis}
          categoryPick={categoryPick}
          seriesPick={seriesPick}
          responseBaseKey={isGrouped ? undefined : responseBaseKey}
          seriesLabels={seriesLabels}
          tooltipValueFormatter={tooltipValueFormatter}
          valueAxisTickFormatter={valueAxisTickFormatter}
          yAxisScale={areaScale}
          isLine={areaDisplay === "line"}
          isGrouped={isGrouped}
          pivotMeasures={pivotMeasures}
          formatValue={formatValue}
          measureAxisLabels={measureAxisLabelsFor(measureKeys, t)}
          locale={locale}
        />
      );
    case "pie":
      // A pie and a breakdown bar answer the same question — the share each group takes of the
      // whole — so they are two renderings of one chart type rather than two chart types.
      if (pieDisplay === "breakdown") {
        return (
          <BreakdownBars
            sortedData={chartRows}
            dataKeys={dataKeys}
            dataKey={dataKey}
            hasCategoryAxis={hasCategoryAxis}
            xAxisKey={xAxisKey}
            formatDimensionValue={formatDimensionValue}
            responseBaseKey={responseBaseKey}
            formatValue={formatValue}
            categoryPick={categoryPick}
          />
        );
      }
      return (
        <PieChartView
          sortedData={chartRows}
          dataKeys={dataKeys}
          dataKey={dataKey}
          isMultiMeasure={isMultiSeries}
          query={query}
          timeDimKey={timeDimKey}
          xAxisKey={xAxisKey}
          chartConfig={chartConfig}
          formatDimensionValue={formatDimensionValue}
          responseBaseKey={responseBaseKey}
          formatValue={formatValue}
          measureLabels={measureLabels}
          categoryPick={categoryPick}
        />
      );
    case "big_number": {
      const value = computeBigNumberValue(data, dataKey);
      return (
        <BigNumberView
          value={value}
          formatted={formatValue(dataKey, value)}
          measureId={dataKey}
          comparison={comparison}
          locale={locale}
        />
      );
    }
    default:
      return (
        <div className="text-muted-foreground flex h-full min-h-64 items-center justify-center">
          {t("workspace.analysis.charts.chart_type_not_supported", { chartType })}
        </div>
      );
  }
}

/** A measure-only bar, line or area chart's category labels: the short enum label where there is one
 * ("Joy" for the joy count), without a family prefix every measure shares. */
const measureAxisLabelsFor = (measureKeys: string[], t: TFunction): Record<string, string> => {
  const labels = stripSharedLabelPrefix(measureKeys.map((key) => getMeasureAxisLabel(key, t)));
  return Object.fromEntries(measureKeys.map((key, i) => [key, labels[i]]));
};

export function ChartRenderer({
  fieldLabels,
  keyDrivers,
  canGenerateTopics,
  ...props
}: Readonly<ChartRendererProps>) {
  const { t } = useTranslation();
  // Before the shared empty state: its own names the minimum that left every Topic out.
  if (keyDrivers) {
    return (
      <KeyDriversChart
        data={props.data}
        query={props.query}
        keyDrivers={keyDrivers}
        canGenerateTopics={canGenerateTopics}
      />
    );
  }
  // One empty state for every chart type: a result with nothing in it would otherwise read as a
  // "0" big number or a bar chart with a single zero bar (see isChartResultEmpty for the rule).
  if (isChartResultEmpty(props.data, props.query)) {
    return <ChartEmptyState fitContainer message={t("workspace.analysis.charts.no_data_available")} />;
  }
  // A matrix lays out two groupings on its own two axes, so none of the single-axis setup applies.
  if (props.chartType === "matrix") {
    return (
      <MatrixChart
        data={props.data}
        query={props.query}
        config={props.config}
        optionLabels={props.optionLabels}
        fieldLabels={fieldLabels}
        memberLabels={props.memberLabels}
      />
    );
  }
  return <SeriesChartRenderer {...props} />;
}
