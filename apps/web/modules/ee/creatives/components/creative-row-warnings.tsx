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

/** How many overlapping creatives the warning names; the rest are counted. */
const MAX_NAMED_OVERLAPS = 3;

/** The warning icon on a list row that needs attention, with every reason in its tooltip. */
export const CreativeRowWarnings = ({
  warnings,
  overlapNames,
  isPopup = false,
}: Readonly<CreativeRowWarningsProps>) => {
  const { t, i18n } = useTranslation();
  const toText = useCreativeWarningText();
  const lines = warnings.map(toText);
  if (overlapNames.length > 0) {
    const named = overlapNames.slice(0, MAX_NAMED_OVERLAPS).map((name) => `"${name}"`);
    const more = overlapNames.length - named.length;
    const names =
      more > 0
        ? t("workspace.creatives.overlap_names_and_more", {
            names: new Intl.ListFormat(i18n.language, { type: "unit" }).format(named),
            count: more,
          })
        : new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(named);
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
      // A tab stop, so a keyboard opens the tooltip too.
      focusableTrigger
      triggerClass="inline-flex shrink-0 cursor-help rounded-sm">
      <TriangleAlertIcon className="size-4 text-amber-500" aria-hidden="true" />
      <span className="sr-only">{lines.join(" ")}</span>
    </TooltipRenderer>
  );
};
