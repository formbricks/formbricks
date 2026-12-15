"use client";

import { AlertTriangleIcon, WandSparklesIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TStylingColorKey } from "@formbricks/types/dark-palette";
import { Button } from "@/modules/ui/components/button";
import type { TKitContrastSurface, TKitContrastWarning } from "../../lib/contrast";

/** The field labels the warning names, as the Colors and text, Card and Background panels show them. */
export const useContrastFieldLabel = () => {
  const { t } = useTranslation();
  const labels: Partial<Record<TStylingColorKey, string>> = {
    brandColor: t("workspace.surveys.edit.brand_color"),
    elementHeadlineColor: t("workspace.look.advanced_styling_field_headline_color"),
    elementDescriptionColor: t("workspace.look.advanced_styling_field_description_color"),
    elementUpperLabelColor: t("workspace.look.advanced_styling_field_upper_label_color"),
    inputTextColor: t("workspace.look.advanced_styling_field_input_text"),
    optionLabelColor: t("workspace.look.advanced_styling_field_option_label"),
    buttonBgColor: t("workspace.look.advanced_styling_field_button_bg"),
    buttonTextColor: t("workspace.look.advanced_styling_field_button_text"),
    progressIndicatorBgColor: t("workspace.look.advanced_styling_field_indicator_bg"),
    footerLinkColor: t("workspace.look.advanced_styling_field_link_color"),
  };
  return (key: TStylingColorKey): string => labels[key] ?? key;
};

/**
 * "3.4 : 1 on the card, needs 4.5 : 1. Make it darker.": the line under a warned field, of the survey style
 * or the email style. Literal keys keep the i18n scanner happy.
 */
export const useContrastFieldMessage = () => {
  const { t } = useTranslation();
  return (warning: Pick<TKitContrastWarning, "ratio" | "minimum" | "direction" | "against">): string => {
    const values = {
      ratio: warning.ratio.toFixed(1),
      minimum: String(warning.minimum),
      direction: warning.direction,
    };
    const messages: Record<TKitContrastSurface, string> = {
      card: t("workspace.settings.brand_kits.editor.contrast_on_card", values),
      input: t("workspace.settings.brand_kits.editor.contrast_on_input", values),
      option: t("workspace.settings.brand_kits.editor.contrast_on_option", values),
      button: t("workspace.settings.brand_kits.editor.contrast_on_button", values),
      background: t("workspace.settings.brand_kits.editor.contrast_on_background", values),
    };
    return messages[warning.against];
  };
};

/** "Headline color on the card · Light": an entry names the surface, so one color on two reads as two. */
const useContrastEntryLabel = () => {
  const { t } = useTranslation();
  const getLabel = useContrastFieldLabel();
  return (warning: TKitContrastWarning): string => {
    const values = {
      field: getLabel(warning.key),
      appearance:
        warning.appearance === "light"
          ? t("workspace.look.appearance_light")
          : t("workspace.look.appearance_dark"),
    };
    const entries: Record<TKitContrastSurface, string> = {
      card: t("workspace.settings.brand_kits.editor.contrast_entry_card", values),
      input: t("workspace.settings.brand_kits.editor.contrast_entry_input", values),
      option: t("workspace.settings.brand_kits.editor.contrast_entry_option", values),
      button: t("workspace.settings.brand_kits.editor.contrast_entry_button", values),
      background: t("workspace.settings.brand_kits.editor.contrast_entry_background", values),
    };
    return entries[warning.against];
  };
};

interface KitContrastWarningProps {
  warnings: TKitContrastWarning[];
  onSelect: (warning: TKitContrastWarning) => void;
  /** Moves each warned color just far enough to clear its minimum; absent, no button is shown. */
  onAdjust?: () => void;
  /** The brand color has a Dark warning the button can't fix: it has one value for Light and Dark. */
  isBrandColorLeft?: boolean;
}

/**
 * The one contrast warning at the top of Colors and text (ENG-7669): every hard-to-read kit color, in
 * Light and in Dark. Each entry is a button that switches to its appearance and focuses its field;
 * "Adjust colors for readability" fixes what it can at once, and a line says what is left to the user. The box is an `<output>`, a polite live
 * region, so screen readers hear it appear and change.
 */
export const KitContrastWarning = ({
  warnings,
  onSelect,
  onAdjust,
  isBrandColorLeft = false,
}: Readonly<KitContrastWarningProps>) => {
  const { t } = useTranslation();
  const getEntryLabel = useContrastEntryLabel();

  if (warnings.length === 0) return null;

  return (
    <output className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
      <AlertTriangleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="block space-y-1">
        <span className="block font-medium">
          {t("workspace.settings.brand_kits.editor.contrast_warning", { count: warnings.length })}
        </span>
        <ul className="space-y-0.5">
          {warnings.map((warning) => (
            <li key={`${warning.key}-${warning.appearance}-${warning.against}`}>
              <button
                type="button"
                className="rounded-sm underline underline-offset-2 hover:text-amber-900 focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:outline-hidden"
                onClick={() => onSelect(warning)}>
                {getEntryLabel(warning)}
              </button>{" "}
              <span className="tabular-nums">
                {t("workspace.settings.brand_kits.editor.contrast_ratio", {
                  ratio: warning.ratio.toFixed(1),
                })}
              </span>
            </li>
          ))}
        </ul>
        {isBrandColorLeft && (
          <span className="block">{t("workspace.settings.brand_kits.editor.contrast_brand_color_left")}</span>
        )}
        {onAdjust && (
          <Button type="button" variant="secondary" size="sm" className="mt-2" onClick={onAdjust}>
            <WandSparklesIcon className="size-3.5" aria-hidden />
            {t("workspace.settings.brand_kits.editor.contrast_adjust")}
          </Button>
        )}
      </span>
    </output>
  );
};
