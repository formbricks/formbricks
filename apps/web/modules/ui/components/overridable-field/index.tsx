"use client";

import { RotateCcwIcon } from "lucide-react";
import { type ReactNode, useId } from "react";
import { Button } from "@/modules/ui/components/button";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface OverridableFieldProps {
  label: string;
  /**
   * The id of the one control the label names. Without it the field is a group named by the label, for a
   * control made of several parts (a logo slot) or one that names itself another way.
   */
  htmlFor?: string;
  /** Shown beside the label, and read with it, while the field follows the inherited value. */
  hint: string;
  /** The reset button's name and tooltip: what clicking it does. */
  resetLabel: string;
  /** Present while the field holds its own value; hands the field back to the inherited one. */
  onReset?: () => void;
  /** The control, without a label of its own. While inherited it shows the inherited value. */
  children: ReactNode;
}

/**
 * A field whose value is inherited until it is set here: a muted hint beside the label while it follows
 * the inherited value, and a reset icon button in its place once it holds its own. Wraps any control.
 */
export const OverridableField = ({
  label,
  htmlFor,
  hint,
  resetLabel,
  onReset,
  children,
}: Readonly<OverridableFieldProps>) => {
  const labelId = useId();
  const isGroup = htmlFor === undefined;
  const labelClassName = "flex min-w-0 flex-1 items-center justify-between gap-2";
  // The hint sits inside the label, so it is read as part of the field's name.
  const labelContent = (
    <>
      <span className="text-sm font-medium text-slate-700">{label}</span>
      {!onReset && (
        <span className="truncate text-xs text-slate-400" title={hint}>
          {hint}
        </span>
      )}
    </>
  );

  // A field without one input to label groups its controls: a fieldset, with the browser's own box reset.
  const Container = isGroup ? "fieldset" : "div";

  return (
    <Container
      className={isGroup ? "m-0 min-w-0 space-y-1.5 border-0 p-0" : "space-y-1.5"}
      aria-labelledby={isGroup ? labelId : undefined}>
      <div className="flex min-h-5 items-center justify-between gap-2">
        {isGroup ? (
          <span id={labelId} className={labelClassName}>
            {labelContent}
          </span>
        ) : (
          <label id={labelId} htmlFor={htmlFor} className={labelClassName}>
            {labelContent}
          </label>
        )}
        {onReset && (
          <TooltipRenderer tooltipContent={resetLabel} triggerClass="flex shrink-0">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-5 shrink-0 text-slate-500"
              onClick={onReset}
              aria-label={resetLabel}>
              <RotateCcwIcon className="size-3.5" aria-hidden="true" />
            </Button>
          </TooltipRenderer>
        )}
      </div>
      {children}
    </Container>
  );
};
