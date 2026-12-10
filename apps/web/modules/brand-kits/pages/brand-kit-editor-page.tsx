import { notFound } from "next/navigation";
import { sanitizeThemeStyling } from "@formbricks/types/styling-values";
import { assertCan } from "@/lib/authorization";
import { withAuthorizationSurface } from "@/lib/authorization/context";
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
import { getCustomCssPlanAllowed } from "@/modules/custom-css/lib/access";
import { ENTERPRISE_LICENSE_REQUEST_FORM_URL } from "@/modules/ee/license-check/lib/lite-license";
import { getRemoveBrandingPermission } from "@/modules/ee/license-check/lib/utils";
import { getOrganizationAuth } from "@/modules/organization/lib/utils";
import { redirectBillingRoleFromRestrictedOrgSettings } from "@/modules/settings/lib/redirect-billing-role";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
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
  await withAuthorizationSurface("page", () =>
    assertCan(actor, "organization.manage", { type: "organization", id: organization.id })
  );
  const kit = await getBrandKit(organization.id, brandKitId);
  if (!kit) return notFound();
  await withAuthorizationSurface("page", () => assertCanManageBrandKit(actor, kit.id));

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

  const [isCustomCssPlanAllowed, isRemoveBrandingAllowed, showFormbricksBranding, user] = await Promise.all([
    getCustomCssPlanAllowed(organization.id),
    getRemoveBrandingPermission(organization.id),
    getShowFormbricksBrandingInRespondentEmails(organization.id),
    // The Email tab's preview is addressed to the signed-in user, as its test email is.
    getUser(session.user.id),
  ]);
  const billingHref = IS_FORMBRICKS_CLOUD ? `/organizations/${organization.id}/settings/billing` : null;

  return (
    <div className="h-screen bg-slate-50">
      <BrandKitsQueryClientProvider>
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
          isCustomCssPlanAllowed={isCustomCssPlanAllowed}
          billingHref={billingHref}
          isRemoveBrandingAllowed={isRemoveBrandingAllowed}
          isFormbricksCloud={IS_FORMBRICKS_CLOUD}
          upgradeHref={billingHref ?? ENTERPRISE_LICENSE_REQUEST_FORM_URL}
          initialTab={getInitialEditorTab(tab)}
          userEmail={user?.email ?? ""}
          showFormbricksBranding={showFormbricksBranding}
        />
      </BrandKitsQueryClientProvider>
    </div>
  );
};
