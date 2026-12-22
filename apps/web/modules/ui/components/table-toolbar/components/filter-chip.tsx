"use client";

import { LockIcon, UserLockIcon, XIcon } from "lucide-react";
import { forwardRef } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { TruncationTooltip } from "@/modules/ui/components/info-tooltip";
import { isElementCutOff } from "@/modules/ui/components/info-tooltip/lib/truncation";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { getChipRemoval } from "../lib/chip-removal";

type TFilterChipProps = {
  readonly label: string;
  readonly value: string;
  readonly accessibleName: string;
  /** Without it the chip has no `×`: a filter that holds nothing yet has nothing to remove. */
  readonly onRemove?: () => void;
  readonly disabled?: boolean;
  /**
   * `sm` sits in a table's filter row; `md` matches the height of the inputs and selects beside it, as in
   * a dashboard's filter bar.
   */
  readonly size?: "sm" | "md";
  /**
   * A locked chip explains why on focus and hover. Only someone allowed to unlock it gets `onRemove`.
   */
  readonly lockedHint?: string;
  /**
   * `you`: locked for the reader alone — set by their data access (a Dashboard Viewer's Dashboard Viewer
   * access, ENG-7372). It shows a user lock and never an `×`, whatever `onRemove` says. `everyone` (the
   * default): set by whoever edits the dashboard.
   */
  readonly lockedFor?: "everyone" | "you";
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "value">;

/** A chip's `×`: removes the filter, or unlocks a locked one. */
const ChipRemoveButton = ({
  label,
  size,
  disabled,
  onRemove,
}: Readonly<{ label: string; size: "sm" | "md"; disabled?: boolean; onRemove: () => void }>) => (
  <button
    type="button"
    disabled={disabled}
    onClick={onRemove}
    aria-label={label}
    className={cn(
      "flex h-full items-center rounded-r-md text-slate-500 hover:text-slate-900 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden",
      size === "sm" ? "px-1.5" : "px-2"
    )}>
    <XIcon className="size-3.5" />
  </button>
);

/** A locked chip's body: a lock, the filter, and what a screen reader says about why it is locked. */
const LockedChipBody = ({
  hint,
  forYou,
  hasRemove,
  size,
  accessibleName,
  children,
}: Readonly<{
  hint: string;
  forYou: boolean;
  hasRemove: boolean;
  size: "sm" | "md";
  accessibleName: string;
  children: React.ReactNode;
}>) => {
  const { t } = useTranslation();
  const LockGlyph = forYou ? UserLockIcon : LockIcon;
  return (
    <TooltipRenderer
      tooltipContent={hint}
      focusableTrigger
      triggerClass={cn(
        "flex h-full min-w-0 items-center gap-1.5 py-0.5 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden",
        hasRemove ? "rounded-l-md pr-1" : "rounded-md pr-2",
        size === "sm" ? "pl-2" : "pl-3"
      )}>
      <LockGlyph className="size-3.5 shrink-0 text-slate-500" aria-hidden="true" />
      {/* Read as "<filter>, locked": the visible text alone would not say it cannot be changed. */}
      <span aria-hidden="true" className="flex min-w-0 items-center gap-1.5">
        {children}
      </span>
      <span className="sr-only">
        {forYou
          ? t("common.table_toolbar.locked_for_you_filter", { filter: accessibleName })
          : t("common.table_toolbar.locked_filter", { filter: accessibleName })}
      </span>
    </TooltipRenderer>
  );
};

/**
 * One active filter (ENG-3538): `Label:` then the values as a bold inner pill, then `×`. The body
 * reopens the filter; `×` removes only this one. Both are real buttons, so Tab reaches each.
 */
export const FilterChip = forwardRef<HTMLButtonElement, TFilterChipProps>(
  (
    {
      label,
      value,
      accessibleName,
      onRemove: onRemoveProp,
      disabled,
      size = "sm",
      lockedHint,
      lockedFor = "everyone",
      className,
      ...bodyProps
    },
    ref
  ) => {
    const { t } = useTranslation();
    const isLockedForYou = Boolean(lockedHint) && lockedFor === "you";
    const removal = getChipRemoval({
      hasRemoveHandler: Boolean(onRemoveProp),
      isLocked: Boolean(lockedHint),
      lockedFor,
    });
    const onRemove = removal === "none" ? undefined : onRemoveProp;
    const body = (
      <>
        <span className="shrink-0 whitespace-nowrap">{label}</span>
        {value && (
          // Give a clipped value's tooltip priority over the lock hint or the editable chip's title.
          <span
            title={lockedHint ? undefined : ""}
            className="flex min-w-0"
            onPointerMove={(event) => {
              if (lockedHint && isElementCutOff(event.currentTarget)) event.stopPropagation();
            }}>
            <TruncationTooltip className="max-w-56 truncate rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-800">
              {value}
            </TruncationTooltip>
          </span>
        )}
      </>
    );
    return (
      <span
        className={cn(
          "inline-flex max-w-full items-center rounded-md border border-slate-200 bg-white text-slate-700 transition-colors hover:border-slate-300",
          lockedHint && "border-slate-300 bg-slate-50",
          size === "sm" ? "h-7 text-xs" : "h-10 text-sm",
          disabled && "opacity-60",
          className
        )}>
        {lockedHint ? (
          <LockedChipBody
            hint={lockedHint}
            forYou={isLockedForYou}
            hasRemove={Boolean(onRemove)}
            size={size}
            accessibleName={accessibleName}>
            {body}
          </LockedChipBody>
        ) : (
          <button
            ref={ref}
            type="button"
            disabled={disabled}
            aria-label={t("common.table_toolbar.edit_filter", { filter: accessibleName })}
            title={value ? `${label} ${value}` : label}
            className={cn(
              "flex h-full min-w-0 items-center gap-1.5 py-0.5 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden",
              onRemove ? "rounded-l-md pr-1" : "rounded-md pr-2",
              size === "sm" ? "pl-2" : "pl-3"
            )}
            {...bodyProps}>
            {body}
          </button>
        )}
        {onRemove && (
          <ChipRemoveButton
            label={
              removal === "unlock"
                ? t("common.table_toolbar.unlock_filter", { filter: accessibleName })
                : t("common.table_toolbar.remove_filter", { filter: accessibleName })
            }
            size={size}
            disabled={disabled}
            onRemove={onRemove}
          />
        )}
      </span>
    );
  }
);
FilterChip.displayName = "FilterChip";
