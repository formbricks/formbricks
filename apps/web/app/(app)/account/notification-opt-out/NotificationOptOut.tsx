"use client";

import { useTranslation } from "react-i18next";
import { isStoredFlagDisabled } from "@formbricks/types/stored-flag";
import { useUpdateNotificationSetting } from "@/app/(app)/workspaces/[workspaceId]/settings/account/notifications/hooks/use-notification-settings";
import type { TNotificationSettingPatchBody } from "@/app/api/internal/users/me/schemas";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import { Button } from "@/modules/ui/components/button";

export const NotificationOptOut = ({
  toggle,
  enabled,
}: Readonly<{ toggle: TNotificationSettingPatchBody; enabled: boolean }>) => {
  const { t } = useTranslation();
  const { mutate, data, error, isPending } = useUpdateNotificationSetting();
  const unavailable = error instanceof V3ApiError && error.status === 403;
  const disabled =
    !enabled ||
    (data &&
      (toggle.type === "alert"
        ? isStoredFlagDisabled(data.alert[toggle.surveyId])
        : data.unsubscribedOrganizationIds?.includes(toggle.organizationId)));

  return (
    <>
      {!disabled && !unavailable && (
        <Button
          className="h-auto min-h-11 whitespace-normal"
          loading={isPending}
          onClick={() => mutate(toggle)}>
          {toggle.type === "alert"
            ? t("emails.survey_response_finished_email_turn_off_notifications_for_this_form")
            : t("emails.survey_response_finished_email_turn_off_notifications_for_all_new_forms")}
        </Button>
      )}
      <output className="text-base text-slate-700 empty:sr-only">
        {disabled &&
          (toggle.type === "alert"
            ? t(
                "workspace.settings.notifications.you_will_not_receive_any_more_emails_for_responses_on_this_survey"
              )
            : t(
                "workspace.settings.notifications.you_will_not_be_auto_subscribed_to_this_organizations_surveys_anymore"
              ))}
        {unavailable && t("s.link_not_valid")}
        {!unavailable && !disabled && (error ?? data) && t("common.something_went_wrong_please_try_again")}
      </output>
    </>
  );
};
