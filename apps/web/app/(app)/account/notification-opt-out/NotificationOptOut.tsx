"use client";

import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { isStoredFlagDisabled } from "@formbricks/types/stored-flag";
import { useUpdateNotificationSetting } from "@/app/(app)/workspaces/[workspaceId]/settings/account/notifications/hooks/use-notification-settings";
import {
  type TNotificationSwitchType,
  notificationSwitchPatch,
} from "@/app/(app)/workspaces/[workspaceId]/settings/account/notifications/lib/notification-switch-id";
import { V3ApiError } from "@/modules/api/lib/v3-client";

export const NotificationOptOut = ({
  type,
  elementId,
}: Readonly<{ type: TNotificationSwitchType; elementId: string }>) => {
  const { t } = useTranslation();
  const { mutate, data, error, isSuccess } = useUpdateNotificationSetting();

  useEffect(() => {
    // Strict Mode tears down the first mutation observer on mount. Start only once it stays mounted.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      mutate(notificationSwitchPatch(type, elementId, false));
    });
    return () => {
      cancelled = true;
    };
  }, [elementId, mutate, type]);

  if (error instanceof V3ApiError && error.status === 403) return t("s.link_not_valid");
  if (error) return t("common.something_went_wrong_please_try_again");
  if (!isSuccess) return t("common.loading");

  if (type === "alert" && isStoredFlagDisabled(data.alert[elementId])) {
    return t(
      "workspace.settings.notifications.you_will_not_receive_any_more_emails_for_responses_on_this_survey"
    );
  }
  if (type === "unsubscribedOrganizationIds" && data.unsubscribedOrganizationIds?.includes(elementId)) {
    return t(
      "workspace.settings.notifications.you_will_not_be_auto_subscribed_to_this_organizations_surveys_anymore"
    );
  }
  return t("common.something_went_wrong_please_try_again");
};
