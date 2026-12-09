import { notFound } from "next/navigation";
import { can } from "@/lib/authorization";
import { withAuthorizationSurface } from "@/lib/authorization/context";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { getTranslate } from "@/lingodotdev/server";
import { ContactsUpsellCard } from "@/modules/ee/contacts/components/contacts-upsell-card";
import { getFeatureAccess } from "@/modules/entitlements/lib/feature-access";
import { getOrganizationAuth } from "@/modules/organization/lib/utils";
import { redirectBillingRoleFromRestrictedOrgSettings } from "@/modules/settings/lib/redirect-billing-role";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { ContactDirectoriesView } from "./components/contact-directories-view";
import { ContactDirectoriesQueryClientProvider } from "./components/query-client-provider";

/**
 * Organization settings › Contact directories (ENG-7497). Only the auth and feature-access checks run here; the
 * list itself comes from `/api/internal/contact-directories` through TanStack Query.
 */
export const ContactDirectoriesPage = async (props: {
  readonly params: Promise<{ organizationId: string }>;
}) => {
  const params = await props.params;
  const t = await getTranslate();

  await redirectBillingRoleFromRestrictedOrgSettings(params.organizationId);

  const { organization, session, isOwner, isManager } = await getOrganizationAuth(params.organizationId);

  const [canManageOrganization, contactsAccess] = await Promise.all([
    withAuthorizationSurface("page", () =>
      can({ type: "user", id: session.user.id }, "organization.manage", {
        type: "organization",
        id: organization.id,
      })
    ),
    getFeatureAccess(organization.id, "contacts"),
  ]);

  const pageTitle = t("workspace.settings.contact_directories.title");

  // Hidden: not found (ADR 0072). Upsell: the Contacts upsell card, before the role check, so a member
  // learns to ask an owner or manager rather than reading "no access".
  if (contactsAccess === "hidden") notFound();
  if (contactsAccess === "upsell") {
    return (
      <PageContentWrapper>
        <PageHeader pageTitle={pageTitle} />
        <ContactsUpsellCard
          organizationId={organization.id}
          isFormbricksCloud={IS_FORMBRICKS_CLOUD}
          isOwnerOrManager={isOwner || isManager}
        />
      </PageContentWrapper>
    );
  }

  if (!canManageOrganization) {
    return (
      <PageContentWrapper>
        <PageHeader pageTitle={pageTitle} />
        <p className="text-sm text-slate-500">{t("workspace.settings.contact_directories.no_access")}</p>
      </PageContentWrapper>
    );
  }

  return (
    <PageContentWrapper>
      <PageHeader pageTitle={pageTitle} />
      <ContactDirectoriesQueryClientProvider>
        <ContactDirectoriesView organizationId={organization.id} />
      </ContactDirectoriesQueryClientProvider>
    </PageContentWrapper>
  );
};
