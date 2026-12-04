"use client";

import { useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import type { TWorkflowSurveyOption } from "@/modules/ee/workflows/hooks/use-trigger-survey-picker";
import { isSurveyVisibilityEnabledAtom } from "@/modules/ee/workflows/state/editor";
import { RestrictedSurveyHint } from "@/modules/survey/visibility/components/restricted-survey-hint";
import { isRestrictedSurveyPick } from "@/modules/survey/visibility/lib/outbound";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";

interface WorkflowSurveySelectProps {
  /** The select trigger's element id, for the field's label and the problems dialog's jump. */
  id: string;
  /** The picked survey's id; "" when none is picked. */
  value: string;
  surveys: readonly TWorkflowSurveyOption[];
  isLoading: boolean;
  disabled: boolean;
  isInvalid: boolean;
  /** The field error's id, linked to the trigger while the field is invalid. */
  errorId?: string;
  placeholder: string;
  /** Shown in the list when there is no survey to pick. */
  emptyText: string;
  onValueChange: (surveyId: string) => void;
}

/**
 * The survey select of the Response completed trigger and the Create invite step: every survey the list
 * gives, with a restricted one disabled and marked while survey visibility is enforced (ENG-3395). The
 * picked survey stays selectable, so a step bound to one that became restricted can be replaced.
 */
export const WorkflowSurveySelect = ({
  id,
  value,
  surveys,
  isLoading,
  disabled,
  isInvalid,
  errorId,
  placeholder,
  emptyText,
  onValueChange,
}: Readonly<WorkflowSurveySelectProps>) => {
  const { t } = useTranslation();
  const isSurveyVisibilityEnabled = useAtomValue(isSurveyVisibilityEnabledAtom);
  const attachedSurveyIds = value ? [value] : [];
  return (
    <Select value={value || undefined} onValueChange={onValueChange} disabled={disabled || isLoading}>
      <SelectTrigger
        id={id}
        aria-invalid={isInvalid}
        aria-describedby={isInvalid ? errorId : undefined}
        className={cn("h-10 bg-white", isInvalid && "border-red-500")}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {surveys.length === 0 ? (
          <div className="px-3 py-2 text-sm text-slate-500">
            {isLoading ? t("common.loading") : emptyText}
          </div>
        ) : (
          surveys.map((survey) => {
            const isRestrictedPick = isRestrictedSurveyPick(
              isSurveyVisibilityEnabled,
              survey,
              attachedSurveyIds
            );
            return (
              <SelectItem key={survey.id} value={survey.id} disabled={isRestrictedPick}>
                <span className="flex items-center gap-x-2">
                  {survey.name}
                  {isRestrictedPick && <RestrictedSurveyHint kind="restricted" />}
                </span>
              </SelectItem>
            );
          })
        )}
      </SelectContent>
    </Select>
  );
};
