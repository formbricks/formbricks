"use client";

import {
  type ComponentProps,
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import type { TChartGrouping } from "@/modules/ee/analysis/charts/lib/chart-series";
import { getSeriesValues, toTopicPick } from "@/modules/ee/analysis/charts/lib/topic-pick-values";
import type { TTopicPick } from "@/modules/ee/analysis/dashboards/lib/topic-pick";
import { isTopicDimensionId } from "@/modules/ee/analysis/lib/topic-field-definitions";
import type { TChartDataRow } from "@/modules/ee/analysis/types/analysis";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";

type TTopicPicker = {
  isPicked: (pick: TTopicPick) => boolean;
  onPick: (pick: TTopicPick) => void;
};

const TopicPickContext = createContext<TTopicPicker | null>(null);

/** The Topic last picked with the keyboard, and the dashboard tile it was picked on. */
type TKeyboardPick = { tile: Element; value: unknown };
type TKeyboardPickMemory = {
  recall: () => TKeyboardPick | null;
  remember: (pick: TKeyboardPick | null) => void;
};
const KeyboardPickContext = createContext<TKeyboardPickMemory | null>(null);

/** What a dashboard's grid wraps each tile in; it stays mounted while the chart inside loads again. */
const TILE_SELECTOR = ".react-grid-item";

/** Lets the charts inside filter by the Topic clicked on them. Without a picker they are only read. */
export const TopicPickProvider = ({
  picker,
  children,
}: Readonly<{ picker: TTopicPicker | null; children: ReactNode }>) => {
  // Outside React's state: a pick is remembered for the buttons to come, and changes nothing on screen.
  const [keyboardPick] = useState((): TKeyboardPickMemory => {
    let last: TKeyboardPick | null = null;
    return {
      recall: () => last,
      remember: (pick) => {
        last = pick;
      },
    };
  });
  return (
    <TopicPickContext.Provider value={picker}>
      <KeyboardPickContext.Provider value={keyboardPick}>
        <TooltipProvider>{children}</TooltipProvider>
      </KeyboardPickContext.Provider>
    </TopicPickContext.Provider>
  );
};

/**
 * Keeps the focus on a Topic picked with the keyboard. The pick loads the chart again, which takes its
 * buttons away for a moment, so the button that comes back for the same Topic takes the focus again.
 */
const useKeyboardPick = (value: unknown) => {
  const memory = useContext(KeyboardPickContext);
  const triggerRef = useRef<HTMLButtonElement & SVGGElement>(null);

  useEffect(() => {
    const last = memory?.recall();
    const trigger = triggerRef.current;
    if (!last || !trigger || last.value !== value || !last.tile.contains(trigger)) return;
    // Focus the person has moved elsewhere in the meantime stays there. The pick is kept: a chart draws its
    // axis again once it has measured itself, which takes the button away a second time.
    if (document.activeElement === document.body) trigger.focus();
  }, [memory, value]);

  const rememberPick = (isKeyboard: boolean) => {
    const tile = isKeyboard ? triggerRef.current?.closest(TILE_SELECTOR) : undefined;
    memory?.remember(tile ? { tile, value } : null);
  };
  return { triggerRef, rememberPick };
};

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
    return {
      isPicked: (value) => picker.isPicked(toTopicPick(dimension, value)),
      onPick: (value) => picker.onPick(toTopicPick(dimension, value)),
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
      field && { field, values: getSeriesValues(seriesGroups, groupIndex) },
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

/** The tooltip of a Topic whose chart shows nothing else about it. */
const TopicPickTooltip = ({ label, isPicked }: Readonly<{ label: string; isPicked: boolean }>) => (
  <TooltipContent>
    <p className="font-medium">{label}</p>
    <TopicPickHint isPicked={isPicked} />
  </TooltipContent>
);

/** A tooltip's trigger that filters by the Topic it stands for; without a `field`, a plain trigger. */
export const TopicPickTrigger = ({
  field,
  value,
  ...props
}: Readonly<
  Omit<ComponentProps<typeof TooltipTrigger>, "ref" | "onClick" | "aria-pressed" | "value"> & {
    field: TTopicPickField | undefined;
    value: unknown;
  }
>) => {
  const { triggerRef, rememberPick } = useKeyboardPick(value);
  if (!field) return <TooltipTrigger type="button" {...props} />;
  return (
    <TooltipTrigger
      type="button"
      {...props}
      ref={triggerRef}
      aria-pressed={field.isPicked(value)}
      onClick={(event) => {
        // A click made with the keyboard counts no presses of a pointer.
        rememberPick(event.detail === 0);
        field.onPick(value);
      }}
    />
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
      <TopicPickTrigger
        field={field}
        value={value}
        aria-label={label}
        className={cn(
          "cursor-pointer rounded-sm hover:text-slate-900 hover:underline focus-visible:bg-slate-100 focus-visible:underline focus-visible:ring-2 focus-visible:ring-brand-dark focus-visible:outline-hidden focus-visible:ring-inset",
          isPicked && "font-semibold text-slate-900",
          className
        )}>
        {children}
      </TopicPickTrigger>
      <TopicPickTooltip label={label} isPicked={isPicked} />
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
  const { triggerRef, rememberPick } = useKeyboardPick(value);
  const isPicked = field.isPicked(value);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <g
          ref={triggerRef}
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
            rememberPick(true);
            field.onPick(value);
          }}>
          {children}
        </g>
      </TooltipTrigger>
      <TopicPickTooltip label={label} isPicked={isPicked} />
    </Tooltip>
  );
};
