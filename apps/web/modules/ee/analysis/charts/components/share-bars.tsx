"use client";

import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { DistributionSection } from "@/modules/ee/analysis/charts/components/distribution-section";
import { type TTopicPickField, TopicPickLabel } from "@/modules/ee/analysis/charts/components/topic-pick";
import { stripSharedLabelPrefix } from "@/modules/ee/analysis/charts/lib/chart-series";
import { CHART_BRAND_DARK, getSemanticMeasureColor } from "@/modules/ee/analysis/charts/lib/chart-utils";
import { NO_DATA_PLACEHOLDER } from "@/modules/ee/analysis/charts/lib/matrix-pivot";
import { formatMeasureValue } from "@/modules/ee/analysis/charts/lib/measure-format";
import type { TShareFamily } from "@/modules/ee/analysis/charts/lib/share-family";
import { formatCubeColumnHeader } from "@/modules/ee/analysis/lib/schema-definition";
import type { TChartDataRow } from "@/modules/ee/analysis/types/analysis";
import { TooltipProvider } from "@/modules/ui/components/tooltip";

/** Best, middle, worst: white reads on the green only; amber and red need dark text for 4.5:1. */
const SHARE_TEXT_CLASSES = ["text-white", "text-slate-950", "text-slate-950"] as const;
/** Name, bar and score side by side; in a narrow tile the bar takes the line below the other two. */
const ROW_CLASS =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 @xs:grid-cols-[minmax(4rem,8rem)_minmax(0,1fr)_3rem]";

/** A row's shares, or null when nobody in it answered. */
const readShares = (row: TChartDataRow, family: TShareFamily): [number, number, number] | null => {
  const shares = family.shares.map(({ measureId }) => row[measureId]);
  if (shares.some((share) => share === null || share === undefined || share === "")) return null;
  const [best, middle, worst] = shares.map(Number);
  return best + middle + worst > 0 ? [best, middle, worst] : null;
};

/**
 * The three shares of NPS or CSAT per group: one 100% bar each, the shares printed inside, and the score
 * they amount to at its end.
 */
export function ShareBars({
  rows,
  family,
  xAxisKey,
  formatDimensionValue,
  responseBaseKey,
  categoryPick,
  locale,
}: Readonly<{
  rows: TChartDataRow[];
  family: TShareFamily;
  xAxisKey: string;
  formatDimensionValue: (value: unknown) => string;
  responseBaseKey?: string;
  /** The groups are Topics a click filters by. */
  categoryPick?: TTopicPickField;
  locale: string;
}>) {
  const { t } = useTranslation();
  const names = stripSharedLabelPrefix(
    family.shares.map(({ nameMeasureId }) => formatCubeColumnHeader(nameMeasureId, t))
  );
  const sections = family.shares.map(({ measureId }, index) => ({
    measureId,
    name: names[index],
    color: getSemanticMeasureColor(measureId) ?? CHART_BRAND_DARK,
    textClass: SHARE_TEXT_CLASSES[index],
  }));

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 text-xs">
      <div className="flex shrink-0 items-center justify-between gap-3">
        <ul className="flex min-w-0 flex-wrap gap-x-4 gap-y-1">
          {sections.map(({ measureId, name, color }) => (
            <li key={measureId} className="flex items-center gap-1.5">
              <span
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: color }}
                aria-hidden="true"
              />
              {name}
            </li>
          ))}
        </ul>
        <span className="shrink-0 text-slate-400">
          {family.id === "nps"
            ? t("workspace.analysis.charts.share_family_nps")
            : t("workspace.analysis.charts.share_family_csat")}
        </span>
      </div>
      <TooltipProvider>
        <ul className="@container flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
          {rows.map((row, rowIndex) => {
            const category = row[xAxisKey];
            const label = formatDimensionValue(category);
            const shares = readShares(row, family);
            const base = responseBaseKey ? Number(row[responseBaseKey] ?? Number.NaN) : Number.NaN;
            return (
              <li key={`${String(category)}-${rowIndex}`} className={ROW_CLASS}>
                {categoryPick ? (
                  <TopicPickLabel
                    field={categoryPick}
                    value={category}
                    label={label}
                    className="truncate text-left">
                    {label}
                  </TopicPickLabel>
                ) : (
                  <span className="truncate" title={label}>
                    {label}
                  </span>
                )}
                <div className="order-last col-span-2 flex h-5 w-full gap-px @xs:order-none @xs:col-span-1">
                  {shares &&
                    sections.map(({ measureId, name, color, textClass }, index) => {
                      const share = shares[index];
                      if (share === 0) return null;
                      const formatted = formatMeasureValue(measureId, share, locale);
                      return (
                        <DistributionSection
                          key={measureId}
                          segment={{
                            label: name,
                            percent: share / 100,
                            color,
                            ariaLabel: `${label}, ${name}: ${formatted}`,
                          }}
                          detail={formatted}
                          count={Number.isFinite(base) ? base : undefined}
                          pick={categoryPick && { field: categoryPick, value: category }}
                          className={cn(
                            "flex h-full flex-wrap items-center justify-center text-[11px] font-medium tabular-nums",
                            textClass
                          )}>
                          {/* Fills the section's one visible line, so a number too wide for the section wraps
                              below it and is cut off whole. The tooltip still gives it. */}
                          <span className="h-full w-0" aria-hidden="true" />
                          <span className="px-0.5">{formatted}</span>
                        </DistributionSection>
                      );
                    })}
                </div>
                <span className="text-right font-semibold tabular-nums">
                  {shares
                    ? formatMeasureValue(family.scoreMeasureId, family.getScore(...shares), locale)
                    : NO_DATA_PLACEHOLDER}
                </span>
              </li>
            );
          })}
        </ul>
      </TooltipProvider>
    </div>
  );
}
