"use client";

import { PanelRightOpenIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";
import { PREVIEW_COLLAPSE_BUTTON_ATTRIBUTE } from "@/modules/ui/components/preview-survey/components/preview-frame";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

/**
 * The survey editor's preview column. It collapses to a narrow rail so the editor gets the full width,
 * and animates its width both ways. The preview stays mounted while collapsed, so its progress, device
 * mode and test values survive a collapse. The hide button lives in the preview's own window bar, so
 * the column hands its children a stable `collapse`; the rail holds the show button.
 *
 * The column is deliberately not positioned: the preview's full-screen frame is absolute and must size
 * against the whole editor, not this column. The rail pins itself to the editor's right edge instead,
 * which is where this column ends.
 *
 * Each toggle makes the region holding the pressed button inert, so focus moves to the other region's
 * button: the rail's show button after hiding, the preview's hide button after showing.
 */
export const CollapsiblePreviewPanel = ({
  children,
}: Readonly<{ children: (collapse: () => void) => ReactNode }>) => {
  const { t } = useTranslation();
  const [isCollapsed, setIsCollapsed] = useState(false);
  const collapse = useCallback(() => setIsCollapsed(true), []);
  const showLabel = t("workspace.surveys.edit.show_preview");
  const contentRef = useRef<HTMLDivElement>(null);
  const showButtonRef = useRef<HTMLButtonElement>(null);
  // The state focus last followed; equal on mount (and StrictMode's re-run), so only a toggle moves it.
  const focusedForRef = useRef(isCollapsed);

  useEffect(() => {
    if (focusedForRef.current === isCollapsed) return;
    focusedForRef.current = isCollapsed;
    if (isCollapsed) {
      showButtonRef.current?.focus();
    } else {
      contentRef.current?.querySelector<HTMLElement>(`[${PREVIEW_COLLAPSE_BUTTON_ATTRIBUTE}]`)?.focus();
    }
  }, [isCollapsed]);

  return (
    <aside
      className={cn(
        "group hidden shrink-0 overflow-hidden border-l border-slate-200 bg-slate-100 shadow-inner transition-[width] duration-300 ease-in-out motion-reduce:transition-none md:flex md:flex-col",
        isCollapsed ? "w-12" : "w-1/3"
      )}>
      <div
        ref={contentRef}
        inert={isCollapsed}
        className={cn(
          "flex h-full w-full flex-col items-center justify-center transition-opacity motion-reduce:transition-none",
          isCollapsed ? "opacity-0 duration-150" : "opacity-100 delay-150 duration-200"
        )}>
        {children(collapse)}
      </div>

      <div
        inert={!isCollapsed}
        className={cn(
          "absolute top-3 right-0 flex w-12 flex-col items-center gap-3 transition-opacity motion-reduce:transition-none",
          isCollapsed ? "opacity-100 delay-200 duration-200" : "pointer-events-none opacity-0 duration-100"
        )}>
        <TooltipRenderer tooltipContent={showLabel} triggerClass="flex">
          <Button
            ref={showButtonRef}
            variant="ghost"
            size="icon-sm"
            className="text-slate-500"
            aria-label={showLabel}
            aria-expanded={false}
            onClick={() => setIsCollapsed(false)}>
            <PanelRightOpenIcon />
          </Button>
        </TooltipRenderer>
        <span aria-hidden="true" className="text-xs font-medium text-slate-500 [writing-mode:vertical-rl]">
          {t("common.preview")}
        </span>
      </div>
    </aside>
  );
};
