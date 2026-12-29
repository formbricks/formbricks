"use client";

import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { TUserNotificationSettings } from "@formbricks/types/user";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Switch } from "@/modules/ui/components/switch";
import { useUpdateNotificationSetting } from "../hooks/use-notification-settings";
import {
  type TNotificationSwitchType,
  getNotificationSwitchId,
  isNotificationSwitchChecked,
  notificationSwitchPatch,
} from "../lib/notification-switch-id";

interface NotificationSwitchProps {
  readonly surveyOrWorkspaceOrOrganizationId: string;
  readonly notificationSettings: TUserNotificationSettings;
  readonly notificationType: TNotificationSwitchType;
}

export const NotificationSwitch = ({
  surveyOrWorkspaceOrOrganizationId,
  notificationSettings,
  notificationType,
}: NotificationSwitchProps) => {
  const { t } = useTranslation();
  const updateSetting = useUpdateNotificationSetting();
  const isChecked = isNotificationSwitchChecked(
    notificationSettings,
    notificationType,
    surveyOrWorkspaceOrOrganizationId
  );

  const handleSwitchChange = async () => {
    const toggle = notificationSwitchPatch(notificationType, surveyOrWorkspaceOrOrganizationId, !isChecked);
    try {
      await updateSetting.mutateAsync(toggle);
      toast.success(t("workspace.settings.notifications.notification_settings_updated"), {
        id: "notification-switch",
      });
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")), {
        id: "notification-switch",
      });
    }
  };

  return (
    <Switch
      id={getNotificationSwitchId(notificationType, surveyOrWorkspaceOrOrganizationId)}
      aria-label={`toggle notification settings for ${notificationType}`}
      checked={isChecked}
      disabled={updateSetting.isPending}
      onCheckedChange={handleSwitchChange}
    />
  );
};
