import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import { AISettingsToggle } from "@/app/(app)/workspaces/[workspaceId]/settings/organization/general/components/AISettingsToggle";
import { CreateOrganizationCard } from "@/app/(app)/workspaces/[workspaceId]/settings/organization/general/components/CreateOrganizationCard";
import { DeleteOrganization } from "@/app/(app)/workspaces/[workspaceId]/settings/organization/general/components/DeleteOrganization";
import { EditOrganizationSettingsForm } from "@/app/(app)/workspaces/[workspaceId]/settings/organization/general/components/EditOrganizationSettingsForm";
import { SecurityListTip } from "@/app/(app)/workspaces/[workspaceId]/settings/organization/general/components/SecurityListTip";
import { isInstanceAIConfigured } from "@/lib/ai/service";
import { FB_LOGO_URL, IS_FORMBRICKS_CLOUD, IS_STORAGE_CONFIGURED } from "@/lib/constants";
import { getUser } from "@/lib/user/service";
import { getTranslate } from "@/lingodotdev/server";
import { getIsMultiOrgEnabled } from "@/modules/ee/license-check/lib/utils";
import { EmailCustomizationSettings } from "@/modules/ee/whitelabel/email-customization/components/email-customization-settings";
import { BrandingSettingsCard } from "@/modules/ee/whitelabel/remove-branding/components/branding-settings-card";
import { getOrganizationBranding } from "@/modules/ee/whitelabel/remove-branding/lib/organization";
import { getFeatureAccessMap } from "@/modules/entitlements/lib/feature-access";
import { getOrganizationAuth } from "@/modules/organization/lib/utils";
import { getSettingsLayoutData } from "@/modules/settings/lib/navigation-data";
import { redirectBillingRoleFromRestrictedOrgSettings } from "@/modules/settings/lib/redirect-billing-role";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { IdBadge } from "@/modules/ui/components/id-badge";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import packageJson from "@/package.json";

const Page = async (props: Readonly<{ params: Promise<{ organizationId: string }> }>) => {
  const params = await props.params;
  const t = await getTranslate();

  await redirectBillingRoleFromRestrictedOrgSettings(params.organizationId);

  const { session, currentUserMembership, organization, isOwner, isManager } = await getOrganizationAuth(
    params.organizationId
  );

  const user = session?.user?.id ? await getUser(session.user.id) : null;

  const [isMultiOrgEnabled, featureAccess, branding, layoutData] = await Promise.all([
    getIsMultiOrgEnabled(),
    getFeatureAccessMap(organization.id),
    getOrganizationBranding(organization.id),
    getSettingsLayoutData(session.user.id, organization.id),
  ]);
  const aiAccess = featureAccess["ai-smart-tools"];
  const hideBrandingAccess = featureAccess["hide-branding"];

  const isDeleteDisabled = !isOwner || !isMultiOrgEnabled;
  const currentUserRole = currentUserMembership?.role;
  const isOwnerOrManager = isManager || isOwner;

  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("workspace.settings.general.organization_settings")} />
      {!IS_STORAGE_CONFIGURED && (
        <div className="max-w-4xl">
          <Alert variant="warning" alertRole="status">
            <AlertDescription>{t("common.storage_not_configured")}</AlertDescription>
          </Alert>
        </div>
      )}
      {!IS_FORMBRICKS_CLOUD && <SecurityListTip />}
      <SettingsCard
        title={t("workspace.settings.general.organization_settings")}
        description={t("workspace.settings.general.organization_settings_description")}>
        <EditOrganizationSettingsForm organization={organization} membershipRole={currentUserRole} />
      </SettingsCard>
      {/* Each gated card: On shows the setting, Upsell its inline upsell, Hidden no card at all (ADR 0072). */}
      {aiAccess !== "hidden" && (
        <SettingsCard
          title={t("workspace.settings.general.ai_enabled")}
          description={t("workspace.settings.general.ai_enabled_description")}>
          <AISettingsToggle
            organization={organization}
            membershipRole={currentUserRole}
            isInstanceAIConfigured={isInstanceAIConfigured()}
            access={aiAccess}
            isFormbricksCloud={IS_FORMBRICKS_CLOUD}
          />
        </SettingsCard>
      )}
      {/* Whitelabel is never for sale online: it is On or Hidden. */}
      {featureAccess.whitelabel === "on" && (
        <EmailCustomizationSettings
          organization={organization}
          workspaceId={layoutData?.currentWorkspace?.id ?? ""}
          isReadOnly={!isOwnerOrManager}
          fbLogoUrl={FB_LOGO_URL}
          user={user}
          isStorageConfigured={IS_STORAGE_CONFIGURED}
        />
      )}
      {branding && hideBrandingAccess !== "hidden" && (
        <BrandingSettingsCard
          access={hideBrandingAccess}
          organizationId={organization.id}
          branding={branding}
          isOwnerOrManager={isOwnerOrManager}
        />
      )}
      {isMultiOrgEnabled && (
        <>
          <SettingsCard
            title={t("workspace.settings.general.delete_organization")}
            description={t("workspace.settings.general.delete_organization_description")}>
            <DeleteOrganization
              organization={organization}
              isDeleteDisabled={isDeleteDisabled}
              isUserOwner={currentUserRole === "owner"}
            />
          </SettingsCard>
          <CreateOrganizationCard />
        </>
      )}

      <div className="space-y-2">
        <IdBadge id={organization.id} label={t("common.organization_id")} variant="column" />
        <IdBadge id={packageJson.version} label={t("common.formbricks_version")} variant="column" />
      </div>
    </PageContentWrapper>
  );
};

export default Page;
