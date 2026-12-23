"use client";

import { AlertTriangleIcon, ChevronRightIcon } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { cn } from "@/lib/cn";

export interface TEditorTabBarItem<TId extends string> {
  id: TId;
  label: string;
  icon: ReactNode;
  /** Shows a warning sign after the label, e.g. a language with errors. */
  alert?: boolean;
}

interface EditorTabBarProps<TId extends string> {
  tabs: ReadonlyArray<TEditorTabBarItem<TId>>;
  activeId: TId;
  onChange: (id: TId) => void;
  /** The bar's container, e.g. the survey editor's fixed bar over its left column. */
  className?: string;
  /** Tighter spacing and smaller icons for a narrow column, such as the creative editor's. */
  compact?: boolean;
  "aria-label"?: string;
}

/**
 * The survey editor's tab bar, centred tabs with chevrons between them and the active one underlined. Shared
 * with the brand kit and creative editors. Too narrow a column scrolls it sideways instead of cutting tabs off.
 */
export const EditorTabBar = <TId extends string>({
  tabs,
  activeId,
  onChange,
  className,
  compact = false,
  "aria-label": ariaLabel = "Tabs",
}: Readonly<EditorTabBarProps<TId>>) => (
  <div
    className={cn(
      "flex h-12 w-full items-center justify-center-safe overflow-x-auto border-b bg-white",
      className
    )}>
    <nav
      className={cn("flex h-full shrink-0 items-center", compact ? "gap-x-0.5" : "gap-x-4")}
      aria-label={ariaLabel}>
      {tabs.map((tab, index) => (
        <Fragment key={tab.id}>
          <button
            type="button"
            onClick={() => onChange(tab.id)}
            className={cn(
              tab.id === activeId
                ? "border-brand-dark font-semibold text-slate-900"
                : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-700",
              "flex h-full items-center border-b-2 text-sm font-medium whitespace-nowrap",
              compact ? "px-2" : "px-3"
            )}
            aria-current={tab.id === activeId ? "page" : undefined}>
            {tab.icon && <div className={compact ? "mr-1.5 size-4" : "mr-2 size-5"}>{tab.icon}</div>}
            {tab.label}
            {tab.alert && <AlertTriangleIcon className="ml-1.5 size-4 text-amber-500" />}
          </button>
          {index < tabs.length - 1 && (
            <ChevronRightIcon
              className={cn("shrink-0 text-slate-300", compact ? "size-3.5" : "size-4")}
              aria-hidden="true"
            />
          )}
        </Fragment>
      ))}
    </nav>
  </div>
);
