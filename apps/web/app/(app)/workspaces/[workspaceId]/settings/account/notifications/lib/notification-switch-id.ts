import { isStoredFlagEnabled } from "@formbricks/types/stored-flag";
import type { TUserNotificationSettings } from "@formbricks/types/user";

export type TNotificationSwitchType = "alert" | "unsubscribedOrganizationIds";

/**
 * The DOM id of one switch on Account → Notifications. The page renders a switch per survey alert and
 * per organization, so the id carries both the setting type and the survey or organization id.
 */
export const getNotificationSwitchId = (
  notificationType: TNotificationSwitchType,
  surveyOrWorkspaceOrOrganizationId: string
): string => `notification-switch-${notificationType}-${surveyOrWorkspaceOrOrganizationId}`;

/**
 * Whether one switch on Account → Notifications shows as on. Always a boolean: a survey whose alert was
 * never set has no entry, and `undefined` would leave the switch uncontrolled, so it would flip on click
 * before the write landed.
 */
export const isNotificationSwitchChecked = (
  notificationSettings: TUserNotificationSettings,
  notificationType: TNotificationSwitchType,
  surveyOrWorkspaceOrOrganizationId: string
): boolean =>
  notificationType === "unsubscribedOrganizationIds"
    ? !notificationSettings.unsubscribedOrganizationIds?.includes(surveyOrWorkspaceOrOrganizationId)
    : isStoredFlagEnabled(notificationSettings[notificationType]?.[surveyOrWorkspaceOrOrganizationId]);
