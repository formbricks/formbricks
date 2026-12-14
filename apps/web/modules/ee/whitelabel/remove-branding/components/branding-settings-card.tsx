import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import { ENTERPRISE_LICENSE_REQUEST_FORM_URL, IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { getTranslate } from "@/lingodotdev/server";
import { EditBranding } from "@/modules/ee/whitelabel/remove-branding/components/edit-branding";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { ModalButton, UpgradePrompt } from "@/modules/ui/components/upgrade-prompt";
import type { TOrganizationBrandingSettings } from "../lib/organization-branding";

interface BrandingSettingsCardProps {
  canRemoveBranding: boolean;
  organizationId: string;
  branding: TOrganizationBrandingSettings;
  isReadOnly: boolean;
}

export const BrandingSettingsCard = async ({
  canRemoveBranding,
  organizationId,
  branding,
  isReadOnly,
}: Readonly<BrandingSettingsCardProps>) => {
  const t = await getTranslate();
  const buttons: [ModalButton, ModalButton] = [
    {
      text: IS_FORMBRICKS_CLOUD ? t("common.upgrade_plan") : t("common.request_trial_license"),
      href: IS_FORMBRICKS_CLOUD
        ? `/organizations/${organizationId}/settings/billing`
        : ENTERPRISE_LICENSE_REQUEST_FORM_URL,
    },
    {
      text: t("common.learn_more"),
      href: "https://formbricks.com/docs/self-hosting/advanced/enterprise-features/hide-powered-by-formbricks",
    },
  ];

  let brandingContent: React.ReactNode;
  if (canRemoveBranding) {
    brandingContent = (
      <div className="space-y-4">
        <EditBranding
          type="linkSurvey"
          isEnabled={branding.linkSurveyBranding}
          organizationId={organizationId}
          isReadOnly={isReadOnly}
        />
        <EditBranding
          type="appSurvey"
          isEnabled={branding.inAppSurveyBranding}
          organizationId={organizationId}
          isReadOnly={isReadOnly}
        />
        <EditBranding
          type="respondentEmail"
          isEnabled={branding.emailBranding}
          organizationId={organizationId}
          isReadOnly={isReadOnly}
        />
      </div>
    );
  } else {
    brandingContent = (
      <UpgradePrompt
        title={t("workspace.look.remove_branding_with_a_higher_plan")}
        description={t("workspace.settings.general.eliminate_branding_with_whitelabel")}
        buttons={buttons}
        feature="remove_branding"
      />
    );
  }

  return (
    <SettingsCard
      title={t("workspace.look.formbricks_branding")}
      description={t("workspace.look.formbricks_branding_settings_description")}>
      {brandingContent}
      {isReadOnly && (
        <Alert variant="warning" className="mt-4" alertRole="status">
          <AlertDescription>
            {t("common.only_owners_managers_and_manage_access_members_can_perform_this_action")}
          </AlertDescription>
        </Alert>
      )}
    </SettingsCard>
  );
};
