"use client";

import { ArrowDownIcon, ArrowUpIcon, MinusIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TV3ChartComparison } from "@/app/api/v3/charts/lib/resources";
import {
  type TComparisonChange,
  formatPeriod,
  getComparisonChange,
} from "@/modules/ee/analysis/charts/lib/comparison-change";
import { formatMeasureValue } from "@/modules/ee/analysis/charts/lib/measure-format";
import type { TPeriod } from "@/modules/ee/analysis/lib/comparison-period";
import { Badge } from "@/modules/ui/components/badge";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface ComparisonProps {
  measureId: string;
  value: number;
  comparison: TV3ChartComparison;
  locale: string;
}

const TONE_BADGES = { good: "success", bad: "error", neutral: "gray" } as const satisfies Record<
  TComparisonChange["tone"],
  string
>;
const DIRECTION_ICONS = { up: ArrowUpIcon, down: ArrowDownIcon, none: MinusIcon };

/** The change against an earlier period, beside a Big number's value (ENG-8315): "↑ 12 pts". */
export function ComparisonBadge({ measureId, value, comparison, locale }: Readonly<ComparisonProps>) {
  const { t } = useTranslation();
  const { earlierValue, earlierPeriod, currentPeriod, timeZone } = comparison;
  if (earlierValue === null) return null;

  const { direction, tone, amount, isPoints } = getComparisonChange(measureId, value, earlierValue, locale);
  const Icon = DIRECTION_ICONS[direction];
  const directionLabels = {
    up: t("workspace.analysis.charts.comparison_up"),
    down: t("workspace.analysis.charts.comparison_down"),
    none: t("workspace.analysis.charts.comparison_no_change"),
  };
  const periodLine = (period: TPeriod, periodValue: number) =>
    t("workspace.analysis.charts.comparison_period_value", {
      period: formatPeriod(period, locale, timeZone),
      value: formatMeasureValue(measureId, periodValue, locale),
    });
  return (
    // The dates of both periods, since "last period" means something else for "This month" than for
    // "Last 7 days".
    <TooltipRenderer
      focusableTrigger
      triggerClass="inline-flex shrink-0 rounded-full whitespace-nowrap tabular-nums"
      tooltipContent={
        <div className="tabular-nums">
          <p>{periodLine(currentPeriod, value)}</p>
          <p className="text-slate-300">{periodLine(earlierPeriod, earlierValue)}</p>
        </div>
      }>
      <span className="sr-only">{directionLabels[direction]} </span>
      <Badge
        type={TONE_BADGES[tone]}
        size="tiny"
        icon={<Icon aria-hidden="true" />}
        text={isPoints ? t("workspace.analysis.charts.comparison_points", { amount }) : amount}
      />
    </TooltipRenderer>
  );
}

/** What the value was before, under it: "from −21 last period", or that nothing was collected then. */
export function ComparisonLine({ measureId, comparison, locale }: Readonly<Omit<ComparisonProps, "value">>) {
  const { t } = useTranslation();
  const { earlierValue, earlierPeriod, compareWith, timeZone } = comparison;
  if (earlierValue === null) {
    return (
      <TooltipRenderer
        focusableTrigger
        triggerClass="inline-block text-sm text-slate-500"
        tooltipContent={formatPeriod(earlierPeriod, locale, timeZone)}>
        {t("workspace.analysis.charts.comparison_no_earlier_data")}
      </TooltipRenderer>
    );
  }
  const earlier = formatMeasureValue(measureId, earlierValue, locale);
  return (
    <p className="text-sm text-slate-500 tabular-nums">
      {compareWith === "samePeriodLastYear"
        ? t("workspace.analysis.charts.comparison_from_same_period_last_year", { value: earlier })
        : t("workspace.analysis.charts.comparison_from_previous_period", { value: earlier })}
    </p>
  );
}
