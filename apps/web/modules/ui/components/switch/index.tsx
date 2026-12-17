"use client";

import * as SwitchPrimitives from "@radix-ui/react-switch";
import * as React from "react";
import { cn } from "@/lib/cn";

type TSwitchProps = SwitchPrimitives.SwitchProps & {
  /** `sm` fits inside a small button-sized control, next to text. */
  readonly size?: "default" | "sm";
};

const Switch: React.ForwardRefExoticComponent<TSwitchProps & React.RefAttributes<HTMLButtonElement>> =
  React.forwardRef<React.ComponentRef<typeof SwitchPrimitives.Root>, TSwitchProps>(
    ({ className, size = "default", ...props }, ref) => (
      <SwitchPrimitives.Root
        className={cn(
          // `relative` contains Radix's absolutely-positioned form-bubble <input> inside the root;
          // without a positioned ancestor it resolves against the page and adds scrollable overflow
          // (blank space) below/right of the content when the switch sits inside a <form>.
          "peer relative inline-flex shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus:ring-2 focus:ring-slate-400 focus:ring-offset-2 focus:outline-hidden disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-slate-900 data-[state=unchecked]:bg-slate-200",
          size === "sm" ? "h-[16px] w-[28px]" : "h-[20px] w-[40px]",
          className
        )}
        {...props}
        ref={ref}>
        <SwitchPrimitives.Thumb
          className={cn(
            "pointer-events-none block rounded-full bg-white shadow-lg ring-0 transition-transform data-[state=unchecked]:translate-x-0",
            size === "sm"
              ? "h-3 w-3 data-[state=checked]:translate-x-3"
              : "h-4 w-4 data-[state=checked]:translate-x-5"
          )}
        />
      </SwitchPrimitives.Root>
    )
  );
Switch.displayName = SwitchPrimitives.Root.displayName;

export { Switch };
