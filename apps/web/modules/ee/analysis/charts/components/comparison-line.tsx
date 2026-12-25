"use client";

import { ArrowDownIcon, ArrowUpIcon, MinusIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TV3ChartComparison } from "@/app/api/v3/charts/lib/resources";
import { cn } from "@/lib/cn";
import {
  type TComparisonChange,
  formatPeriod,
  getComparisonChange,
} from "@/modules/ee/analysis/charts/lib/comparison-change";
import { formatMeasureValue } from "@/modules/ee/analysis/charts/lib/measure-format";
import type { TPeriod } from "@/modules/ee/analysis/lib/comparison-period";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface ComparisonLineProps {
  measureId: string;
  value: number;
  comparison: TV3ChartComparison;
  locale: string;
}

const TONE_CLASSES: Record<TComparisonChange["tone"], string> = {
  good: "text-green-700",
  bad: "text-red-600",
  neutral: "text-slate-500",
};
const DIRECTION_ICONS = { up: ArrowUpIcon, down: ArrowDownIcon, none: MinusIcon };

/**
 * The change against an earlier period, under a Big number's value (ENG-8315). The tooltip names the dates
 * of both periods, since "previous period" means something else for "This month" than for "Last 7 days".
 */
export function ComparisonLine({ measureId, value, comparison, locale }: Readonly<ComparisonLineProps>) {
  const { t } = useTranslation();
  const { earlierValue, earlierPeriod, currentPeriod, compareWith, timeZone } = comparison;

  const periodLine = (period: TPeriod, periodValue: number) =>
    t("workspace.analysis.charts.comparison_period_value", {
      period: formatPeriod(period, locale, timeZone),
      value: formatMeasureValue(measureId, periodValue, locale),
    });

  if (earlierValue === null) {
    return (
      <TooltipRenderer
        focusableTrigger
        triggerClass="mt-0.5 inline-block text-xs text-slate-500"
        tooltipContent={formatPeriod(earlierPeriod, locale, timeZone)}>
        {t("workspace.analysis.charts.comparison_no_earlier_data")}
      </TooltipRenderer>
    );
  }

  const { direction, tone, amount, isPoints } = getComparisonChange(measureId, value, earlierValue, locale);
  const Icon = DIRECTION_ICONS[direction];
  return (
    <TooltipRenderer
      focusableTrigger
      triggerClass={cn(
        "mt-0.5 inline-flex items-center justify-center gap-1 text-xs font-medium whitespace-nowrap tabular-nums",
        TONE_CLASSES[tone]
      )}
      tooltipContent={
        <div className="tabular-nums">
          <p>{periodLine(currentPeriod, value)}</p>
          <p className="text-slate-300">{periodLine(earlierPeriod, earlierValue)}</p>
        </div>
      }>
      <Icon className="size-3.5" aria-hidden="true" />
      {isPoints ? t("workspace.analysis.charts.comparison_points", { amount }) : amount}
      <span className="font-normal text-slate-500">
        {compareWith === "samePeriodLastYear"
          ? t("workspace.analysis.charts.comparison_vs_same_period_last_year")
          : t("workspace.analysis.charts.comparison_vs_previous_period")}
      </span>
    </TooltipRenderer>
  );
}
