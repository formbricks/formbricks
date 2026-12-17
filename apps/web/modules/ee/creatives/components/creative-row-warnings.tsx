"use client";

import { TriangleAlertIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { CreativeWarningZodType } from "@formbricks/api-v3-schemas";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { useCreativeWarningText } from "../hooks/use-creative-warning-text";

interface CreativeRowWarningsProps {
  warnings: CreativeWarningZodType[];
  /** Names of the Active creatives this one could overlap on the same page. */
  overlapNames: string[];
  /** A Pop-up's overlaps are other Pop-ups that could match the same page, of which only the newest shows. */
  isPopup?: boolean;
}

/** The warning icon on a list row that needs attention, with every reason in its tooltip. */
export const CreativeRowWarnings = ({
  warnings,
  overlapNames,
  isPopup = false,
}: Readonly<CreativeRowWarningsProps>) => {
  const { t } = useTranslation();
  const toText = useCreativeWarningText();
  const lines = warnings.map(toText);
  if (overlapNames.length > 0) {
    const names = overlapNames.map((name) => `"${name}"`).join(", ");
    lines.push(
      isPopup
        ? t("workspace.creatives.warning_popup_overlap", { names })
        : t("workspace.creatives.warning_overlap", { names })
    );
  }
  if (lines.length === 0) return null;

  return (
    <TooltipRenderer
      tooltipContent={
        <ul className="space-y-1">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      }
      className="max-w-xs"
      triggerClass="inline-flex shrink-0 cursor-help">
      <TriangleAlertIcon className="size-4 text-amber-500" aria-hidden="true" />
      <span className="sr-only">{lines.join(" ")}</span>
    </TooltipRenderer>
  );
};
