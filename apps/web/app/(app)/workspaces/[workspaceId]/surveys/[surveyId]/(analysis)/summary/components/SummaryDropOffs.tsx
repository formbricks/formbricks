"use client";

import { TimerIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveySummary } from "@formbricks/types/surveys/types";
import { recallToHeadline } from "@/lib/utils/recall";
import { formatTextWithSlashes } from "@/modules/survey/editor/lib/utils";
import { getElementIcon } from "@/modules/survey/lib/elements";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";

interface SummaryDropOffsProps {
  readonly dropOff: TSurveySummary["dropOff"];
  readonly survey: TSurvey;
}

export const SummaryDropOffs = ({ dropOff, survey }: SummaryDropOffsProps) => {
  const { t } = useTranslation();
  const getIcon = (elementType: TSurveyElementTypeEnum) => {
    const Icon = getElementIcon(elementType, t);
    if (!Icon) return null;
    return <Icon className="mt-[3px] size-5 shrink-0 text-slate-600" />;
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-xs">
      <div className="">
        <div className="grid min-h-10 grid-cols-6 items-center rounded-t-xl border-b border-slate-200 bg-slate-100 text-sm font-semibold text-slate-600">
          <div className="col-span-3 px-4 md:px-6">{t("common.questions")}</div>
          <div className="flex justify-end px-4 md:px-6">
            <TooltipProvider delayDuration={50}>
              <Tooltip>
                <TooltipTrigger>
                  <TimerIcon className="size-5" />
                </TooltipTrigger>
                <TooltipContent side={"top"}>
                  <p className="text-center font-normal">{t("workspace.surveys.summary.ttc_tooltip")}</p>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
          <div className="px-4 text-right md:px-6">{t("workspace.surveys.summary.impressions")}</div>
          <div className="px-4 text-right md:mr-1 md:pr-6 md:pl-6">
            {t("workspace.surveys.summary.drop_offs")}
          </div>
        </div>
        {dropOff.map((quesDropOff) => (
          <div
            key={quesDropOff.elementId}
            data-testid={`drop-off-row-${quesDropOff.elementId}`}
            className="grid grid-cols-6 items-start border-b border-slate-100 text-xs text-slate-800 md:text-sm">
            <div className="col-span-3 flex gap-3 px-4 py-2 md:px-6">
              {getIcon(quesDropOff.elementType)}
              <p>
                {formatTextWithSlashes(
                  recallToHeadline(
                    {
                      ["default"]: quesDropOff.headline,
                    },
                    survey,
                    true,
                    "default"
                  )["default"],
                  "@",
                  ["text-sm"]
                )}
              </p>
            </div>
            <div className="px-4 py-2 text-right font-mono font-medium whitespace-pre-wrap md:px-6">
              {quesDropOff.ttc > 0 ? (quesDropOff.ttc / 1000).toFixed(2) + "s" : "N/A"}
            </div>
            <div className="px-4 py-2 text-right font-mono font-medium whitespace-pre-wrap md:px-6">
              {quesDropOff.impressions}
            </div>
            <div className="px-4 py-2 text-right md:px-6">
              <span className="mr-1 inline-block w-fit rounded-xl bg-slate-100 px-2 py-1 text-left text-xs">
                {Math.round(quesDropOff.dropOffPercentage)}%
              </span>
              <span className="mr-1 font-mono font-medium">{quesDropOff.dropOffCount}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
