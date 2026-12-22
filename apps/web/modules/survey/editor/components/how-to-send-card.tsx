"use client";

import { LinkIcon, LockIcon, MonitorIcon, SendIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { TSegment } from "@formbricks/types/segment";
import type { TShowConditions } from "@formbricks/types/show-conditions";
import { TSurvey, TSurveyType } from "@formbricks/types/surveys/types";
import { getDefaultEndingCard } from "@/app/lib/survey-builder";
import { cn } from "@/lib/cn";
import { joinCreativeNames } from "@/modules/ee/creatives/lib/survey-side";
import { Alert, AlertButton, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { Badge } from "@/modules/ui/components/badge";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import { Label } from "@/modules/ui/components/label";
import { RadioGroup, RadioGroupItem } from "@/modules/ui/components/radio-group";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface HowToSendCardProps {
  readonly localSurvey: TSurvey;
  readonly setLocalSurvey: (survey: TSurvey | ((TSurvey: TSurvey) => TSurvey)) => void;
  readonly appSetupCompleted: boolean;
  /**
   * The Pop-ups that show this survey. A Pop-up holds Intercept surveys only, so while one does the survey
   * can't become a link survey (the save refuses it too, 409).
   */
  readonly popupsShowingSurvey?: readonly Readonly<{ name: string }>[];
}

const NO_POPUPS: readonly Readonly<{ name: string }>[] = [];

export const HowToSendCard = ({
  localSurvey,
  setLocalSurvey,
  appSetupCompleted,
  popupsShowingSurvey = NO_POPUPS,
}: HowToSendCardProps) => {
  const workspaceBasePath = `/workspaces/${localSurvey.workspaceId}`;
  const [open, setOpen] = useState(false);
  const { t, i18n } = useTranslation();
  // The conditions a switch to link set aside, so switching back to app in the same session brings
  // them back instead of losing them to a mis-click.
  const setAsideShowConditions = useRef<TShowConditions>(null);

  const isLinkLocked = localSurvey.type === "app" && popupsShowingSurvey.length > 0;
  const lockedReason = t("workspace.creatives.survey_side.link_type_locked", {
    creatives: joinCreativeNames(popupsShowingSurvey, i18n.language),
    count: popupsShowingSurvey.length,
  });

  const setSurveyType = (type: TSurveyType) => {
    if (type === "link" && isLinkLocked) return;
    const endingsTemp = localSurvey.endings;
    if (type === "link" && localSurvey.endings.length === 0) {
      endingsTemp.push(getDefaultEndingCard(localSurvey.languages, t));
    }
    if (type !== "app" && localSurvey.showConditions) {
      setAsideShowConditions.current = localSurvey.showConditions;
    }
    const restoredShowConditions = setAsideShowConditions.current;
    if (type === "app") setAsideShowConditions.current = null;
    setLocalSurvey((prevSurvey) => ({
      ...prevSurvey,
      type,
      endings: endingsTemp,
      // Show conditions belong to app surveys. Left on a link survey, an unfinished one would block
      // publishing and point at a Survey Trigger card the link survey does not have.
      showConditions: type === "app" ? (prevSurvey.showConditions ?? restoredShowConditions) : null,
    }));

    // if the type is "app" and the local survey does not already have a segment, we create a new temporary segment
    if (type === "app" && !localSurvey.segment) {
      const tempSegment: TSegment = {
        id: "temp",
        isPrivate: true,
        title: localSurvey.id,
        workspaceId: localSurvey.workspaceId,
        surveys: [localSurvey.id],
        filters: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        description: "",
      };

      setLocalSurvey((prevSurvey) => ({
        ...prevSurvey,
        segment: tempSegment,
      }));
    }

    // if the type is anything other than "app" and the local survey has a temporary segment, we remove it
    if (type !== "app" && localSurvey.segment?.id === "temp") {
      setLocalSurvey((prevSurvey) => ({
        ...prevSurvey,
        segment: null,
      }));
    }
  };

  const options = [
    {
      id: "link",
      name: t("common.link_survey"),
      icon: LinkIcon,
      description: t("workspace.surveys.edit.link_survey_description"),
      comingSoon: false,
      disabled: isLinkLocked,
      alert: false,
      hide: false,
    },
    {
      id: "app",
      name: t("common.website_app_survey"),
      icon: MonitorIcon,
      description: t("workspace.surveys.edit.app_survey_description"),
      comingSoon: false,
      disabled: false,
      alert: !appSetupCompleted,
    },
  ];

  const isSdkMissing = localSurvey.type === "app" && !appSetupCompleted;

  return (
    <EditorPanel
      title={t("common.survey_type")}
      icon={SendIcon}
      open={open}
      onOpenChange={setOpen}
      triggerId="howToSendCardTrigger"
      summary={localSurvey.type === "app" ? t("common.website_app_survey") : t("common.link_survey")}
      // The app survey's "SDK not connected" warning sits inside the card.
      attention={isSdkMissing ? "warning" : undefined}
      description={t("workspace.surveys.edit.choose_where_to_run_the_survey")}>
      <div className="space-y-3">
        {/* A Pop-up holding the survey is why Link survey is locked: said here, not only in the lock's tooltip. */}
        {isLinkLocked && (
          <Alert variant="info" className="mb-3" alertRole="status">
            <AlertDescription>{lockedReason}</AlertDescription>
          </Alert>
        )}
        {localSurvey.status === "inProgress" && !isLinkLocked && (
          <Alert variant="warning" className="mb-3" alertRole="status">
            <AlertTitle>{t("workspace.surveys.edit.change_survey_type")}</AlertTitle>
            <AlertDescription>
              {t("workspace.surveys.edit.changing_survey_type_will_remove_existing_distribution_channels")}
            </AlertDescription>
          </Alert>
        )}
        <RadioGroup
          defaultValue="app"
          value={localSurvey.type}
          onValueChange={setSurveyType}
          className="flex flex-col gap-y-3">
          {options
            .filter((option) => !option.hide)
            .map((option) => (
              // A locked option stays in place with a lock icon; its reason is the tooltip, which a
              // keyboard reaches too (the disabled radio itself can't take focus).
              <TooltipRenderer
                key={option.id}
                shouldRender={option.disabled}
                tooltipContent={lockedReason}
                focusableTrigger
                triggerClass="block w-full rounded-lg focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:outline-hidden">
                <Label
                  htmlFor={option.id}
                  className={cn(
                    "flex w-full items-center rounded-lg border bg-slate-50 p-4",
                    (option.comingSoon || option.disabled) &&
                      "cursor-not-allowed border-slate-200 bg-slate-50/50",
                    !option.comingSoon &&
                      !option.disabled &&
                      (option.id === localSurvey.type
                        ? "cursor-pointer border-brand-dark bg-slate-50"
                        : "cursor-pointer bg-slate-50")
                  )}
                  id={`howToSendCardOption-${option.id}`}>
                  <RadioGroupItem
                    value={option.id}
                    id={option.id}
                    className="mx-5 disabled:border-slate-400 aria-checked:border-2 aria-checked:border-brand-dark"
                    disabled={option.comingSoon || option.disabled}
                  />
                  <div className="inline-flex items-center">
                    <option.icon className="mr-4 size-8 text-slate-500" />
                    <div>
                      <div className="inline-flex items-center">
                        <p
                          className={cn(
                            "font-semibold",
                            option.comingSoon || option.disabled ? "text-slate-500" : "text-slate-800"
                          )}>
                          {option.name}
                        </p>
                        {option.disabled && (
                          <LockIcon className="ml-2 size-4 text-slate-500" aria-label={lockedReason} />
                        )}
                        {option.comingSoon && (
                          <Badge
                            size="normal"
                            type="success"
                            className="ml-2"
                            text={t("workspace.settings.enterprise.coming_soon")}
                          />
                        )}
                      </div>
                      <p className="mt-2 text-xs font-normal text-slate-600">{option.description}</p>
                      {localSurvey.type === option.id && option.alert && (
                        <Alert variant="warning" className="mt-2">
                          <AlertTitle>
                            {t("workspace.surveys.edit.formbricks_sdk_is_not_connected")}
                          </AlertTitle>
                          <AlertDescription>
                            {t("workspace.surveys.edit.connect_formbricks_and_launch_surveys")}
                          </AlertDescription>
                          <AlertButton
                            onClick={() =>
                              window.open(
                                `${workspaceBasePath}/settings/workspace/app-connection`,
                                "_blank",
                                "noopener,noreferrer"
                              )
                            }>
                            {t("common.set_up_formbricks_sdk")}
                          </AlertButton>
                        </Alert>
                      )}
                    </div>
                  </div>
                </Label>
              </TooltipRenderer>
            ))}
        </RadioGroup>
      </div>
    </EditorPanel>
  );
};
