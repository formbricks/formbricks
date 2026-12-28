import { assertCan } from "@/lib/authorization";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { getTranslate } from "@/lingodotdev/server";
import { getFeatureAccessMap } from "@/modules/entitlements/lib/feature-access";
import { getOrganizationAuth } from "@/modules/organization/lib/utils";
import { redirectBillingRoleFromRestrictedOrgSettings } from "@/modules/settings/lib/redirect-billing-role";
import { requireSettingsPageAccess } from "@/modules/settings/lib/require-settings-page-access";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { BrandKitsQueryClientProvider } from "../components/brand-kits-query-client-provider";
import { BrandKitsView } from "../components/brand-kits-view";

/**
 * Organization settings › Brand kits (ENG-7662). Owners and managers only (decision ENG-7131); the cards
 * come from `/api/internal/organizations/{id}/brand-kits` through TanStack Query. The plan flag only decides
 * whether a second kit opens the upsell; the endpoint checks it again.
 */
export const BrandKitsPage = async (props: Readonly<{ params: Promise<{ organizationId: string }> }>) => {
  const params = await props.params;
  const t = await getTranslate();

  await redirectBillingRoleFromRestrictedOrgSettings(params.organizationId);
  const { organization, session } = await getOrganizationAuth(params.organizationId);
  await requireSettingsPageAccess(organization.id, () =>
    assertCan({ type: "user", id: session.user.id }, "organization.manage", {
      type: "organization",
      id: organization.id,
    })
  );

  const featureAccess = await getFeatureAccessMap(organization.id);

  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("workspace.settings.brand_kits.title")} />
      <BrandKitsQueryClientProvider>
        <BrandKitsView
          organizationId={organization.id}
          brandKitsAccess={featureAccess["brand-kits"]}
          isFormbricksCloud={IS_FORMBRICKS_CLOUD}
          isRemoveBrandingAllowed={featureAccess["hide-branding"] === "on"}
        />
      </BrandKitsQueryClientProvider>
    </PageContentWrapper>
  );
};
