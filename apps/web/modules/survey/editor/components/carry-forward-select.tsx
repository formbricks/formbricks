"use client";

import { createId } from "@paralleldrive/cuid2";
import { useState } from "react";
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
import { OptionsSwitch } from "@/modules/ui/components/options-switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";

type TCarryForwardMode = "off" | "on";

interface CarryForwardSelectProps {
  readonly localSurvey: TSurvey;
  readonly element: TSurveyElement;
  readonly elementIdx: number;
  readonly updateElement: (elementIdx: number, updatedAttributes: Partial<TSurveyElement>) => void;
}

/**
 * Carry forward (ENG-7427): which earlier question's picked options this question offers. Shown when
 * an earlier question has options to carry, or when the question carries already. The tabs turn it on
 * or off; the question to carry from is picked only once it is on.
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
  // "On" with no question picked yet lives only here: nothing is carried until a question is chosen.
  const [mode, setMode] = useState<TCarryForwardMode>(current ? "on" : "off");
  if (sources.length === 0 && !current) return null;
  // A source left without options to carry still shows as the one chosen.
  const listed =
    current && !sources.some((source) => source.id === current.id) ? [...sources, current] : sources;
  const isOn = mode === "on" || Boolean(current);

  const setSource = (sourceId: string | undefined) =>
    updateElement(elementIdx, getCarryForwardUpdate(localSurvey, element, sourceId, createId));

  const handleModeChange = (value: string) => {
    const nextMode = value as TCarryForwardMode;
    setMode(nextMode);
    if (nextMode === "off" && current) setSource(undefined);
  };

  return (
    <div className="mt-2">
      <OptionsSwitch
        options={[
          { value: "off", label: t("workspace.surveys.edit.carry_forward_off") },
          { value: "on", label: t("workspace.surveys.edit.carry_forward_on") },
        ]}
        currentOption={isOn ? "on" : "off"}
        handleOptionChange={handleModeChange}
      />
      {isOn && (
        <div className="mt-3">
          <Label htmlFor={`carry-forward-${element.id}`}>
            {t("workspace.surveys.edit.carry_forward_source")}
          </Label>
          <div className="mt-2">
            <Select value={current?.id ?? ""} onValueChange={(value: string) => setSource(value)}>
              <SelectTrigger id={`carry-forward-${element.id}`} className="w-full max-w-md overflow-hidden">
                <SelectValue placeholder={t("workspace.surveys.edit.carry_forward_select_source")} />
              </SelectTrigger>
              <SelectContent>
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
      )}
    </div>
  );
};
