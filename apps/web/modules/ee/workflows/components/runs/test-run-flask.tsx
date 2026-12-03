"use client";

import { FlaskConicalIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { InfoTooltipContent } from "@/modules/ui/components/info-tooltip";
import { Tooltip, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";

/**
 * Marks a Test run wherever runs are listed: the Test button's flask, explained in the Flow editor's
 * dark tooltip ("This is a test run. …"); "Test" for screen readers.
 */
export const TestRunFlask = ({ className }: Readonly<{ className?: string }>) => {
  const { t } = useTranslation();
  return (
    <TooltipProvider delayDuration={80}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className={className ?? "flex shrink-0 text-slate-500"}>
            <FlaskConicalIcon className="size-3.5" aria-hidden="true" />
            <span className="sr-only">{t("workspace.workflows.run_test_badge")}</span>
          </span>
        </TooltipTrigger>
        <InfoTooltipContent>{t("workspace.workflows.run_test_tooltip")}</InfoTooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
};
