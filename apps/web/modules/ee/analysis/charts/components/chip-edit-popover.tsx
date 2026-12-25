"use client";

import { PencilIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface ChipEditPopoverProps {
  /** Names the pencil button, which has no text. */
  readonly label: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: ReactNode;
}

/** The pencil on a chip in a MultiSelect's list, and the popover it opens. */
export function ChipEditPopover({ label, open, onOpenChange, children }: ChipEditPopoverProps) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <TooltipRenderer tooltipContent={label}>
        <PopoverTrigger
          type="button"
          aria-label={label}
          className="ring-offset-background ml-1 rounded-full outline-hidden focus:ring-2 focus:ring-ring focus:ring-offset-2"
          // The chip list's command root cancels every Enter before it can click this trigger, so open on
          // Enter here, as the chip's remove button handles Enter itself.
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              onOpenChange(true);
            }
          }}
          // Keep the chip list's own input from taking focus, as its remove button does.
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}>
          <PencilIcon className="text-muted-foreground hover:text-foreground size-3" />
        </PopoverTrigger>
      </TooltipRenderer>
      <PopoverContent
        align="start"
        className="w-80"
        // The popover is portalled, but React still bubbles its events to the chip list: keep Backspace in
        // its inputs from removing the last chosen field there.
        onKeyDown={(event) => event.stopPropagation()}>
        {children}
      </PopoverContent>
    </Popover>
  );
}
