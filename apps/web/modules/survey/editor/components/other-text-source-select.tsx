"use client";

import { useTranslation } from "react-i18next";
import type {
  TSurveyElement,
  TSurveyMultipleChoiceElement,
  TSurveyRankingElement,
} from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  NO_OTHER_TEXT_SOURCE,
  getOtherTextSourcePicker,
  otherTextFromPickerValue,
} from "@/modules/survey/editor/lib/other-text-source";
import { getElementPickerLabel } from "@/modules/survey/editor/lib/utils";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";

interface OtherTextSourceSelectProps {
  readonly localSurvey: TSurvey;
  readonly element: TSurveyMultipleChoiceElement | TSurveyRankingElement;
  readonly elementIdx: number;
  readonly updateElement: (elementIdx: number, updatedAttributes: Partial<TSurveyElement>) => void;
}

/**
 * Piped "Other" text (ENG-7427): which earlier question's "Other – please specify" text this
 * question's "Other" option shows, ready to pick. Shown only when the question has an "Other" option
 * and an earlier question could fill it, or when it already names a source.
 */
export const OtherTextSourceSelect = ({
  localSurvey,
  element,
  elementIdx,
  updateElement,
}: OtherTextSourceSelectProps) => {
  const { t } = useTranslation();
  const picker = getOtherTextSourcePicker(localSurvey, element);
  if (!picker) return null;

  return (
    <div className="mt-3">
      <Label htmlFor={`other-text-from-${element.id}`}>
        {t("workspace.surveys.edit.other_text_from_label")}
      </Label>
      <Select
        value={picker.value}
        onValueChange={(value) =>
          updateElement(elementIdx, { otherTextFrom: otherTextFromPickerValue(value) })
        }>
        <SelectTrigger id={`other-text-from-${element.id}`} className="mt-2 bg-white">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NO_OTHER_TEXT_SOURCE}>
            {t("workspace.surveys.edit.other_text_from_none")}
          </SelectItem>
          {picker.sources.map((source) => (
            <SelectItem key={source.id} value={source.id} className="truncate">
              {getElementPickerLabel(localSurvey, source, t)}
            </SelectItem>
          ))}
          {picker.unavailableSourceId !== undefined && (
            <SelectItem value={picker.unavailableSourceId}>
              {t("workspace.surveys.edit.other_text_from_unavailable")}
            </SelectItem>
          )}
        </SelectContent>
      </Select>
    </div>
  );
};
