"use client";

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { type TFinishLater, ZFinishLater } from "@formbricks/types/surveys/finish-later";
import { FINISH_LATER_DURATIONS } from "@formbricks/types/surveys/finish-later-duration";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { getFinishLaterDurationLabel } from "./duration-label";

interface FinishLaterSettingProps {
  value: TFinishLater;
  onChange: (value: TFinishLater) => void;
  htmlId: string;
  /** What else the creator should know on this surface, under the description. */
  note?: ReactNode;
  /** The survey can show in mobile apps, where no browser closes. */
  showsInApps?: boolean;
  /** Continuing is always possible here, whatever is stored: the switch shows on and can't be changed. */
  isAlwaysOn?: boolean;
  disabled?: boolean;
  customContainerClass?: string;
}

/** "Allow respondents to finish later" and how long a response stays in progress. */
export const FinishLaterSetting = ({
  value,
  onChange,
  htmlId,
  note,
  showsInApps = false,
  isAlwaysOn = false,
  disabled = false,
  customContainerClass,
}: Readonly<FinishLaterSettingProps>) => {
  const { t } = useTranslation();
  const durationId = `${htmlId}Duration`;

  return (
    <AdvancedOptionToggle
      htmlId={htmlId}
      customContainerClass={customContainerClass}
      isChecked={isAlwaysOn || value.enabled}
      onToggle={(enabled) => onChange({ ...value, enabled })}
      disabled={isAlwaysOn || disabled}
      title={t("workspace.surveys.finish_later.allow")}
      description={
        <>
          {!isAlwaysOn && t("workspace.surveys.finish_later.allow_description")}
          {note && <span className="block">{note}</span>}
        </>
      }
      childBorder>
      {!isAlwaysOn && (
        <div className="w-full space-y-2 p-4">
          <Label htmlFor={durationId}>{t("workspace.surveys.finish_later.duration")}</Label>
          <div id={`${durationId}-help`} className="space-y-2 text-xs text-slate-500">
            {value.duration === "browserClose" && (
              <p>{t("workspace.surveys.finish_later.browser_close_limit")}</p>
            )}
            {value.duration === "browserClose" && showsInApps && (
              <p>{t("workspace.surveys.finish_later.browser_close_in_apps")}</p>
            )}
            <p>{t("workspace.surveys.finish_later.duration_description")}</p>
            <p>{t("workspace.surveys.finish_later.shared_device_hint")}</p>
          </div>
          <Select
            value={value.duration}
            onValueChange={(duration) => onChange(ZFinishLater.parse({ ...value, duration }))}
            disabled={disabled}>
            <SelectTrigger id={durationId} aria-describedby={`${durationId}-help`} className="bg-white">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FINISH_LATER_DURATIONS.map((duration) => (
                <SelectItem key={duration} value={duration}>
                  {getFinishLaterDurationLabel(duration, t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </AdvancedOptionToggle>
  );
};
