"use client";

import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import type { TAutosaveState } from "../../hooks/use-draft-autosave";

/**
 * A draft's save state in the top bar. Autosaves never toast, so a refused one stays here, red, with the
 * reason in its tooltip, until a save lands. A live region, so a screen reader hears it change.
 */
export const AutosaveNote = ({
  state,
  error,
  blockedReason,
}: Readonly<{ state: TAutosaveState; error: string | null; blockedReason: string }>) => {
  const { t } = useTranslation();
  const isProblem = state === "failed" || state === "blocked";
  let label = t("workspace.surveys.distributions.editor.saved");
  if (state === "pending" || state === "saving") label = t("workspace.surveys.distributions.editor.saving");
  if (isProblem) label = t("workspace.surveys.distributions.editor.not_saved");
  const reason = state === "blocked" ? blockedReason : (error ?? "");

  return (
    <TooltipRenderer shouldRender={isProblem} tooltipContent={reason}>
      <output
        aria-live="polite"
        className={cn("text-xs whitespace-nowrap", isProblem ? "text-red-700" : "text-slate-500")}>
        {label}
        {isProblem && <span className="sr-only">. {reason}</span>}
      </output>
    </TooltipRenderer>
  );
};
