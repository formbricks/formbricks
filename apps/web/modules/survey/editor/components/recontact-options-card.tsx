"use client";

import { RepeatIcon } from "lucide-react";
import { type Dispatch, type SetStateAction, useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import {
  MAX_DISPLAY_INTERVAL_DAYS,
  MIN_DISPLAY_INTERVAL_DAYS,
} from "@formbricks/types/surveys/display-interval";
import { TSurvey } from "@formbricks/types/surveys/types";
import { cn } from "@/lib/cn";
import type { TCreativeOpenedMode } from "@/modules/ee/creatives/lib/survey-side";
import { useSettingsCardIssues, useSettingsCardOpen } from "@/modules/survey/editor/hooks/use-settings-card";
import {
  type TRecontactOption,
  getDisplayIntervalDaysText,
  getRecontactOption,
  parseDisplayIntervalDays,
  pickRecontactOption,
} from "@/modules/survey/editor/lib/recontact-option";
import { formatRecontactOptions } from "@/modules/survey/editor/lib/recontact-summary-text";
import { getRecontactSummary } from "@/modules/survey/editor/lib/settings-cards";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import { RadioGroup, RadioGroupItem } from "@/modules/ui/components/radio-group";

interface DisplayOption {
  id: TRecontactOption;
  name: string;
  description: string;
}

interface WaitingTimeOption {
  id: "respect" | "ignore" | "overwrite";
  value: number | null;
  name: string;
  description: string;
}

interface RecontactOptionsCardProps {
  localSurvey: TSurvey;
  setLocalSurvey: Dispatch<SetStateAction<TSurvey>>;
  /**
   * How creatives open the survey, if any. A click ignores these settings (ENG-3579): they are
   * switched off when only creatives open it, and noted as popup-only when it has actions too. A Pop-up
   * that shows the survey follows them, so they stay on whatever else opens it.
   */
  creativeOpenedMode?: TCreativeOpenedMode | null;
}

export const RecontactOptionsCard = ({
  localSurvey,
  setLocalSurvey,
  creativeOpenedMode = null,
}: Readonly<RecontactOptionsCardProps>) => {
  const { t } = useTranslation();
  const isDisabled = creativeOpenedMode === "creativesOnly";
  const creativeNote: Record<TCreativeOpenedMode, string> = {
    creativesOnly: t("workspace.creatives.survey_side.recontact_creatives_only"),
    creativesAndActions: t("workspace.creatives.survey_side.recontact_creatives_and_actions"),
    shownByPopup: t("workspace.creatives.survey_side.recontact_shown_by_popup"),
  };

  const waitingTimeOptions: WaitingTimeOption[] = useMemo(
    () => [
      {
        id: "respect",
        value: null,
        name: t("workspace.surveys.edit.respect_global_cooldown_period"),
        description: t("workspace.surveys.edit.respect_global_cooldown_period_description"),
      },
      {
        id: "ignore",
        value: 0,
        name: t("workspace.surveys.edit.ignore_global_cooldown_period"),
        description: t("workspace.surveys.edit.ignore_global_cooldown_period_description"),
      },
      {
        id: "overwrite",
        value: 1,
        name: t("workspace.surveys.edit.overwrite_global_cooldown_period"),
        description: t("workspace.surveys.edit.overwrite_global_cooldown_period_description"),
      },
    ],
    [t]
  );

  const displayOptions: DisplayOption[] = useMemo(
    () => [
      {
        id: "displayOnce",
        name: t("workspace.surveys.edit.show_only_once"),
        description: t("workspace.surveys.edit.the_survey_will_be_shown_once_even_if_person_doesnt_respond"),
      },
      {
        id: "displaySome",
        name: t("workspace.surveys.edit.show_multiple_times"),
        description: t("workspace.surveys.edit.the_survey_will_be_shown_multiple_times_until_they_respond"),
      },
      {
        id: "displayAtIntervals",
        name: t("workspace.surveys.edit.show_at_intervals_until_they_respond"),
        description: t("workspace.surveys.edit.show_at_intervals_until_they_respond_description"),
      },
      {
        id: "displayMultiple",
        name: t("workspace.surveys.edit.until_they_submit_a_response"),
        description: t("workspace.surveys.edit.if_you_really_want_that_answer_ask_until_you_get_it"),
      },
      {
        id: "respondMultiple",
        name: t("workspace.surveys.edit.keep_showing_while_conditions_match"),
        description: t("workspace.surveys.edit.even_after_they_submitted_a_response_e_g_feedback_box"),
      },
    ],
    [t]
  );

  const hasIssue = useSettingsCardIssues("recontact").length > 0;
  const [open, setOpen] = useSettingsCardOpen(false, hasIssue);
  const [inputDays, setInputDays] = useState(
    localSurvey.recontactDays !== null && localSurvey.recontactDays > 0 ? localSurvey.recontactDays : 1
  );
  const [displayLimit, setDisplayLimit] = useState(localSurvey.displayLimit ?? 1);
  const [typedIntervalDays, setTypedIntervalDays] = useState<string | null>(null);

  const recontactOption = getRecontactOption(localSurvey);

  // Determine current waiting time option
  const getWaitingTimeOption = (): "respect" | "ignore" | "overwrite" => {
    if (localSurvey.recontactDays === null) return "respect";
    if (localSurvey.recontactDays === 0) return "ignore";
    return "overwrite";
  };

  const handleWaitingTimeChange = (optionId: string) => {
    const option = waitingTimeOptions.find((opt) => opt.id === optionId);
    if (option) {
      const recontactDays = option.id === "overwrite" ? inputDays : option.value;
      setLocalSurvey((survey) => ({ ...survey, recontactDays }));
    }
  };

  const handleOverwriteDaysChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    let value = Number(event.target.value);
    if (Number.isNaN(value) || value < 1) {
      value = 1;
    } else if (value > 365) {
      value = 365;
    }
    setInputDays(value);

    setLocalSurvey((survey) => ({ ...survey, recontactDays: value }));
  };

  const handleDisplayLimitChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    let value = Number(event.target.value);
    if (Number.isNaN(value) || value < 1) {
      value = 1;
    }
    setDisplayLimit(value);

    setLocalSurvey((survey) => ({ ...survey, displayLimit: value }));
  };

  // Switching to a link survey collapses the card. Adjusted during render.
  const [seenSurveyType, setSeenSurveyType] = useState(localSurvey.type);
  if (localSurvey.type !== seenSurveyType) {
    setSeenSurveyType(localSurvey.type);
    if (localSurvey.type === "link") setOpen(false);
  }

  if (localSurvey.type === "link") {
    return null; // Hide card completely
  }

  const getSummary = () => {
    const summary = getRecontactSummary(localSurvey, creativeOpenedMode === "creativesOnly");
    if (summary.kind === "creativesOnly") return t("workspace.surveys.edit.card_summary.opened_by_creatives");
    return formatRecontactOptions(summary, t);
  };

  return (
    <EditorPanel
      title={t("workspace.surveys.edit.visibility_and_recontact")}
      icon={RepeatIcon}
      open={open}
      onOpenChange={setOpen}
      triggerId="recontactOptionsCardTrigger"
      summary={getSummary()}
      attention={hasIssue ? "error" : undefined}
      description={t("workspace.surveys.edit.visibility_and_recontact_description")}>
      {creativeOpenedMode && (
        // The default size wraps: the small one cuts the sentence off at one line.
        <Alert variant="info" alertRole="status">
          <AlertDescription>{creativeNote[creativeOpenedMode]}</AlertDescription>
        </Alert>
      )}
      <div className={cn(isDisabled && "opacity-60")}>
        {/* Waiting Time Section */}
        <div className="mb-4 space-y-1 px-1">
          <h3 className="font-semibold text-slate-800">
            {t("workspace.surveys.edit.cooldown_period_across_surveys")}
          </h3>
          <p className="text-sm text-slate-500">
            {t("workspace.surveys.edit.cooldown_period_across_surveys_description")}
          </p>
        </div>

        <RadioGroup
          value={getWaitingTimeOption()}
          className="flex flex-col gap-y-3"
          disabled={isDisabled}
          onValueChange={handleWaitingTimeChange}>
          {waitingTimeOptions.map((option) => (
            <div key={option.id}>
              <Label
                htmlFor={`cooldown-period-${option.id}`}
                className={cn(
                  "flex w-full items-center rounded-lg border bg-slate-50 p-4",
                  isDisabled ? "cursor-not-allowed" : "cursor-pointer"
                )}
                data-testid={`cooldown-period-option-${option.id}`}>
                <RadioGroupItem
                  value={option.id}
                  id={`cooldown-period-${option.id}`}
                  className="mx-5 disabled:border-slate-400 aria-checked:border-2 aria-checked:border-brand-dark"
                />
                <div>
                  <p className="font-semibold text-slate-700">{option.name}</p>
                  <p className="mt-2 text-xs font-normal text-slate-600">{option.description}</p>
                </div>
              </Label>
              {option.id === "overwrite" && getWaitingTimeOption() === "overwrite" && (
                <div className="border-t-none -mt-1.5 w-full rounded-b-lg border bg-slate-50 p-4">
                  <Label htmlFor="overwriteDays" className="block leading-5 font-normal text-slate-700">
                    <Trans
                      i18nKey="workspace.surveys.edit.wait_n_days_before_showing_this_survey_again"
                      components={{
                        daysInput: (
                          <Input
                            type="number"
                            min="1"
                            max="365"
                            id="overwriteDays"
                            disabled={isDisabled}
                            value={inputDays}
                            onChange={handleOverwriteDaysChange}
                            className="mr-2 ml-2 inline w-20 bg-white text-center text-sm"
                          />
                        ),
                      }}
                    />
                  </Label>
                </div>
              )}
            </div>
          ))}
        </RadioGroup>
      </div>

      <hr className="text-slate-200" />

      <div className={cn(isDisabled && "opacity-60")}>
        {/* Recontact Options Section */}
        <div className="mb-4 space-y-1 px-1">
          <h3 className="font-semibold text-slate-800">
            {t("workspace.surveys.edit.recontact_options_section")}
          </h3>
          <p className="text-sm text-slate-500">
            {t("workspace.surveys.edit.recontact_options_section_description")}
          </p>
        </div>

        <RadioGroup
          value={recontactOption}
          className="flex flex-col gap-y-3"
          disabled={isDisabled}
          onValueChange={(option) =>
            setLocalSurvey((survey) => ({
              ...survey,
              ...pickRecontactOption(option as TRecontactOption, displayLimit),
            }))
          }>
          {displayOptions.map((option) => (
            <div key={option.id}>
              <Label
                key={option.name}
                htmlFor={`recontact-option-${option.id}`}
                className={cn(
                  "flex w-full items-center rounded-lg border bg-slate-50 p-4",
                  isDisabled ? "cursor-not-allowed" : "cursor-pointer"
                )}
                data-testid={`recontact-option-${option.id}`}>
                <RadioGroupItem
                  value={option.id}
                  id={`recontact-option-${option.id}`}
                  className="mx-5 disabled:border-slate-400 aria-checked:border-2 aria-checked:border-brand-dark"
                />
                <div>
                  <p className="font-semibold text-slate-700">{option.name}</p>

                  <p className="mt-2 text-xs font-normal text-slate-600">{option.description}</p>
                </div>
              </Label>
              {option.id === "displaySome" && localSurvey.displayOption === "displaySome" && (
                <div className="border-t-none -mt-1.5 w-full rounded-b-lg border bg-slate-50 p-4">
                  <Label htmlFor="displayLimit" className="block leading-5 font-normal text-slate-700">
                    <Trans
                      i18nKey="workspace.surveys.edit.show_survey_maximum_of_n_times"
                      components={{
                        displayLimitInput: (
                          <Input
                            type="number"
                            min="1"
                            id="displayLimit"
                            disabled={isDisabled}
                            value={displayLimit.toString()}
                            onChange={(e) => handleDisplayLimitChange(e)}
                            className="mr-2 ml-2 inline w-20 bg-white text-center text-sm"
                          />
                        ),
                      }}
                    />
                  </Label>
                </div>
              )}
              {option.id === "displayAtIntervals" && recontactOption === "displayAtIntervals" && (
                <div className="border-t-none -mt-1.5 w-full rounded-b-lg border bg-slate-50 p-4">
                  <Label htmlFor="displayIntervalDays" className="block leading-5 font-normal text-slate-700">
                    <Trans
                      i18nKey="workspace.surveys.edit.show_again_after_n_days"
                      count={localSurvey.displayIntervalDays ?? undefined}
                      components={{
                        displayIntervalDaysInput: (
                          <Input
                            type="number"
                            min={MIN_DISPLAY_INTERVAL_DAYS}
                            max={MAX_DISPLAY_INTERVAL_DAYS}
                            id="displayIntervalDays"
                            disabled={isDisabled}
                            value={getDisplayIntervalDaysText(
                              typedIntervalDays,
                              localSurvey.displayIntervalDays ?? MIN_DISPLAY_INTERVAL_DAYS
                            )}
                            onChange={(event) => {
                              setTypedIntervalDays(event.target.value);
                              const displayIntervalDays = parseDisplayIntervalDays(event.target.value);
                              if (displayIntervalDays === null) return;
                              setLocalSurvey((survey) => ({ ...survey, displayIntervalDays }));
                            }}
                            onBlur={() => setTypedIntervalDays(null)}
                            className="mr-2 ml-2 inline w-20 bg-white text-center text-sm"
                          />
                        ),
                      }}
                    />
                  </Label>
                </div>
              )}
            </div>
          ))}
        </RadioGroup>
      </div>
    </EditorPanel>
  );
};
