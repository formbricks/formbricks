"use client";

import type { ReactNode } from "react";
import { InfoTooltipRenderer } from "@/modules/ui/components/info-tooltip";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface LockedActionTooltipProps {
  /** The action's name while it works; the reason once the published lock disables it. */
  readonly tooltipContent: ReactNode;
  readonly isLocked: boolean;
  readonly children: ReactNode;
}

/**
 * The tooltip of an action the published lock can disable (an option's or a row's delete). While the
 * button works the tooltip says what it does: the light one every button has. Once it is disabled the
 * tooltip is a reason, not an action, so it takes the small dark one of disabled items.
 */
export const LockedActionTooltip = ({ tooltipContent, isLocked, children }: LockedActionTooltipProps) =>
  isLocked ? (
    <InfoTooltipRenderer tooltipContent={tooltipContent}>{children}</InfoTooltipRenderer>
  ) : (
    <TooltipRenderer tooltipContent={tooltipContent}>{children}</TooltipRenderer>
  );
