"use client";

import { useTranslation } from "react-i18next";
import type { TSurveyType } from "@formbricks/types/surveys/types";
import { cn } from "@/lib/cn";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface PreviewTypeSwitchProps {
  /** The option shown; `"linkPreview"` only when `onSelectLinkPreview` is given. */
  selected: TSurveyType | "linkPreview";
  appearance: TStylingAppearance;
  setPreviewType: (type: TSurveyType) => void;
  /** Adds the Link preview option (ENG-7400). */
  onSelectLinkPreview?: () => void;
}

const optionClassName = (isSelected: boolean) =>
  cn(
    isSelected && "rounded-full bg-slate-200",
    "flex h-7 cursor-pointer items-center px-3 text-sm whitespace-nowrap"
  );

/** Link Survey / App Survey (/ Link preview) under the theme preview. */
export const PreviewTypeSwitch = ({
  selected,
  appearance,
  setPreviewType,
  onSelectLinkPreview,
}: Readonly<PreviewTypeSwitchProps>) => {
  const { t } = useTranslation();
  const isDark = appearance === "dark";
  // Without the Link preview option the preview falls back to the link survey, so that one is selected.
  const shown = selected === "linkPreview" && !onSelectLinkPreview ? "link" : selected;

  return (
    <div className="flex rounded-full border-2 border-slate-300 p-1">
      <TooltipRenderer shouldRender={isDark} tooltipContent={t("workspace.look.link_survey_light_only")}>
        <button
          type="button"
          // Link surveys always render light (D4), so there is no dark link preview to show.
          // aria-disabled rather than disabled: the button stays focusable, so keyboard users
          // reach the tooltip that explains why.
          aria-disabled={isDark}
          aria-pressed={shown === "link"}
          className={cn(
            optionClassName(shown === "link"),
            "aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          )}
          onClick={() => {
            if (!isDark) setPreviewType("link");
          }}>
          {t("common.link_survey")}
        </button>
      </TooltipRenderer>

      <button
        type="button"
        aria-pressed={shown === "app"}
        className={optionClassName(shown === "app")}
        onClick={() => setPreviewType("app")}>
        {t("common.app_survey")}
      </button>

      {/* No dark version (ENG-7400): chat apps pick their own colors, so it stays available in Dark. */}
      {onSelectLinkPreview && (
        <button
          type="button"
          aria-pressed={shown === "linkPreview"}
          className={optionClassName(shown === "linkPreview")}
          onClick={onSelectLinkPreview}>
          {t("workspace.look.link_preview")}
        </button>
      )}
    </div>
  );
};
