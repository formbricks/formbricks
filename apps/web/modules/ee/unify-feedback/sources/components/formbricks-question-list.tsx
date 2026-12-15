"use client";

import { LockIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { UNSUPPORTED_FEEDBACK_SOURCE_ELEMENT_TYPES } from "@formbricks/types/feedback-source";
import { getTSurveyElementTypeEnumName } from "@/modules/survey/lib/elements";
import { Button } from "@/modules/ui/components/button";
import { Checkbox } from "@/modules/ui/components/checkbox";
import { Label } from "@/modules/ui/components/label";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { TUnifySurvey } from "../types";
import { getSelectionElementScope } from "../utils";

interface FormbricksQuestionListProps {
  survey: TUnifySurvey | null;
  selectedQuestionIds: string[];
  onQuestionToggle: (questionId: string) => void;
}

const isUnsupportedElementType = (type: string): boolean =>
  (UNSUPPORTED_FEEDBACK_SOURCE_ELEMENT_TYPES as readonly string[]).includes(type);

export const FormbricksQuestionList = ({
  survey,
  selectedQuestionIds,
  onQuestionToggle,
}: Readonly<FormbricksQuestionListProps>) => {
  const { t } = useTranslation();

  if (!survey) {
    return (
      <div className="rounded-md border border-dashed border-slate-300 p-3">
        <p className="text-sm text-slate-500">{t("workspace.unify.select_a_survey_to_see_questions")}</p>
      </div>
    );
  }

  if (survey.elements.length === 0) {
    return (
      <div className="rounded-md border border-dashed border-slate-300 p-3">
        <p className="text-sm text-slate-500">{t("workspace.unify.survey_has_no_questions")}</p>
      </div>
    );
  }

  const elementScope = getSelectionElementScope(survey, selectedQuestionIds);

  return (
    <div className="space-y-2">
      <div className="max-h-64 space-y-2 overflow-y-auto rounded-md border border-slate-200 p-3">
        {survey.elements.map((element) => {
          const unsupported = isUnsupportedElementType(element.type);
          const isChecked = selectedQuestionIds.includes(element.id);
          const elementTypeLabel = getTSurveyElementTypeEnumName(element.type, t) ?? element.type;
          const inputId = `feedbackSource-question-${element.id}`;

          return (
            <div
              key={element.id}
              className={`flex items-start gap-3 rounded-md border border-slate-100 p-2 ${
                unsupported ? "opacity-60" : ""
              }`}>
              <Checkbox
                id={inputId}
                checked={!unsupported && isChecked}
                disabled={unsupported}
                onCheckedChange={() => {
                  if (!unsupported) {
                    onQuestionToggle(element.id);
                  }
                }}
              />
              <div className="space-y-0.5">
                <div className="flex items-center gap-1.5">
                  <Label htmlFor={inputId} className={unsupported ? "cursor-not-allowed" : "cursor-pointer"}>
                    {element.headline}
                  </Label>
                  {/* A question that cannot be imported stays in the list, locked; the reason is its tooltip. */}
                  {unsupported && (
                    <TooltipRenderer
                      tooltipContent={t("workspace.unify.question_type_not_supported")}
                      triggerClass="inline-flex">
                      <Button type="button" variant="ghost" size="icon-sm" className="text-slate-500">
                        <LockIcon className="size-3.5" aria-hidden="true" />
                        <span className="sr-only">{t("workspace.unify.question_type_not_supported")}</span>
                      </Button>
                    </TooltipRenderer>
                  )}
                </div>
                <p className="text-xs text-slate-500">{elementTypeLabel}</p>
              </div>
            </div>
          );
        })}
      </div>
      {elementScope && (
        <p className="text-xs text-slate-500">
          {elementScope === "all"
            ? t("workspace.unify.question_scope_all")
            : t("workspace.unify.question_scope_specific")}
        </p>
      )}
    </div>
  );
};
