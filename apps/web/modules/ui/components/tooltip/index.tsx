"use client";

import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import * as React from "react";
import { ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * How long the pointer rests on a control before its tooltip opens, the same everywhere in the app
 * (ENG-7587). Once one tooltip is open, the next opens at once (Radix skip delay). Call sites never
 * set their own delay: the providers below leave no prop for it.
 */
export const TOOLTIP_DELAY_MS = 500;

type TTooltipProviderProps = Omit<TooltipPrimitive.TooltipProviderProps, "delayDuration">;

const TooltipProvider = ({ children, ...props }: TTooltipProviderProps) => (
  <TooltipPrimitive.Provider delayDuration={TOOLTIP_DELAY_MS} {...props}>
    {children}
  </TooltipPrimitive.Provider>
);

type TTooltipProps = Omit<TooltipPrimitive.TooltipProps, "delayDuration">;

const Tooltip: React.ComponentType<TTooltipProps> = ({ ...props }) => <TooltipPrimitive.Root {...props} />;
Tooltip.displayName = TooltipPrimitive.Tooltip.displayName;

const TooltipTrigger: React.ComponentType<TooltipPrimitive.TooltipTriggerProps> = TooltipPrimitive.Trigger;

/**
 * The one look of every tooltip (the Flow editor's): dark, 12px, at most 300px wide, with an arrow
 * pointing at what it explains. Near the edge of the viewport (or `collisionBoundary`) it flips side.
 */
const TooltipContent: React.ComponentType<TooltipPrimitive.TooltipContentProps> = React.forwardRef<
  React.ComponentRef<typeof TooltipPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>
>(({ className, sideOffset = 4, collisionPadding = 8, children, ...props }, ref) => (
  <TooltipPrimitive.Portal>
    <TooltipPrimitive.Content
      ref={ref}
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      // The arrow sits outside the box, so the box must not clip (no overflow-hidden). A long unbroken
      // value (a pasted URL or token) wraps inside the box instead of running past it.
      className={cn(
        "z-50 max-w-[300px] overflow-visible rounded-md border border-slate-900 bg-slate-900 px-2.5 py-1.5 text-xs leading-relaxed [overflow-wrap:anywhere] text-white shadow-md animate-in fade-in-50 data-[side=bottom]:slide-in-from-top-1 data-[side=left]:slide-in-from-right-1 data-[side=right]:slide-in-from-left-1 data-[side=top]:slide-in-from-bottom-1",
        className
      )}
      {...props}>
      {children}
      <TooltipPrimitive.Arrow className="fill-slate-900" width={10} height={5} />
    </TooltipPrimitive.Content>
  </TooltipPrimitive.Portal>
));
TooltipContent.displayName = TooltipPrimitive.Content.displayName;

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };

interface TooltipRendererProps {
  readonly tooltipContent: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
  readonly triggerClass?: string;
  readonly shouldRender?: boolean;
  /**
   * Puts the trigger in the tab order, for a trigger with nothing focusable inside (a disabled card whose
   * reason is the tooltip), so keyboard users can reach the reason. Leave it off around a button: the
   * button already takes focus.
   */
  readonly focusableTrigger?: boolean;
  /**
   * With `focusableTrigger` around a disabled button: the focused trigger stands in for that button, so it
   * announces itself as one (a disabled button with this name, the button's own label).
   */
  readonly lockedControlLabel?: string;
}

/**
 * The tooltip around any control: an icon-only button (whose accessible name stays its aria-label), or a
 * disabled control with the reason it is disabled. The trigger is a wrapping span, so the tooltip still
 * opens over a disabled button.
 */
export const TooltipRenderer = (props: TooltipRendererProps) => {
  const {
    children,
    shouldRender = true,
    tooltipContent,
    className,
    triggerClass,
    focusableTrigger,
    lockedControlLabel,
  } = props;
  const standsInForDisabledButton = Boolean(focusableTrigger && lockedControlLabel);
  if (shouldRender) {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              className={triggerClass}
              // Opt-in tab stop for a trigger with nothing focusable inside, so its tooltip (the reason a
              // control is locked) opens on focus too (WCAG 2.1.1). Around a disabled button it takes the
              // button's place for assistive technology: a disabled button with the button's name.
              tabIndex={focusableTrigger ? 0 : undefined} // NOSONAR
              role={standsInForDisabledButton ? "button" : undefined}
              aria-disabled={standsInForDisabledButton ? true : undefined}
              aria-label={standsInForDisabledButton ? lockedControlLabel : undefined}>
              {children}
            </span>
          </TooltipTrigger>
          <TooltipContent className={className}>{tooltipContent}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  }

  return <>{children}</>;
};
