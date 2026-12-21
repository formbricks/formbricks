import * as React from "react";
import { cn } from "@/lib/cn";
import { useTypedValueReplay } from "@/modules/ui/lib/replay-typed-value";

export interface TextareaProps extends React.ComponentProps<"textarea"> {
  readonly isInvalid?: boolean;
}

// Mirrors the Input component's border/focus treatment so single-line and multi-line fields look
// consistent. Defaults to a non-resizable min-height box; override via `className` when needed.
export const Textarea = ({ className, isInvalid, ref, ...props }: TextareaProps) => {
  const textareaRef = useTypedValueReplay(ref, props.value);
  return (
    <textarea
      ref={textareaRef}
      className={cn(
        "flex min-h-20 w-full resize-none rounded-md border border-slate-300 bg-transparent px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:border-brand-dark focus:ring-2 focus:ring-slate-400 focus:ring-offset-2 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-500 dark:text-slate-300",
        className,
        isInvalid && "border border-red-500 focus:border-red-500"
      )}
      aria-invalid={isInvalid ? true : undefined}
      {...props}
    />
  );
};
