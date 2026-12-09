"use client";

import { createId } from "@paralleldrive/cuid2";
import { useTranslation } from "react-i18next";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  getCarryForwardSource,
  getCarryForwardSources,
  getCarryForwardUpdate,
} from "@/modules/survey/editor/lib/carry-forward";
import { getElementPickerLabel } from "@/modules/survey/editor/lib/utils";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";

const OFF = "__none__";

interface CarryForwardSelectProps {
  readonly localSurvey: TSurvey;
  readonly element: TSurveyElement;
  readonly elementIdx: number;
  readonly updateElement: (elementIdx: number, updatedAttributes: Partial<TSurveyElement>) => void;
}

/**
 * Carry forward (ENG-7427): which earlier question's picked options this question offers. Shown when
 * an earlier question has options to carry, or when the question carries already.
 */
export const CarryForwardSelect = ({
  localSurvey,
  element,
  elementIdx,
  updateElement,
}: CarryForwardSelectProps) => {
  const { t } = useTranslation();
  const sources = getCarryForwardSources(localSurvey, element.id);
  const current = getCarryForwardSource(localSurvey, element);
  if (sources.length === 0 && !current) return null;
  // A source left without options to carry still shows as the one chosen.
  const listed =
    current && !sources.some((source) => source.id === current.id) ? [...sources, current] : sources;

  return (
    <div className="mt-3">
      <Label htmlFor={`carry-forward-${element.id}`}>{t("workspace.surveys.edit.carry_forward_label")}</Label>
      <div className="mt-2">
        <Select
          value={current?.id ?? OFF}
          onValueChange={(value: string) =>
            updateElement(
              elementIdx,
              getCarryForwardUpdate(localSurvey, element, value === OFF ? undefined : value, createId)
            )
          }>
          <SelectTrigger id={`carry-forward-${element.id}`} className="w-full max-w-md overflow-hidden">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={OFF}>{t("workspace.surveys.edit.carry_forward_off")}</SelectItem>
            {listed.map((source) => {
              const label = getElementPickerLabel(localSurvey, source, t);
              return (
                <SelectItem key={source.id} value={source.id} title={label}>
                  {label}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
      </div>
      {current && (
        <p className="mt-1 text-xs text-slate-500">{t("workspace.surveys.edit.carry_forward_help")}</p>
      )}
    </div>
  );
};
