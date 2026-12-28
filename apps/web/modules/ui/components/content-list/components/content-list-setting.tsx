"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { FieldError } from "@/modules/ui/components/field-error";
import { Label } from "@/modules/ui/components/label";

export interface ContentListSettingProps {
  /** The setting's name, on the left. Leave it out for a control that takes the whole line (a rich text editor). */
  label?: string;
  /** One short hint under the name. */
  help?: ReactNode;
  /** The control's id, so the name labels it. */
  htmlFor?: string;
  /**
   * The name's own id, for a control that is named by `aria-labelledby` rather than a `for` (a radio group
   * such as `tab-toggle`, which looks for `${id}-toggle-label`).
   */
  labelId?: string;
  /**
   * What is missing or wrong. Marks the name and shows the message under the line. Point the control's
   * `aria-describedby` at `${htmlFor}-error` (`getFieldErrorAria`).
   */
  error?: string | null;
  children: ReactNode;
  className?: string;
}

/**
 * One line of an open row's settings: name and hint on the left, the control on the right. The open row
 * draws a hairline between lines.
 */
export const ContentListSetting = ({
  label,
  help,
  htmlFor,
  labelId,
  error,
  children,
  className,
}: Readonly<ContentListSettingProps>) => (
  <div className={cn("py-3", className)}>
    {label ? (
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="max-w-[14rem] min-w-0">
          <Label
            id={labelId}
            htmlFor={htmlFor}
            className={cn("text-sm font-medium text-slate-800", error && "text-red-700")}>
            {label}
          </Label>
          {help && <p className="mt-0.5 text-xs text-slate-500">{help}</p>}
        </div>
        <div className="flex shrink-0 items-center">{children}</div>
      </div>
    ) : (
      children
    )}
    <FieldError id={htmlFor ? `${htmlFor}-error` : undefined} message={error} className="mt-2 empty:mt-0" />
  </div>
);
