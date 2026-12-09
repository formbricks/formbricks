import { notFound } from "next/navigation";
import { getLocale } from "@/lingodotdev/language";
import { getTranslate } from "@/lingodotdev/server";
import { ContactsPageLayout } from "@/modules/ee/contacts/components/contacts-page-layout";
import { getSharedContactDirectoryName } from "@/modules/ee/contacts/directories/lib/directory-service";
import { getWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { getFeatureAccess } from "@/modules/entitlements/lib/feature-access";
import { getWorkspaceAuth } from "@/modules/workspaces/lib/utils";
import { AttributesTable } from "./components/attributes-table";
import { CreateAttributeModal } from "./components/create-attribute-modal";

export const AttributesPage = async ({
  params: paramsProps,
}: {
  readonly params: Promise<{ workspaceId: string }>;
}) => {
  const params = await paramsProps;
  const locale = await getLocale();
  const t = await getTranslate();
  const { isReadOnly, isOwner, isManager, organization, workspace } = await getWorkspaceAuth(
    params.workspaceId
  );

  // Hidden: the page is not found (ADR 0072). Upsell: the layout shows the Contacts upsell card.
  const contactsAccess = await getFeatureAccess(organization.id, "contacts");
  if (contactsAccess === "hidden") notFound();
  const isContactsEnabled = contactsAccess === "on";

  const hasContactDirectory = Boolean(await getWorkspaceContactDirectory(workspace.id));
  const sharedDirectoryName = hasContactDirectory ? await getSharedContactDirectoryName(workspace.id) : null;

  return (
    <ContactsPageLayout
      pageTitle={t("common.contacts")}
      activeId="attributes"
      workspaceId={params.workspaceId}
      organizationId={organization.id}
      isContactsEnabled={isContactsEnabled}
      isReadOnly={isReadOnly}
      hasContactDirectory={hasContactDirectory}
      isOwnerOrManager={isOwner || isManager}
      sharedDirectoryName={sharedDirectoryName}
      cta={hasContactDirectory ? <CreateAttributeModal workspaceId={workspace.id} /> : undefined}>
      <AttributesTable
        isReadOnly={isReadOnly}
        workspaceId={params.workspaceId}
        locale={locale}
        sharedDirectoryName={sharedDirectoryName}
      />
    </ContactsPageLayout>
  );
};
