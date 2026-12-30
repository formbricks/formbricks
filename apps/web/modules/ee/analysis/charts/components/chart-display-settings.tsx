"use client";

import type { TFunction } from "i18next";
import {
  AreaChartIcon,
  ChartBarIcon,
  ChartBarStackedIcon,
  ChartColumnBigIcon,
  ChartColumnIcon,
  ChartPieIcon,
  HashIcon,
  LineChartIcon,
  LockIcon,
  PercentIcon,
  RectangleHorizontalIcon,
  SigmaIcon,
} from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { TChartConfig, TChartQuery } from "@formbricks/types/analysis";
import {
  type TAreaDisplay,
  type TBarOrientation,
  type TPieDisplay,
  resolveChartDisplay,
  supportsAreaDisplay,
  supportsBarLayout,
  supportsBarOrientation,
  supportsComparison,
  supportsEmptyValues,
  supportsMatrixDisplay,
  supportsPieDisplay,
} from "@/modules/ee/analysis/charts/lib/chart-display";
import {
  drawsShareBars,
  getChartGrouping,
  hasStackableSeries,
} from "@/modules/ee/analysis/charts/lib/chart-series";
import { type TMatrixCellValue, resolveMatrixDisplay } from "@/modules/ee/analysis/charts/lib/matrix-pivot";
import { type TCompareWith, canCompare } from "@/modules/ee/analysis/lib/comparison-period";
import { isResponseTableQuery } from "@/modules/ee/analysis/lib/response-table/query";
import type { TChartType } from "@/modules/ee/analysis/types/analysis";
import { Label } from "@/modules/ui/components/label";
import { OptionsSwitch } from "@/modules/ui/components/options-switch";
import { Switch } from "@/modules/ui/components/switch";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

const NO_COMPARISON = "none";

interface ChartDisplaySettingsProps {
  chartType: TChartType | undefined;
  config: TChartConfig;
  onChange: (config: TChartConfig) => void;
  /** The chart's query, so settings that only apply to some groupings (bar layout, empty values)
   * are offered only when they would change something. */
  query?: TChartQuery;
}

/** Whether a query can have something without a value: a group, or a response to a table's questions. */
const canLeaveOutEmptyValues = (query: TChartQuery): boolean =>
  isResponseTableQuery(query)
    ? query.columns.some(({ type }) => type === "answer")
    : getChartGrouping(query).dimensionKeys.length > 0;

interface TToggleSetting {
  value: string;
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

/** An on/off setting: label then switch, in line with the option settings beside it. */
function ToggleSetting({ label, checked, onCheckedChange }: Readonly<Omit<TToggleSetting, "value">>) {
  const id = useId();
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Label htmlFor={id} className="shrink-0 cursor-pointer text-xs text-slate-500">
        {label}
      </Label>
      <Switch id={id} size="sm" checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}

/** What a Big number is compared with. Locked until the chart has a date range that can be moved. */
function ComparisonSetting({
  config,
  onChange,
  query,
}: Readonly<{ config: TChartConfig; onChange: (config: TChartConfig) => void; query?: TChartQuery }>) {
  const { t } = useTranslation();
  const labelId = useId();
  const noteId = useId();
  // Which zone the range is cut in decides its dates, not whether it has any.
  const isAvailable = canCompare(query);
  const setCompareWith = (value: string) => {
    const { compareWith: _compareWith, ...rest } = config;
    onChange(value === NO_COMPARISON ? rest : { ...rest, compareWith: value as TCompareWith });
  };

  const { compareWith } = config;
  const labels: Record<TCompareWith, string> = {
    previousPeriod: t("workspace.analysis.charts.compare_with_previous_period"),
    samePeriodLastYear: t("workspace.analysis.charts.compare_with_same_period_last_year"),
  };
  // Saved, it waits: a dashboard's date range can still make the chart compare.
  const isWaiting = !isAvailable && compareWith !== undefined;

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-center gap-3">
        <Label id={labelId} className="flex shrink-0 items-center gap-1 text-xs text-slate-500">
          {!isAvailable && <LockIcon className="size-3" aria-hidden="true" />}
          {t("workspace.analysis.charts.compare_with")}
        </Label>
        <TooltipRenderer
          shouldRender={!isAvailable && !isWaiting}
          focusableTrigger
          tooltipContent={t("workspace.analysis.charts.compare_with_needs_date_range")}>
          <OptionsSwitch
            aria-labelledby={labelId}
            options={[
              { value: NO_COMPARISON, label: t("workspace.analysis.charts.compare_with_none") },
              { value: "previousPeriod", label: labels.previousPeriod },
              { value: "samePeriodLastYear", label: labels.samePeriodLastYear },
            ].map((option) => ({ ...option, disabled: !isAvailable }))}
            aria-describedby={isWaiting ? noteId : undefined}
            currentOption={compareWith ?? NO_COMPARISON}
            handleOptionChange={setCompareWith}
          />
        </TooltipRenderer>
      </div>
      {isWaiting && (
        <p id={noteId} className="text-xs text-slate-500">
          {t("workspace.analysis.charts.compare_with_saved_needs_date_range", {
            comparison: labels[compareWith],
          })}
        </p>
      )}
    </div>
  );
}

/** What a matrix cell prints; its on/off settings follow as switches. */
function MatrixDisplaySettings({
  config,
  onChange,
}: Readonly<{ config: TChartConfig; onChange: (config: TChartConfig) => void }>) {
  const { t } = useTranslation();
  const { cellValue } = resolveMatrixDisplay(config);
  const cellValueLabelId = useId();

  return (
    <div className="flex min-w-0 items-center gap-3">
      <Label id={cellValueLabelId} className="shrink-0 text-xs text-slate-500">
        {t("workspace.analysis.charts.matrix_cell_value")}
      </Label>
      <div className="min-w-0">
        <OptionsSwitch
          labelDisplay="active"
          aria-labelledby={cellValueLabelId}
          options={[
            {
              value: "percent",
              label: t("workspace.analysis.charts.matrix_cell_value_percent"),
              icon: <PercentIcon className="size-4" />,
            },
            {
              value: "count",
              label: t("workspace.analysis.charts.matrix_cell_value_count"),
              icon: <HashIcon className="size-4" />,
            },
            {
              value: "both",
              label: t("workspace.analysis.charts.matrix_cell_value_both"),
              icon: <SigmaIcon className="size-4" />,
            },
          ]}
          currentOption={cellValue}
          handleOptionChange={(value) => onChange({ ...config, matrixCellValue: value as TMatrixCellValue })}
        />
      </div>
    </div>
  );
}

/** The on/off settings a matrix adds: tint, totals, and which way round. */
const getMatrixToggleItems = (
  config: TChartConfig,
  onChange: (config: TChartConfig) => void,
  t: TFunction
): TToggleSetting[] => {
  const { colorScale, showTotals, transpose } = resolveMatrixDisplay(config);
  return [
    {
      value: "matrixColorScale",
      label: t("workspace.analysis.charts.matrix_color_scale"),
      checked: colorScale,
      onCheckedChange: (checked) => onChange({ ...config, matrixColorScale: checked }),
    },
    {
      value: "matrixShowTotals",
      label: t("workspace.analysis.charts.matrix_show_totals"),
      checked: showTotals,
      onCheckedChange: (checked) => onChange({ ...config, matrixShowTotals: checked }),
    },
    {
      value: "matrixTranspose",
      label: t("workspace.analysis.charts.matrix_transpose"),
      checked: transpose,
      onCheckedChange: (checked) => onChange({ ...config, matrixTranspose: checked }),
    },
  ];
};

/**
 * Display settings saved with the chart, so they apply wherever it renders (preview, chart
 * list, dashboard widget) rather than only to the preview. Settings that the current chart
 * type doesn't support are hidden instead of shown inert.
 *
 * Rendered as a strip under the chart rather than as a card of its own: these only change how the
 * chart looks, so their effect is visible in the same glance, and a third card below the preview
 * was the one thing in this dialog nobody found without scrolling.
 */
export function ChartDisplaySettings({
  chartType,
  config,
  onChange,
  query,
}: Readonly<ChartDisplaySettingsProps>) {
  const { t } = useTranslation();
  const { barOrientation, pieDisplay, areaDisplay, stacked, showEmptyValues } = resolveChartDisplay(config);
  const showPieDisplay = supportsPieDisplay(chartType);
  const showAreaDisplay = supportsAreaDisplay(chartType);
  const showMatrixDisplay = supportsMatrixDisplay(chartType);
  const showComparison = supportsComparison(chartType);
  // Without a query (callers that predate it) both are offered whenever the type supports them.
  const showBarLayout = supportsBarLayout(chartType) && (!query || hasStackableSeries(query));
  // One 100% bar per category lies flat, whichever direction the chart's other bars would take.
  const showBarOrientation = supportsBarOrientation(chartType) && !(stacked && drawsShareBars(query));
  const showEmptyValuesToggle = supportsEmptyValues(chartType) && (!query || canLeaveOutEmptyValues(query));
  // Generated rather than hardcoded: two of these panels on one page would otherwise share ids.
  const barOrientationLabelId = useId();
  const barLayoutLabelId = useId();
  const pieDisplayLabelId = useId();
  const areaDisplayLabelId = useId();

  const toggleItems: TToggleSetting[] = [
    ...(showMatrixDisplay ? getMatrixToggleItems(config, onChange, t) : []),
    ...(showEmptyValuesToggle
      ? [
          {
            value: "showEmptyValues",
            label:
              chartType === "response_table"
                ? t("workspace.analysis.charts.response_table_show_empty")
                : t("workspace.analysis.charts.show_empty_values"),
            checked: showEmptyValues,
            onCheckedChange: (checked: boolean) => onChange({ ...config, showEmptyValues: checked }),
          },
        ]
      : []),
  ];

  // For a chart type with no applicable setting the strip would be an empty band.
  if (
    !showBarOrientation &&
    !showPieDisplay &&
    !showAreaDisplay &&
    !showMatrixDisplay &&
    !showBarLayout &&
    !showEmptyValuesToggle &&
    !showComparison
  )
    return null;

  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
      {showComparison && <ComparisonSetting config={config} onChange={onChange} query={query} />}
      {showMatrixDisplay && <MatrixDisplaySettings config={config} onChange={onChange} />}
      {showAreaDisplay && (
        <div className="flex min-w-0 items-center gap-3">
          <Label id={areaDisplayLabelId} className="shrink-0 text-xs text-slate-500">
            {t("workspace.analysis.charts.area_display")}
          </Label>
          <div className="min-w-0">
            <OptionsSwitch
              labelDisplay="active"
              aria-labelledby={areaDisplayLabelId}
              options={[
                {
                  value: "filled",
                  label: t("workspace.analysis.charts.area_display_filled"),
                  icon: <AreaChartIcon className="size-4" />,
                },
                {
                  value: "line",
                  label: t("workspace.analysis.charts.area_display_line"),
                  icon: <LineChartIcon className="size-4" />,
                },
              ]}
              currentOption={areaDisplay}
              handleOptionChange={(value) => onChange({ ...config, areaDisplay: value as TAreaDisplay })}
            />
          </div>
        </div>
      )}
      {showPieDisplay && (
        <div className="flex min-w-0 items-center gap-3">
          <Label id={pieDisplayLabelId} className="shrink-0 text-xs text-slate-500">
            {t("workspace.analysis.charts.pie_display")}
          </Label>
          <div className="min-w-0">
            <OptionsSwitch
              labelDisplay="active"
              aria-labelledby={pieDisplayLabelId}
              options={[
                {
                  value: "pie",
                  label: t("workspace.analysis.charts.pie_display_pie"),
                  icon: <ChartPieIcon className="size-4" />,
                },
                {
                  value: "breakdown",
                  label: t("workspace.analysis.charts.pie_display_breakdown"),
                  icon: <RectangleHorizontalIcon className="size-4" />,
                },
              ]}
              currentOption={pieDisplay}
              handleOptionChange={(value) => onChange({ ...config, pieDisplay: value as TPieDisplay })}
            />
          </div>
        </div>
      )}
      {showBarOrientation && (
        <div className="flex min-w-0 items-center gap-3">
          <Label id={barOrientationLabelId} className="shrink-0 text-xs text-slate-500">
            {t("workspace.analysis.charts.bar_direction")}
          </Label>
          <div className="min-w-0">
            <OptionsSwitch
              labelDisplay="active"
              aria-labelledby={barOrientationLabelId}
              options={[
                {
                  value: "vertical",
                  label: t("workspace.analysis.charts.vertical_bars"),
                  icon: <ChartColumnIcon className="size-4" />,
                },
                {
                  value: "horizontal",
                  label: t("workspace.analysis.charts.horizontal_bars"),
                  icon: <ChartBarIcon className="size-4" />,
                },
              ]}
              currentOption={barOrientation}
              handleOptionChange={(value) =>
                onChange({ ...config, barOrientation: value as TBarOrientation })
              }
            />
          </div>
        </div>
      )}
      {showBarLayout && (
        <div className="flex min-w-0 items-center gap-3">
          <Label id={barLayoutLabelId} className="shrink-0 text-xs text-slate-500">
            {t("workspace.analysis.charts.bar_layout")}
          </Label>
          <div className="min-w-0">
            <OptionsSwitch
              labelDisplay="active"
              aria-labelledby={barLayoutLabelId}
              options={[
                {
                  value: "stacked",
                  label: t("workspace.analysis.charts.bar_layout_stacked"),
                  icon: <ChartBarStackedIcon className="size-4" />,
                },
                {
                  value: "grouped",
                  label: t("workspace.analysis.charts.bar_layout_side_by_side"),
                  icon: <ChartColumnBigIcon className="size-4" />,
                },
              ]}
              currentOption={stacked ? "stacked" : "grouped"}
              handleOptionChange={(value) => onChange({ ...config, stacked: value === "stacked" })}
            />
          </div>
        </div>
      )}
      {toggleItems.map(({ value, ...item }) => (
        <ToggleSetting key={value} {...item} />
      ))}
    </div>
  );
}
