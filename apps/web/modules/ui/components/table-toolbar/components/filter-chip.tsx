"use client";

import type { TFunction } from "i18next";
import { LockIcon, PinIcon, UserLockIcon, XIcon } from "lucide-react";
import { forwardRef, useState } from "react";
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
   * A locked chip explains why on focus and hover. Only someone allowed to unlock it gets `onRemove`, and
   * `opens` when its body opens the values they may change for everyone.
   */
  readonly lockedHint?: string;
  readonly opens?: boolean;
  /**
   * `you`: locked for the reader alone — set by their data access (a Dashboard Viewer's Dashboard Viewer
   * access, ENG-7372). It shows a user lock and never an `×`, whatever `onRemove` says. `everyone` (the
   * default): set by whoever edits the dashboard.
   */
  readonly lockedFor?: "everyone" | "you";
  /**
   * An Open filter's chip: pinned for everyone, with values each person picks. It shows a pin, explained on
   * hover and focus, and its body opens the values. Only someone who may take it off gets `onRemove`.
   */
  readonly pinnedHint?: string;
  /** The person changed a pinned filter's values, so a dot marks that it is not at its default. */
  readonly isChanged?: boolean;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "value">;

const getRemoveLabel = (t: TFunction, filter: string, forEveryone: boolean): string =>
  forEveryone
    ? t("common.table_toolbar.remove_filter_for_everyone", { filter })
    : t("common.table_toolbar.remove_filter", { filter });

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
  className,
  accessibleName,
  onLockHover,
  children,
}: Readonly<{
  hint: string;
  forYou: boolean;
  className: string;
  accessibleName: string;
  onLockHover: (hovered: boolean) => void;
  children: React.ReactNode;
}>) => {
  const { t } = useTranslation();
  const LockGlyph = forYou ? UserLockIcon : LockIcon;
  return (
    <TooltipRenderer tooltipContent={hint} align="start" focusableTrigger triggerClass={className}>
      <span
        className="flex shrink-0"
        onPointerEnter={() => onLockHover(true)}
        onPointerLeave={() => onLockHover(false)}>
        <LockGlyph className="size-3.5 text-slate-500" aria-hidden="true" />
      </span>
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

/** A shared chip's body: its pin or lock, then the filter as a button that opens its values, with a tooltip. */
const SharedChipBody = forwardRef<
  HTMLButtonElement,
  Readonly<{ hint: string; isLocked: boolean; isChanged?: boolean }> &
    React.ButtonHTMLAttributes<HTMLButtonElement>
>(({ hint, isLocked, isChanged, children, ...buttonProps }, ref) => (
  <TooltipRenderer tooltipContent={hint} align="start" triggerClass="flex h-full min-w-0">
    <button ref={ref} type="button" {...buttonProps}>
      {isLocked ? (
        <LockIcon className="size-3.5 shrink-0 text-slate-500" aria-hidden="true" />
      ) : (
        <PinIcon className="size-3.5 shrink-0 text-slate-500" aria-hidden="true" />
      )}
      {isChanged && (
        <span
          className="size-1.5 shrink-0 rounded-full bg-brand-dark"
          data-testid="filter-chip-changed"
          aria-hidden="true"
        />
      )}
      {children}
    </button>
  </TooltipRenderer>
));
SharedChipBody.displayName = "SharedChipBody";

const VALUE_CLASS =
  "max-w-28 truncate rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-800 sm:max-w-56";

/** The value pill. With `handlers` the chip's own tooltip shows it in full, else it brings one while cut off. */
const ChipValue = ({
  value,
  handlers,
}: Readonly<{
  value: string;
  handlers?: Pick<React.HTMLAttributes<HTMLElement>, "onPointerEnter" | "onPointerLeave">;
}>) =>
  handlers ? (
    <span className={VALUE_CLASS} {...handlers}>
      {value}
    </span>
  ) : (
    <span title="" className="flex min-w-0">
      <TruncationTooltip className={VALUE_CLASS}>{value}</TruncationTooltip>
    </span>
  );

const getPinnedHint = (t: TFunction, hint: string | undefined, isChanged: boolean): string | undefined =>
  hint && isChanged ? `${hint} ${t("common.table_toolbar.picks_changed")}` : hint;

/** What a screen reader calls a shared filter: its lock, or that its values are not the default, included. */
const getSharedName = (
  t: TFunction,
  filter: string,
  { isLocked, isChanged }: { isLocked: boolean; isChanged: boolean }
): string => {
  if (isLocked) return t("common.table_toolbar.locked_filter", { filter });
  return isChanged ? t("common.table_toolbar.changed_filter", { filter }) : filter;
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
      pinnedHint,
      opens = false,
      isChanged = false,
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
    const bodyClass = cn(
      "flex h-full min-w-0 items-center gap-1.5 py-0.5 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden",
      onRemove ? "rounded-l-md pr-1" : "rounded-md pr-2",
      size === "sm" ? "pl-2" : "pl-3"
    );
    // One tooltip per locked chip: the lock says what kind of lock it is, a clipped label or value shows its
    // full text, until the pointer leaves that part. Everywhere else, and on focus, it is the hint.
    const [hoveredPart, setHoveredPart] = useState<"lock" | "label" | "value" | null>(null);
    const partTooltips = {
      lock: isLockedForYou
        ? t("common.table_toolbar.attribute_based_filter_tooltip")
        : t("common.table_toolbar.locked_filter_tooltip"),
      label,
      value,
    };
    // A locked or pinned chip explains itself in one tooltip, its clipped texts included.
    const hint = lockedHint ?? getPinnedHint(t, pinnedHint, isChanged);
    const shownHint = (hoveredPart && partTooltips[hoveredPart]) ?? hint;
    const clippedTextHandlers = (part: "label" | "value") =>
      hint
        ? {
            onPointerEnter: (event: React.PointerEvent<HTMLElement>) =>
              setHoveredPart(isElementCutOff(event.currentTarget) ? part : null),
            onPointerLeave: () => setHoveredPart(null),
          }
        : {};
    const body = (
      <>
        {/* A label wider than the bar (nine fields joined by "or") gives way first, all of it before any of
            the value. */}
        <span className="min-w-0 shrink-[9999] truncate" {...clippedTextHandlers("label")}>
          {label}
        </span>
        {value && <ChipValue value={value} handlers={hint ? clippedTextHandlers("value") : undefined} />}
      </>
    );
    const buttonProps = {
      disabled,
      "aria-label": t("common.table_toolbar.edit_filter", { filter: accessibleName }),
      className: bodyClass,
      ...bodyProps,
    };
    let content = (
      <button ref={ref} type="button" title={value ? `${label} ${value}` : label} {...buttonProps}>
        {body}
      </button>
    );
    if (lockedHint && !opens) {
      content = (
        <LockedChipBody
          hint={shownHint ?? lockedHint}
          forYou={isLockedForYou}
          className={bodyClass}
          accessibleName={accessibleName}
          onLockHover={(hovered) => setHoveredPart(hovered ? "lock" : null)}>
          {body}
        </LockedChipBody>
      );
    } else if (hint) {
      const isLocked = Boolean(lockedHint);
      content = (
        <SharedChipBody
          ref={ref}
          hint={shownHint ?? hint}
          isLocked={isLocked}
          isChanged={isChanged}
          {...buttonProps}
          aria-label={t("common.table_toolbar.edit_filter", {
            filter: getSharedName(t, accessibleName, { isLocked, isChanged }),
          })}>
          {body}
        </SharedChipBody>
      );
    }
    return (
      <span
        onFocusCapture={() => setHoveredPart(null)}
        className={cn(
          "inline-flex max-w-full items-center rounded-md border border-slate-200 bg-white text-slate-700 transition-colors hover:border-slate-300",
          hint && "border-slate-300 bg-slate-50",
          (Boolean(pinnedHint) || opens) && "hover:border-slate-400",
          size === "sm" ? "h-7 text-xs" : "h-10 text-sm",
          disabled && "opacity-60",
          className
        )}>
        {content}
        {onRemove && (
          <ChipRemoveButton
            label={getRemoveLabel(t, accessibleName, Boolean(hint))}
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
