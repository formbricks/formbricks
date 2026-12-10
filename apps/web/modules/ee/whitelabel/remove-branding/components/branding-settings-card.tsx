import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { getTranslate } from "@/lingodotdev/server";
import { EditBranding } from "@/modules/ee/whitelabel/remove-branding/components/edit-branding";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { UpsellInline } from "@/modules/upsell/components/upsell-inline";
import type { TOrganizationBrandingSettings } from "../lib/organization-branding";

interface BrandingSettingsCardProps {
  /** Hide-branding access: "on" shows the toggles, "upsell" the inline upsell. "hidden" never renders the card. */
  access: "on" | "upsell";
  organizationId: string;
  branding: TOrganizationBrandingSettings;
  /** Owners and managers change the toggles and see the upsell's button. */
  isOwnerOrManager: boolean;
}

export const BrandingSettingsCard = async ({
  access,
  organizationId,
  branding,
  isOwnerOrManager,
}: Readonly<BrandingSettingsCardProps>) => {
  const t = await getTranslate();
  const isReadOnly = !isOwnerOrManager;
  let brandingContent: React.ReactNode;
  if (access === "on") {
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
      <UpsellInline
        feature="hide-branding"
        organizationId={organizationId}
        isFormbricksCloud={IS_FORMBRICKS_CLOUD}
        isOwnerOrManager={isOwnerOrManager}
        title={t("workspace.settings.enterprise.hide_formbricks_branding")}
        description={t("workspace.look.hide_branding_upsell_description")}
      />
    );
  }

  return (
    <SettingsCard
      title={t("workspace.look.formbricks_branding")}
      description={t("workspace.look.formbricks_branding_settings_description")}>
      {brandingContent}
      {access === "on" && isReadOnly && (
        <Alert variant="warning" className="mt-4" alertRole="status">
          <AlertDescription>
            {t("common.only_owners_managers_and_manage_access_members_can_perform_this_action")}
          </AlertDescription>
        </Alert>
      )}
    </SettingsCard>
  );
};
