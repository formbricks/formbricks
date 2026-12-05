"use client";

import { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { TSurvey } from "@formbricks/types/surveys/types";
import { timeSince } from "@/lib/time";
import { summarizeWebhookSurveys } from "@/modules/integrations/webhooks/lib/survey-options";
import type { TWebhookListItem } from "@/modules/integrations/webhooks/types/webhooks";
import { RestrictedSurveyHint } from "@/modules/survey/visibility/components/restricted-survey-hint";
import { hasRestrictedAttachedSurvey } from "@/modules/survey/visibility/lib/outbound";
import { Badge } from "@/modules/ui/components/badge";

const renderSelectedSurveysText = (
  webhook: TWebhookListItem,
  allSurveys: TSurvey[],
  surveyVisibilityEnabled: boolean,
  t: TFunction
) => {
  const summary = summarizeWebhookSurveys(webhook.surveyIds, allSurveys, surveyVisibilityEnabled);
  if (summary.kind === "all") {
    return (
      <p className="truncate text-slate-400">
        {t("workspace.integrations.webhooks.all_current_and_new_surveys")}
      </p>
    );
  }
  const surveyNames = summary.names;

  if (surveyNames.length === 0) {
    return <p className="text-slate-400">-</p>;
  }

  return (
    <p className="truncate text-slate-400" title={surveyNames.join(", ")}>
      {surveyNames.join(", ")}
    </p>
  );
};

const renderSelectedTriggersText = (webhook: TWebhookListItem, t: TFunction) => {
  if (webhook.triggers.length === 0) {
    return <p className="text-slate-400">{t("workspace.integrations.webhooks.no_triggers")}</p>;
  } else {
    const cleanedTriggers = webhook.triggers.map((trigger) => {
      if (trigger === "responseCreated") {
        return t("workspace.integrations.webhooks.response_created");
      } else if (trigger === "responseUpdated") {
        return t("workspace.integrations.webhooks.response_updated");
      } else if (trigger === "responseFinished") {
        return t("workspace.integrations.webhooks.response_finished");
      } else {
        return trigger;
      }
    });

    return (
      <p className="text-slate-400">
        {cleanedTriggers
          .sort((a, b) => {
            const triggerOrder = {
              "Response Created": 1,
              "Response Updated": 2,
              "Response Finished": 3,
            };

            return (triggerOrder as Record<string, number>)[a] - (triggerOrder as Record<string, number>)[b];
          })
          .join(", ")}
      </p>
    );
  }
};

export const WebhookRowData = ({
  webhook,
  surveys,
  surveyVisibilityEnabled,
}: Readonly<{ webhook: TWebhookListItem; surveys: TSurvey[]; surveyVisibilityEnabled: boolean }>) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";

  return (
    <div className="mt-2 grid h-auto grid-cols-12 content-center rounded-lg py-2 hover:bg-slate-100">
      <div className="col-span-3 flex items-center truncate pl-6 text-sm">
        <div className="flex items-center">
          <div className="text-left">
            {webhook.name ? (
              <div className="text-left">
                <div className="font-medium text-slate-900">{webhook.name}</div>
                <div className="text-xs text-slate-400">{webhook.url}</div>
              </div>
            ) : (
              <div className="font-medium text-slate-900">{webhook.url}</div>
            )}
          </div>
        </div>
      </div>
      <div className="col-span-1 my-auto text-center text-sm text-slate-800">
        <Badge type="gray" size="tiny" text={webhook.source || t("common.user")} className="capitalize" />
      </div>
      <div className="col-span-4 my-auto flex min-w-0 items-center justify-center gap-x-2 text-sm text-slate-800">
        {renderSelectedSurveysText(webhook, surveys, surveyVisibilityEnabled, t)}
        {hasRestrictedAttachedSurvey(surveyVisibilityEnabled, webhook.surveyIds, surveys) && (
          <RestrictedSurveyHint kind="paused" />
        )}
      </div>
      <div className="col-span-2 my-auto text-center text-sm text-slate-800">
        {renderSelectedTriggersText(webhook, t)}
      </div>
      <div className="col-span-2 my-auto text-center text-sm whitespace-nowrap text-slate-500">
        {timeSince(webhook.updatedAt.toString(), locale)}
      </div>
      <div className="text-center"></div>
    </div>
  );
};
