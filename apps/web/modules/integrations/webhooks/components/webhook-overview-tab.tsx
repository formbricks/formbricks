"use client";

import { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { TSurvey } from "@formbricks/types/surveys/types";
import { type TUserLocale } from "@formbricks/types/user";
import { formatDateTimeForDisplay } from "@/lib/utils/datetime";
import { summarizeWebhookSurveys } from "@/modules/integrations/webhooks/lib/survey-options";
import type { TWebhookListItem } from "@/modules/integrations/webhooks/types/webhooks";
import { Label } from "@/modules/ui/components/label";

interface ActivityTabProps {
  readonly webhook: TWebhookListItem;
  readonly surveys: TSurvey[];
  readonly locale: TUserLocale;
  readonly surveyVisibilityEnabled: boolean;
}

const convertTriggerIdToName = (triggerId: string, t: TFunction): string => {
  switch (triggerId) {
    case "responseCreated":
      return t("workspace.integrations.webhooks.response_created");
    case "responseUpdated":
      return t("workspace.integrations.webhooks.response_updated");
    case "responseFinished":
      return t("workspace.integrations.webhooks.response_finished");
    default:
      return triggerId;
  }
};

export const WebhookOverviewTab = ({
  webhook,
  surveys,
  locale,
  surveyVisibilityEnabled,
}: ActivityTabProps) => {
  const { t } = useTranslation();
  const surveysSummary = summarizeWebhookSurveys(webhook.surveyIds, surveys, surveyVisibilityEnabled);
  return (
    <div className="grid grid-cols-3 pb-2">
      <div className="col-span-2 space-y-4 pr-6">
        <div>
          <Label className="text-slate-500">{t("common.name")}</Label>
          {/* eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty name shows the dash too */}
          <p className="truncate text-sm text-slate-900">{webhook.name || "-"}</p>
        </div>

        <div>
          <Label className="text-slate-500">
            {t("workspace.integrations.webhooks.created_by_third_party")}
          </Label>
          <p className="text-sm text-slate-900 capitalize">
            {webhook.source === "user" ? "No" : webhook.source}
          </p>
        </div>

        <div>
          <Label className="text-slate-500">{t("common.url")}</Label>
          <p className="text-sm text-slate-900">{webhook.url}</p>
        </div>

        <div>
          <Label className="text-slate-500">{t("common.surveys")}</Label>

          {surveysSummary.kind === "all" ? (
            <>
              <p className="text-sm text-slate-900">
                {t("workspace.integrations.webhooks.all_current_and_new_surveys")}
              </p>
              {surveysSummary.skipsRestricted && (
                <p className="text-xs text-slate-500">
                  {t("workspace.surveys.visibility.all_surveys_skip_restricted")}
                </p>
              )}
            </>
          ) : (
            surveysSummary.names.map((surveyName, index) => (
              <p key={index} className="text-sm text-slate-900">
                {surveyName}
              </p>
            ))
          )}
        </div>
        <div>
          <Label className="text-slate-500">{t("workspace.integrations.webhooks.triggers")}</Label>
          {webhook.triggers.map((triggerId) => (
            <p key={triggerId} className="text-sm text-slate-900">
              {convertTriggerIdToName(triggerId, t)}
            </p>
          ))}
        </div>
      </div>
      <div className="col-span-1 space-y-3 rounded-lg border border-slate-100 bg-slate-50 p-2">
        <div>
          <Label className="text-xs font-normal text-slate-500">{t("common.created_at")}</Label>
          <p className="text-xs text-slate-700">{formatDateTimeForDisplay(webhook.createdAt, locale)}</p>
        </div>
        <div>
          <Label className="text-xs font-normal text-slate-500">{t("common.updated_at")}</Label>
          <p className="text-xs text-slate-700">{formatDateTimeForDisplay(webhook.updatedAt, locale)}</p>
        </div>
      </div>
    </div>
  );
};
