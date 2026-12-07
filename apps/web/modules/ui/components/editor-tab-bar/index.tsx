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
  "aria-label"?: string;
}

/**
 * The survey editor's tab bar, centred tabs with chevrons between them and the active one underlined. Shared
 * with the brand kit editor.
 */
export const EditorTabBar = <TId extends string>({
  tabs,
  activeId,
  onChange,
  className,
  "aria-label": ariaLabel = "Tabs",
}: Readonly<EditorTabBarProps<TId>>) => (
  <div className={cn("flex h-12 w-full items-center justify-center border-b bg-white", className)}>
    <nav className="flex h-full items-center gap-x-4" aria-label={ariaLabel}>
      {tabs.map((tab, index) => (
        <Fragment key={tab.id}>
          <button
            type="button"
            onClick={() => onChange(tab.id)}
            className={cn(
              tab.id === activeId
                ? "border-brand-dark font-semibold text-slate-900"
                : "border-transparent text-slate-500 hover:text-slate-700",
              "flex h-full items-center border-b-2 px-3 text-sm font-medium"
            )}
            aria-current={tab.id === activeId ? "page" : undefined}>
            {tab.icon && <div className="mr-2 size-5">{tab.icon}</div>}
            {tab.label}
            {tab.alert && <AlertTriangleIcon className="ml-1.5 size-4 text-amber-500" />}
          </button>
          {index < tabs.length - 1 && (
            <ChevronRightIcon className="size-4 text-slate-300" aria-hidden="true" />
          )}
        </Fragment>
      ))}
    </nav>
  </div>
);
