"use client";

import { type ReactNode, createContext, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { EMPTY_GROUP_VALUE, type TChartGrouping } from "@/modules/ee/analysis/charts/lib/chart-series";
import type { TTopicPick } from "@/modules/ee/analysis/dashboards/lib/topic-pick";
import { isTopicDimensionId } from "@/modules/ee/analysis/lib/topic-field-definitions";
import type { TChartDataRow } from "@/modules/ee/analysis/types/analysis";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";

type TTopicPicker = {
  isPicked: (pick: TTopicPick) => boolean;
  onPick: (pick: TTopicPick) => void;
};

const TopicPickContext = createContext<TTopicPicker | null>(null);

/** Lets the charts inside filter by the Topic clicked on them. Without a picker they are only read. */
export const TopicPickProvider = ({
  picker,
  children,
}: Readonly<{ picker: TTopicPicker | null; children: ReactNode }>) => (
  <TopicPickContext.Provider value={picker}>
    <TooltipProvider>{children}</TooltipProvider>
  </TopicPickContext.Provider>
);

/** A chart field whose values can be clicked; the values as the chart keys them (`EMPTY_GROUP_VALUE`). */
export type TTopicPickField = {
  isPicked: (value: unknown) => boolean;
  onPick: (value: unknown) => void;
};

/** The clicks a grouped chart takes on its series: the field, and the value each series stands for. */
export type TTopicPickSeries = { field: TTopicPickField; values: Record<string, string> };

/** The clicks a chart takes on one of its groupings: none unless it is a Topic field on a dashboard. */
export const useTopicPickField = (dimension: string | undefined): TTopicPickField | undefined => {
  const picker = useContext(TopicPickContext);
  return useMemo(() => {
    if (!picker || !dimension || !isTopicDimensionId(dimension)) return undefined;
    const toPick = (value: unknown): TTopicPick => ({
      dimension,
      value: typeof value === "string" && value !== EMPTY_GROUP_VALUE ? value : null,
    });
    return {
      isPicked: (value) => picker.isPicked(toPick(value)),
      onPick: (value) => picker.onPick(toPick(value)),
    };
  }, [picker, dimension]);
};

/** The clicks of a chart drawn along one axis, whose further groupings are its series. */
export const useTopicPicks = ({ categoryKey, isTimeCategory, groupKeys }: TChartGrouping) => {
  const categoryPick = useTopicPickField(isTimeCategory ? undefined : categoryKey);
  const groupIndex = groupKeys.findIndex(isTopicDimensionId);
  const field = useTopicPickField(groupKeys[groupIndex]);
  return {
    categoryPick,
    getSeriesPick: (seriesGroups: Record<string, string[]>): TTopicPickSeries | undefined =>
      field && {
        field,
        values: Object.fromEntries(
          Object.entries(seriesGroups).map(([key, groups]) => [key, groups[groupIndex]])
        ),
      },
  };
};

/** The text a Topic's tooltip ends on, saying what a click does. */
export const TopicPickHint = ({ isPicked }: Readonly<{ isPicked: boolean }>) => {
  const { t } = useTranslation();
  return (
    <p className="mt-1 text-slate-300">
      {isPicked
        ? t("workspace.analysis.dashboards.topic_click_clears")
        : t("workspace.analysis.dashboards.topic_click_filters")}
    </p>
  );
};

/** The props that make a recharts shape clickable, for the pointer only: `TopicPickLabel` is its keyboard way. */
export const getTopicPickShapeProps = (onPick: ((row: TChartDataRow) => void) | undefined) =>
  onPick
    ? {
        cursor: "pointer",
        onClick: ({ payload }: { payload?: TChartDataRow }) => {
          if (payload) onPick(payload);
        },
      }
    : {};

/**
 * A Topic's name on a chart (axis, legend, row header) as the button that filters by it, which is also how
 * the keyboard reaches a bar or slice: recharts draws those as shapes that take no focus.
 */
export const TopicPickLabel = ({
  field,
  value,
  label,
  className,
  children,
}: Readonly<{
  field: TTopicPickField;
  value: unknown;
  /** The whole name, for the tooltip: `children` may be cut to fit. */
  label: string;
  className?: string;
  children: ReactNode;
}>) => {
  const isPicked = field.isPicked(value);
  return (
    <Tooltip>
      <TooltipTrigger
        type="button"
        aria-label={label}
        aria-pressed={isPicked}
        onClick={() => field.onPick(value)}
        className={cn(
          "cursor-pointer rounded-sm hover:text-slate-900 hover:underline focus-visible:bg-slate-100 focus-visible:underline focus-visible:ring-2 focus-visible:ring-brand-dark focus-visible:outline-hidden focus-visible:ring-inset",
          isPicked && "font-semibold text-slate-900",
          className
        )}>
        {children}
      </TooltipTrigger>
      <TooltipContent>
        <p className="font-medium">{label}</p>
        <TopicPickHint isPicked={isPicked} />
      </TooltipContent>
    </Tooltip>
  );
};

/** `TopicPickLabel` for a name drawn inside the chart's SVG, where no HTML button fits: a rotated axis label. */
export const TopicPickShape = ({
  field,
  value,
  label,
  children,
}: Readonly<{ field: TTopicPickField; value: unknown; label: string; children: ReactNode }>) => {
  const isPicked = field.isPicked(value);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <g
          // eslint-disable-next-line jsx-a11y/prefer-tag-over-role -- an HTML button cannot sit inside SVG text
          role="button"
          tabIndex={0}
          aria-label={label}
          aria-pressed={isPicked}
          className={cn(
            "cursor-pointer hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-brand-dark",
            isPicked && "font-semibold"
          )}
          onClick={() => field.onPick(value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            field.onPick(value);
          }}>
          {children}
        </g>
      </TooltipTrigger>
      <TooltipContent>
        <p className="font-medium">{label}</p>
        <TopicPickHint isPicked={isPicked} />
      </TooltipContent>
    </Tooltip>
  );
};
