"use client";

import { StatusBadge } from "@/modules/ui/components/survey-status-indicator";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { useCreativeStatusReasonText } from "../hooks/use-creative-status-reason-text";
import type { TCreativeDisplayState } from "../lib/display-status";

/**
 * The status badge creatives share with surveys, workflows and responses; a creative's display statuses
 * carry the shared statuses' names. When the schedule, the Destination or the survey it opens decide what
 * it shows, the reason is on hover.
 */
export const CreativeStatusPill = ({
  state,
  size = "tiny",
}: Readonly<{ state: TCreativeDisplayState; size?: "tiny" | "normal" }>) => {
  const reasons = useCreativeStatusReasonText();
  const reason = state.reason ? reasons[state.reason] : null;

  return (
    <TooltipRenderer shouldRender={!!reason} tooltipContent={reason} triggerClass="inline-flex cursor-help">
      <StatusBadge status={state.status} size={size} />
      {reason && <span className="sr-only">{reason}</span>}
    </TooltipRenderer>
  );
};
