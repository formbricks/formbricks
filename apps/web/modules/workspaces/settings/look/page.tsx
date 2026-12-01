import { notFound } from "next/navigation";
import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { getWorkspace } from "@/lib/workspace/service";
import { getTranslate } from "@/lingodotdev/server";
import { BrandKitsQueryClientProvider } from "@/modules/brand-kits/components/brand-kits-query-client-provider";
import { canManageBrandKits } from "@/modules/brand-kits/lib/authorization";
import { getWorkspaceDefaultBrandKit } from "@/modules/brand-kits/lib/service";
import { getRemoveBrandingPermission } from "@/modules/ee/license-check/lib/utils";
import { BrandingSettingsCard } from "@/modules/ee/whitelabel/remove-branding/components/branding-settings-card";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { getWorkspaceAuth } from "@/modules/workspaces/lib/utils";
import { EditPlacementForm } from "./components/edit-placement-form";
import { WorkspaceBrandKitCard } from "./components/workspace-brand-kit-card";

export const WorkspaceLookSettingsPage = async (props: {
  readonly params: Promise<{ workspaceId: string }>;
}) => {
  const params = await props.params;
  const t = await getTranslate();

  const { canManage, session, organization } = await getWorkspaceAuth(params.workspaceId);
  // Every card on this page saves through a route that asserts `workspace.manage`.
  const isReadOnly = !canManage;

  const workspace = await getWorkspace(params.workspaceId);

  if (!workspace) {
    return notFound();
  }

  const [canRemoveBranding, defaultBrandKit, canEditBrandKits] = await Promise.all([
    getRemoveBrandingPermission(organization.id),
    getWorkspaceDefaultBrandKit(params.workspaceId),
    canManageBrandKits({ type: "user", id: session.user.id }, organization.id),
  ]);
  const publicDomain = getPublicDomain();

  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("common.appearance")} />
      {/* ENG-7663: theme, logo and CSS are edited on the brand kit; this card picks the workspace's default. */}
      <SettingsCard
        title={t("workspace.look.brand_kit")}
        className="max-w-7xl"
        description={t("workspace.look.brand_kit_settings_description")}>
        <BrandKitsQueryClientProvider>
          <WorkspaceBrandKitCard
            workspace={workspace}
            defaultBrandKit={defaultBrandKit}
            canManage={canManage}
            canEditBrandKits={canEditBrandKits}
            publicDomain={publicDomain}
          />
        </BrandKitsQueryClientProvider>
      </SettingsCard>
      <SettingsCard
        title={t("workspace.look.app_survey_placement")}
        description={t("workspace.look.app_survey_placement_settings_description")}>
        <EditPlacementForm workspace={workspace} isReadOnly={isReadOnly} />
      </SettingsCard>

      <BrandingSettingsCard
        canRemoveBranding={canRemoveBranding}
        workspace={workspace}
        isReadOnly={isReadOnly}
      />
    </PageContentWrapper>
  );
};
