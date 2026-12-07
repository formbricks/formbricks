"use client";

import { useTranslation } from "react-i18next";
import { OTHER_OPTION_ID } from "@formbricks/types/surveys/codes";
import type {
  TSurveyElement,
  TSurveyMultipleChoiceElement,
  TSurveyRankingElement,
} from "@formbricks/types/surveys/elements";
import { getOtherTextFrom, getOtherTextSources } from "@formbricks/types/surveys/other-text-piping";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getElementPickerLabel } from "@/modules/survey/editor/lib/utils";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";

/**
 * The picker's value for "no source": Radix Select can't take an empty string, and a question id can't
 * contain a space, so this can't be a question's id.
 */
const NO_SOURCE = "no source";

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
  const current = getOtherTextFrom(element);
  const sources = getOtherTextSources(localSurvey.blocks, element.id);
  const hasOther = element.choices.some((choice) => choice.id === OTHER_OPTION_ID);

  if (!hasOther || (sources.length === 0 && current === undefined)) return null;

  // A source that is gone or no longer qualifies stays selectable, so the author sees it and can reset it.
  const isCurrentListed = current === undefined || sources.some((source) => source.id === current);

  return (
    <div className="mt-3">
      <Label htmlFor={`other-text-from-${element.id}`}>
        {t("workspace.surveys.edit.other_text_from_label")}
      </Label>
      <Select
        value={current ?? NO_SOURCE}
        onValueChange={(value) =>
          updateElement(elementIdx, { otherTextFrom: value === NO_SOURCE ? undefined : value })
        }>
        <SelectTrigger id={`other-text-from-${element.id}`} className="mt-2 bg-white">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NO_SOURCE}>{t("workspace.surveys.edit.other_text_from_none")}</SelectItem>
          {sources.map((source) => (
            <SelectItem key={source.id} value={source.id} className="truncate">
              {getElementPickerLabel(localSurvey, source, t)}
            </SelectItem>
          ))}
          {!isCurrentListed && (
            <SelectItem value={current}>{t("workspace.surveys.edit.other_text_from_unavailable")}</SelectItem>
          )}
        </SelectContent>
      </Select>
    </div>
  );
};
