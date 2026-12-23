"use client";

import { AlertTriangleIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import type { TCreativeContrastWarning } from "../../lib/contrast";

// Long enough to outlast a drag in the colour picker, like the survey's contrast warnings.
const WARNINGS_SETTLE_MS = 400;

/**
 * The contrast warning of the appearance being edited, like the survey's dark contrast warnings, once the
 * colours stop changing, so the warning and the Colors header's dot don't flicker mid-drag.
 */
export const useSettledContrastWarning = (
  warning: TCreativeContrastWarning | null,
  appearance: TStylingAppearance
): TCreativeContrastWarning | null => {
  // Debounced as a string: the warning is a new object on every render.
  const settled = JSON.parse(
    useDebouncedValue(JSON.stringify(warning), WARNINGS_SETTLE_MS)
  ) as TCreativeContrastWarning | null;
  // Switching appearance hides the other one's warning at once rather than after the delay.
  return settled?.appearance === appearance ? settled : null;
};

/** The Colors card's warning: text on the background below WCAG AA, with the ratio it reaches. */
export const ContrastWarning = ({ warning }: Readonly<{ warning: TCreativeContrastWarning }>) => {
  const { t } = useTranslation();
  const values = { ratio: warning.ratio.toFixed(1) };
  return (
    <output className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
      <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>
        {/* Literal keys keep the i18n scanner happy. */}
        {warning.appearance === "dark"
          ? t("workspace.creatives.editor.contrast_warning_dark", values)
          : t("workspace.creatives.editor.contrast_warning_light", values)}
      </span>
    </output>
  );
};
