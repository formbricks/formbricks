"use client";

import { PanelRightCloseIcon, PanelRightOpenIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";

/**
 * The survey editor's preview column. It collapses to a narrow rail so the editor gets the full width,
 * and animates its width both ways. The preview stays mounted while collapsed, so its progress, device
 * mode and test values survive a collapse.
 */
export const CollapsiblePreviewPanel = ({ children }: Readonly<{ children: ReactNode }>) => {
  const { t } = useTranslation();
  const [isCollapsed, setIsCollapsed] = useState(false);
  const toggleLabel = isCollapsed
    ? t("workspace.surveys.edit.show_preview")
    : t("workspace.surveys.edit.hide_preview");

  return (
    <aside
      className={cn(
        "group relative hidden shrink-0 overflow-hidden border-l border-slate-200 bg-slate-100 shadow-inner transition-[width] duration-300 ease-in-out motion-reduce:transition-none md:flex md:flex-col",
        isCollapsed ? "w-12" : "w-1/3"
      )}>
      <div
        inert={isCollapsed}
        className={cn(
          "flex h-full w-full flex-col items-center justify-center transition-opacity motion-reduce:transition-none",
          isCollapsed ? "opacity-0 duration-150" : "opacity-100 delay-150 duration-200"
        )}>
        {children}
      </div>

      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute top-6 left-1/2 -translate-x-1/2 text-xs font-medium text-slate-500 transition-opacity [writing-mode:vertical-rl] motion-reduce:transition-none",
          isCollapsed ? "opacity-100 delay-200 duration-200" : "opacity-0 duration-100"
        )}>
        {t("common.preview")}
      </span>

      <Button
        variant="ghost"
        size="icon-sm"
        className="absolute bottom-4 left-2 z-10 text-slate-500"
        aria-label={toggleLabel}
        aria-expanded={!isCollapsed}
        title={toggleLabel}
        onClick={() => setIsCollapsed((collapsed) => !collapsed)}>
        {isCollapsed ? <PanelRightOpenIcon /> : <PanelRightCloseIcon />}
      </Button>
    </aside>
  );
};
