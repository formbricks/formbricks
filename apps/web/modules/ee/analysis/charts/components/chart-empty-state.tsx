import type { ReactNode } from "react";
import { cn } from "@/modules/ui/lib/utils";

/**
 * What a chart shows in place of its plot when there is nothing to draw: no rows, or (on a dashboard)
 * a filter it cannot be narrowed by. One look for every such case, so a reason reads like no data.
 *
 * `fitContainer` is for a widget body of unknown size: it takes the height it is given, clips instead of
 * overflowing a small tile, and sets the message smaller, cut to a few lines.
 */
export const ChartEmptyState = ({
  message,
  fitContainer = false,
  action,
}: Readonly<{
  message: string;
  fitContainer?: boolean;
  /** Where to change it, such as a link, under the message. */
  action?: ReactNode;
}>) => (
  <div
    className={cn(
      "text-muted-foreground flex h-full flex-col items-center justify-center px-4 text-center",
      fitContainer ? "min-h-0 overflow-hidden px-2 text-xs" : "min-h-64"
    )}>
    <span
      className={cn(fitContainer && "line-clamp-4 break-words")}
      title={fitContainer ? message : undefined}>
      {message}
    </span>
    {action}
  </div>
);
