"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { TOrganizationRole } from "@formbricks/types/memberships";
import { TOrganization } from "@formbricks/types/organizations";
import { updateOrganizationSettings } from "@/app/(app)/workspaces/[workspaceId]/settings/organization/general/lib/api-client";
import { getDisplayedOrganizationAISettingValue, getOrganizationAIEnablementState } from "@/lib/ai/utils";
import { getAccessFlags } from "@/lib/membership/utils";
import { V3ApiError, getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { UpsellInline } from "@/modules/upsell/components/upsell-inline";

interface AISettingsToggleProps {
  organization: TOrganization;
  membershipRole?: TOrganizationRole;
  isInstanceAIConfigured: boolean;
  /** AI smart tools access: "on" shows the toggle, "upsell" the inline upsell. The page skips the card when hidden. */
  access: "on" | "upsell";
  isFormbricksCloud: boolean;
}

export const AISettingsToggle = ({
  organization,
  membershipRole,
  isInstanceAIConfigured,
  access,
  isFormbricksCloud,
}: Readonly<AISettingsToggleProps>) => {
  const [loadingField, setLoadingField] = useState<string | null>(null);
  const { t } = useTranslation();
  const router = useRouter();

  const { isOwner, isManager } = getAccessFlags(membershipRole);
  const canEdit = isOwner || isManager;
  const aiEnablementState = getOrganizationAIEnablementState({
    isInstanceConfigured: isInstanceAIConfigured,
  });
  const showInstanceConfigWarning = aiEnablementState.blockReason === "instanceNotConfigured";
  const isToggleDisabled = loadingField !== null || !canEdit || !aiEnablementState.canEnableFeatures;
  const aiEnablementBlockedMessage = t("workspace.settings.general.ai_instance_not_configured");
  const displayedSmartToolsValue = getDisplayedOrganizationAISettingValue({
    currentValue: organization.isAISmartToolsEnabled,
    isInstanceConfigured: isInstanceAIConfigured,
  });

  const handleToggle = async (checked: boolean) => {
    if (checked && !aiEnablementState.canEnableFeatures) {
      toast.error(aiEnablementBlockedMessage);
      return;
    }

    setLoadingField("isAISmartToolsEnabled");
    try {
      await updateOrganizationSettings(organization.id, { isAISmartToolsEnabled: checked });
      toast.success(t("workspace.settings.general.ai_settings_updated_successfully"));
      router.refresh();
    } catch (error) {
      // The instance lost its AI provider since this page rendered: say so in the user's language.
      const isInstanceNotConfigured =
        error instanceof V3ApiError && error.code === "ai_instance_not_configured";
      toast.error(
        isInstanceNotConfigured
          ? aiEnablementBlockedMessage
          : getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again"))
      );
    } finally {
      setLoadingField(null);
    }
  };

  if (access === "upsell") {
    return (
      <UpsellInline
        feature="ai-smart-tools"
        organizationId={organization.id}
        isFormbricksCloud={isFormbricksCloud}
        isOwnerOrManager={canEdit}
        title={t("workspace.settings.general.ai_smart_tools_enabled")}
        description={t("workspace.settings.general.ai_smart_tools_upsell_description")}
      />
    );
  }

  return (
    <div className="space-y-4">
      {showInstanceConfigWarning && (
        <Alert variant="warning" alertRole="status">
          <AlertDescription>{aiEnablementBlockedMessage}</AlertDescription>
        </Alert>
      )}

      <AdvancedOptionToggle
        isChecked={displayedSmartToolsValue}
        onToggle={handleToggle}
        htmlId="ai-smart-tools-toggle"
        title={t("workspace.settings.general.ai_smart_tools_enabled")}
        description={t("workspace.settings.general.ai_smart_tools_enabled_description")}
        disabled={isToggleDisabled}
        customContainerClass="px-0"
      />

      {!canEdit && (
        <Alert variant="warning" alertRole="status">
          <AlertDescription>
            {t("common.only_owners_managers_and_manage_access_members_can_perform_this_action")}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
};
