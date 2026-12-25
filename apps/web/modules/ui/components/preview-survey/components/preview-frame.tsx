"use client";

import { MonitorIcon, PanelRightCloseIcon, SmartphoneIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { type TStylingAppearance } from "@/lib/styling/dark-mode";
import { Button } from "@/modules/ui/components/button";
import { PreviewAppearanceSwitch } from "@/modules/ui/components/styling-appearance/preview-appearance-switch";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { TabOption } from "./tab-option";

/**
 * The pieces of the survey preview's frame: the window bar above the desktop frame (title and
 * controls), and the device and appearance switches below it, which the creative editor reuses (ENG-4005).
 */

export type TPreviewMode = "mobile" | "desktop";

interface PreviewWindowBarProps {
  /** The page name; the creative editor's frame shows none. */
  title?: string;
  /** A control before the title, such as the survey editor's hide-preview button. */
  leading?: ReactNode;
  /** Controls on the right, such as the language selector. */
  children?: ReactNode;
}

export const PreviewWindowBar = ({ title, leading, children }: Readonly<PreviewWindowBarProps>) => (
  <div className="flex h-8 w-full items-center rounded-t-lg bg-slate-100">
    {leading ? <div className="ml-1 flex shrink-0 items-center">{leading}</div> : null}
    <div
      className={cn(
        "flex w-full min-w-0 items-center justify-between gap-x-2 font-mono text-sm text-slate-400",
        leading ? "ml-1" : "ml-3"
      )}>
      {/* A narrow bar truncates the title rather than dropping it, so the frame always says what it is. */}
      {title && <p className="min-w-0 truncate font-sans text-xs text-slate-600">{title}</p>}
      <div className="ml-auto flex shrink-0 items-center">{children}</div>
    </div>
  </div>
);

/** Marks the hide button, so the editor's preview column can hand focus back to it after showing. */
export const PREVIEW_COLLAPSE_BUTTON_ATTRIBUTE = "data-preview-collapse-button";

/** Hides the survey editor's preview, from the start of the preview's window bar. */
export const PreviewCollapseButton = ({ onCollapse }: Readonly<{ onCollapse: () => void }>) => {
  const { t } = useTranslation();
  const label = t("workspace.surveys.edit.hide_preview");
  return (
    <TooltipRenderer tooltipContent={label} triggerClass="flex shrink-0">
      <Button
        variant="ghost"
        size="icon-sm"
        className="size-6 shrink-0 text-slate-500 hover:text-slate-700"
        aria-label={label}
        {...{ [PREVIEW_COLLAPSE_BUTTON_ATTRIBUTE]: "" }}
        onClick={onCollapse}>
        <PanelRightCloseIcon />
      </Button>
    </TooltipRenderer>
  );
};

interface PreviewModeSwitchesProps {
  /** The frame on screen; `null` highlights neither (the survey preview's reset). */
  previewMode: TPreviewMode | null;
  onPreviewModeChange: (mode: TPreviewMode) => void;
  appearance?: TStylingAppearance;
  /** Shows the sun / moon switch next to the device toggle when set. */
  onAppearanceChange?: (appearance: TStylingAppearance) => void;
}

export const PreviewModeSwitches = ({
  previewMode,
  onPreviewModeChange,
  appearance = "light",
  onAppearanceChange,
}: Readonly<PreviewModeSwitchesProps>) => {
  const { t } = useTranslation();

  return (
    <div className="mt-2 flex items-center justify-center gap-2">
      <div className="flex rounded-full border-2 border-slate-300 p-1">
        <TabOption
          active={previewMode === "mobile"}
          icon={<SmartphoneIcon className="mx-4 my-2 size-4 text-slate-700" />}
          label={t("workspace.surveys.edit.mobile_preview")}
          onClick={() => onPreviewModeChange("mobile")}
        />
        <TabOption
          active={previewMode === "desktop"}
          icon={<MonitorIcon className="mx-4 my-2 size-4 text-slate-700" />}
          label={t("workspace.surveys.edit.desktop_preview")}
          onClick={() => onPreviewModeChange("desktop")}
        />
      </div>
      {onAppearanceChange && (
        <PreviewAppearanceSwitch
          appearance={appearance}
          onChange={onAppearanceChange}
          optionClassName="px-4 py-2"
        />
      )}
    </div>
  );
};

// Collapsing from full screen would leave the full-screen frame over an empty column.
export const getCollapseButton = (onCollapse: (() => void) | undefined, exitFullScreen: () => void) =>
  onCollapse ? (
    <PreviewCollapseButton
      onCollapse={() => {
        exitFullScreen();
        onCollapse();
      }}
    />
  ) : null;
