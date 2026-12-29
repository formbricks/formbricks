"use client";

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import {
  type TTopicPickField,
  TopicPickHint,
  TopicPickTrigger,
} from "@/modules/ee/analysis/charts/components/topic-pick";
import { Tooltip, TooltipContent } from "@/modules/ui/components/tooltip";

/**
 * One section of a bar that splits a whole into shares, with its numbers in a tooltip. Used inside a flex
 * row within a `TooltipProvider`.
 *
 * The section is the tooltip's trigger, so it is a real button rather than a focusable div: keyboard users
 * reach it natively and its label is announced as the control it is. It shrinks (never grows) so the gaps
 * come out of the sections proportionally and the widths stay a faithful read of each share.
 */
export const DistributionSection = ({
  segment,
  detail,
  count,
  pick,
  className,
  children,
}: Readonly<{
  /** `percent` is a fraction of the bar, 0 to 1. */
  segment: { label: string; percent: number; color: string; ariaLabel: string };
  /** The numbers next to the label in the tooltip. */
  detail: string;
  /** How many records the section rests on. */
  count?: number;
  /** The section stands for a Topic a click filters by. */
  pick?: { field: TTopicPickField; value: unknown };
  className?: string;
  children?: ReactNode;
}>) => {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TopicPickTrigger
        field={pick?.field}
        value={pick?.value}
        className={cn(
          "min-w-[3px] shrink grow-0 overflow-hidden rounded-sm focus-visible:ring-2 focus-visible:ring-brand-dark focus-visible:ring-offset-1 focus-visible:outline-hidden",
          pick ? "cursor-pointer" : "cursor-default",
          className
        )}
        style={{ flexBasis: `${segment.percent * 100}%`, backgroundColor: segment.color }}
        aria-label={segment.ariaLabel}>
        {children}
      </TopicPickTrigger>
      <TooltipContent>
        <div className="flex items-center gap-2">
          <div className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: segment.color }} />
          <span className="font-medium">{segment.label}</span>
          <span className="text-slate-300 tabular-nums">{detail}</span>
        </div>
        {count !== undefined && (
          <div className="mt-1 text-slate-300 tabular-nums">
            {t("workspace.analysis.charts.record_count", { count })}
          </div>
        )}
        {pick && <TopicPickHint isPicked={pick.field.isPicked(pick.value)} />}
      </TooltipContent>
    </Tooltip>
  );
};
