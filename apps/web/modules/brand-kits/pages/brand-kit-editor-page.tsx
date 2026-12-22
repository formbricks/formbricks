import { notFound } from "next/navigation";
import { sanitizeThemeStyling } from "@formbricks/types/styling-values";
import { assertCan } from "@/lib/authorization";
import {
  IS_FORMBRICKS_CLOUD,
  IS_STORAGE_CONFIGURED,
  SURVEY_BG_COLORS,
  UNSPLASH_ACCESS_KEY,
} from "@/lib/constants";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { getUser } from "@/lib/user/service";
import { getWorkspace } from "@/lib/workspace/service";
import { getTranslate } from "@/lingodotdev/server";
import { getFeatureAccessMap } from "@/modules/entitlements/lib/feature-access";
import { getOrganizationAuth } from "@/modules/organization/lib/utils";
import { redirectBillingRoleFromRestrictedOrgSettings } from "@/modules/settings/lib/redirect-billing-role";
import { requireSettingsPageAccess } from "@/modules/settings/lib/require-settings-page-access";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { FeatureUpsellProvider } from "@/modules/upsell/components/feature-upsell-context";
import { BrandKitsQueryClientProvider } from "../components/brand-kits-query-client-provider";
import { BrandKitEditor } from "../components/editor/brand-kit-editor";
import { assertCanManageBrandKit } from "../lib/authorization";
import { getInitialEditorTab } from "../lib/email-tab";
import { getBrandKit, getBrandKitPreviewWorkspaceId } from "../lib/kits";
import { getShowFormbricksBrandingInRespondentEmails } from "../lib/respondent-email-branding";

/**
 * The full-page kit editor (ENG-7662), outside the settings shell like the survey editor. Owners and
 * managers only (`brandKit.manage`); a kit of another organization is not found. The kit is read here once
 * as the query's initial data; later reads and the save go through the internal kit endpoints. `?tab=email`
 * opens the Email tab (`brandKitEditorPath`).
 */
export const BrandKitEditorPage = async (
  props: Readonly<{
    params: Promise<{ organizationId: string; brandKitId: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
  }>
) => {
  const { organizationId, brandKitId } = await props.params;
  const { tab } = await props.searchParams;
  const t = await getTranslate();

  await redirectBillingRoleFromRestrictedOrgSettings(organizationId);
  const { organization, session } = await getOrganizationAuth(organizationId);
  const actor = { type: "user" as const, id: session.user.id };
  // Owners and managers first, so a member learns nothing about which kit ids exist.
  await requireSettingsPageAccess(organization.id, () =>
    assertCan(actor, "organization.manage", { type: "organization", id: organization.id })
  );
  const kit = await getBrandKit(organization.id, brandKitId);
  if (!kit) return notFound();
  await requireSettingsPageAccess(organization.id, () => assertCanManageBrandKit(actor, kit.id));

  const uploadWorkspaceId = await getBrandKitPreviewWorkspaceId(organization.id, kit.id);
  const previewWorkspace = uploadWorkspaceId ? await getWorkspace(uploadWorkspaceId) : null;
  if (!uploadWorkspaceId || !previewWorkspace) {
    return (
      <div className="p-8">
        <Alert variant="info" alertRole="status">
          <AlertDescription>{t("workspace.settings.brand_kits.editor.no_workspace")}</AlertDescription>
        </Alert>
      </div>
    );
  }

  const [featureAccess, showFormbricksBranding, user] = await Promise.all([
    getFeatureAccessMap(organization.id),
    getShowFormbricksBrandingInRespondentEmails(organization.id),
    // The Email tab's preview is addressed to the signed-in user, as its test email is.
    getUser(session.user.id),
  ]);

  return (
    <div className="h-screen bg-slate-50">
      <BrandKitsQueryClientProvider>
        {/* Only owners and managers reach the editor, so every upsell here carries its button. */}
        <FeatureUpsellProvider
          value={{
            featureAccess,
            organizationId: organization.id,
            isFormbricksCloud: IS_FORMBRICKS_CLOUD,
            isOwnerOrManager: true,
          }}>
          <BrandKitEditor
            organizationId={organization.id}
            // Theme values are not validated on every write path, so a stored value that could add CSS
            // (ENG-2950) is dropped before it reaches the form and its preview, as on the Appearance page.
            initialKit={{ ...kit, styling: sanitizeThemeStyling(kit.styling) }}
            previewWorkspace={previewWorkspace}
            uploadWorkspaceId={uploadWorkspaceId}
            colors={SURVEY_BG_COLORS}
            isUnsplashConfigured={!!UNSPLASH_ACCESS_KEY}
            isStorageConfigured={IS_STORAGE_CONFIGURED}
            publicDomain={getPublicDomain()}
            isCustomCssPlanAllowed={featureAccess["custom-css"] === "on"}
            isRemoveBrandingAllowed={featureAccess["hide-branding"] === "on"}
            initialTab={getInitialEditorTab(tab)}
            userEmail={user?.email ?? ""}
            showFormbricksBranding={showFormbricksBranding}
          />
        </FeatureUpsellProvider>
      </BrandKitsQueryClientProvider>
    </div>
  );
};
