"use client";

import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { ChartEmptyState } from "@/modules/ee/analysis/charts/components/chart-empty-state";
import {
  type TTopicPickField,
  TopicPickHint,
  TopicPickLabel,
} from "@/modules/ee/analysis/charts/components/topic-pick";
import {
  type TDistributionEntry,
  buildDistributionSegments,
  formatPercentShare,
  getSemanticDimensionColor,
  getSemanticMeasureColor,
} from "@/modules/ee/analysis/charts/lib/chart-utils";
import {
  getMeasureAxisLabel,
  sortMeasureIdsForCategoryAxis,
} from "@/modules/ee/analysis/lib/schema-definition";
import type { TChartDataRow } from "@/modules/ee/analysis/types/analysis";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";

interface BreakdownBarsProps {
  /** Rows in the dimension's display order; sections are re-sorted by share, as the pie's are. */
  sortedData: TChartDataRow[];
  dataKeys: string[];
  dataKey: string;
  hasCategoryAxis: boolean;
  xAxisKey: string;
  formatDimensionValue: (value: unknown) => string;
  /** Response base column; each grouped section's tooltip prints its own "n = …". */
  responseBaseKey?: string;
  /** Prints a section's value by its measure, so a percentage keeps its sign as it does in a pie. */
  formatValue: (dataKey: string, value: unknown) => string;
  /** The sections are Topics a click filters by. */
  categoryPick?: TTopicPickField;
}

/**
 * A pie chart's other rendering: one horizontal bar split into a section per group, sized by each
 * group's share of the total, with the count and share on hover. Chosen through the pie chart's
 * "Breakdown bars" display setting.
 *
 * The same data a pie shows, in a fraction of the height — which is what makes it worth having for
 * a single distribution like sentiment, where a pie spends a lot of vertical space on six slices.
 * Sections take the sentiment scale colours when the query reads sentiment, and a measure-only
 * query turns each measure into a section. Ordering and palette come from
 * `buildDistributionSegments`, which sorts by share exactly as `preparePieData` does, so toggling
 * the display leaves every group where it was, in the colour it had.
 */
export function BreakdownBars({
  sortedData,
  dataKeys,
  dataKey,
  hasCategoryAxis,
  xAxisKey,
  formatDimensionValue,
  responseBaseKey,
  formatValue,
  categoryPick,
}: Readonly<BreakdownBarsProps>) {
  const { t, i18n } = useTranslation();

  // A section's base, keyed like its entry. Not shown when the base is the plotted measure itself.
  const baseBySection = new Map<string, number>();
  /** The category behind a section, for its click. */
  const categoryBySection = new Map<string, unknown>(
    hasCategoryAxis
      ? sortedData.map((row, index) => [`${String(row[xAxisKey] ?? "")}-${index}`, row[xAxisKey]])
      : []
  );
  let entries: TDistributionEntry[];
  if (hasCategoryAxis) {
    if (responseBaseKey && responseBaseKey !== dataKey) {
      sortedData.forEach((row, index) => {
        const base = Number(row[responseBaseKey] ?? Number.NaN);
        if (Number.isFinite(base)) baseBySection.set(`${String(row[xAxisKey] ?? "")}-${index}`, base);
      });
    }
    // Grouped query: one section per row, the first measure supplying the size.
    entries = sortedData.map((row, index) => ({
      key: `${String(row[xAxisKey] ?? "")}-${index}`,
      label: formatDimensionValue(row[xAxisKey]),
      value: row[dataKey],
      color: getSemanticDimensionColor(xAxisKey, row[xAxisKey]),
    }));
  } else {
    // Measure-only query: each measure is its own section. Sorted into the sentiment scale order
    // first so that measures with an equal count still come out in a meaningful order.
    entries = sortMeasureIdsForCategoryAxis(dataKeys).map((key) => ({
      key,
      label: getMeasureAxisLabel(key, t),
      value: sortedData.reduce((sum, row) => sum + (Number(row[key]) || 0), 0),
      color: getSemanticMeasureColor(key),
    }));
  }

  const result = buildDistributionSegments(entries);
  // Every section is zero: there is no whole to take a share of.
  if (!result) {
    return <ChartEmptyState message={t("workspace.analysis.charts.no_data_available")} />;
  }

  // Formatted once per section and shared by the bar and the legend. The `value (share)` and
  // `label: value (share)` templates are translated, so a locale controls its own punctuation and
  // the order of the two numbers.
  const formattedSegments = result.segments.map((segment) => {
    const value = formatValue(hasCategoryAxis ? dataKey : segment.key, segment.value);
    const percent = formatPercentShare(segment.percent, i18n.language);
    return {
      ...segment,
      valueShare: t("workspace.analysis.charts.distribution_value_share", { value, percent }),
      ariaLabel: t("workspace.analysis.charts.distribution_segment_label", {
        label: segment.label,
        value,
        percent,
      }),
    };
  });

  return (
    <div className="flex h-full w-full min-w-0 flex-col justify-center px-2 py-2">
      <TooltipProvider>
        {/* The sections carry no text of their own: a label wide enough for the widest section is
            still clipped on the narrow ones, at which point it reads as noise rather than data.
            The legend below names every section instead, at a size that does not depend on how
            the shares happen to fall. */}
        <div className="flex w-full gap-0.5">
          {formattedSegments.map((segment) => (
            <Tooltip key={segment.key}>
              {/* The section is the tooltip's trigger, so it is a real button rather than a
                  focusable div: keyboard users reach it natively and its label is announced as
                  the control it is. Shrink (never grow) so the gaps come out of the sections
                  proportionally and the widths stay a faithful read of each share. */}
              <TooltipTrigger
                className={cn(
                  "h-8 min-w-[3px] shrink grow-0 rounded-sm focus-visible:ring-2 focus-visible:ring-brand-dark focus-visible:ring-offset-1 focus-visible:outline-hidden",
                  categoryPick ? "cursor-pointer" : "cursor-default"
                )}
                onClick={categoryPick && (() => categoryPick.onPick(categoryBySection.get(segment.key)))}
                aria-pressed={categoryPick?.isPicked(categoryBySection.get(segment.key))}
                style={{ flexBasis: `${segment.percent * 100}%`, backgroundColor: segment.color }}
                aria-label={segment.ariaLabel}
              />
              <TooltipContent>
                <div className="flex items-center gap-2">
                  <div
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: segment.color }}
                  />
                  <span className="font-medium">{segment.label}</span>
                  <span className="text-slate-300 tabular-nums">{segment.valueShare}</span>
                </div>
                {baseBySection.has(segment.key) && (
                  <div className="mt-1 text-slate-300 tabular-nums">
                    {t("workspace.analysis.charts.tooltip_response_base", {
                      count: baseBySection.get(segment.key),
                    })}
                  </div>
                )}
                {categoryPick && (
                  <TopicPickHint isPicked={categoryPick.isPicked(categoryBySection.get(segment.key))} />
                )}
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
      </TooltipProvider>
      {/* Every section named, in bar order (largest share first). */}
      <ul className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-1.5">
        {formattedSegments.map((segment) => (
          <li key={segment.key} className="flex items-center gap-1.5 text-xs">
            <span
              className="size-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: segment.color }}
              aria-hidden="true"
            />
            {categoryPick ? (
              <TopicPickLabel
                field={categoryPick}
                value={categoryBySection.get(segment.key)}
                label={segment.label}
                className="text-foreground">
                {segment.label}
              </TopicPickLabel>
            ) : (
              <span className="text-foreground">{segment.label}</span>
            )}
            <span className="text-muted-foreground tabular-nums">{segment.valueShare}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
