import { assertCan } from "@/lib/authorization";
import { withAuthorizationSurface } from "@/lib/authorization/context";
import { ENTERPRISE_LICENSE_REQUEST_FORM_URL, IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { getTranslate } from "@/lingodotdev/server";
import {
  getMultipleBrandKitsPermission,
  getRemoveBrandingPermission,
} from "@/modules/ee/license-check/lib/utils";
import { getOrganizationAuth } from "@/modules/organization/lib/utils";
import { redirectBillingRoleFromRestrictedOrgSettings } from "@/modules/settings/lib/redirect-billing-role";
import { getOrganizationBillingPath } from "@/modules/settings/lib/routes";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { BrandKitsQueryClientProvider } from "../components/brand-kits-query-client-provider";
import { BrandKitsView } from "../components/brand-kits-view";

/**
 * Organization settings › Brand kits (ENG-7662). Owners and managers only (decision ENG-7131); the cards
 * come from `/api/internal/organizations/{id}/brand-kits` through TanStack Query. The plan flag only decides
 * whether "New brand kit" opens the upgrade prompt; the endpoint checks it again.
 */
export const BrandKitsPage = async (props: Readonly<{ params: Promise<{ organizationId: string }> }>) => {
  const params = await props.params;
  const t = await getTranslate();

  await redirectBillingRoleFromRestrictedOrgSettings(params.organizationId);
  const { organization, session } = await getOrganizationAuth(params.organizationId);
  await withAuthorizationSurface("page", () =>
    assertCan({ type: "user", id: session.user.id }, "organization.manage", {
      type: "organization",
      id: organization.id,
    })
  );

  const [isMultipleKitsAllowed, isRemoveBrandingAllowed] = await Promise.all([
    getMultipleBrandKitsPermission(organization.id),
    getRemoveBrandingPermission(organization.id),
  ]);

  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("workspace.settings.brand_kits.title")} />
      <BrandKitsQueryClientProvider>
        <BrandKitsView
          organizationId={organization.id}
          isMultipleKitsAllowed={isMultipleKitsAllowed}
          upgradeHref={
            IS_FORMBRICKS_CLOUD
              ? getOrganizationBillingPath(organization.id, true)
              : ENTERPRISE_LICENSE_REQUEST_FORM_URL
          }
          isFormbricksCloud={IS_FORMBRICKS_CLOUD}
          isRemoveBrandingAllowed={isRemoveBrandingAllowed}
        />
      </BrandKitsQueryClientProvider>
    </PageContentWrapper>
  );
};
