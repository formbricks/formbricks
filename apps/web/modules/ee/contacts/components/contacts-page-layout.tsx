import { ReactNode } from "react";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { getTranslate } from "@/lingodotdev/server";
import { ContactsUpsellCard } from "@/modules/ee/contacts/components/contacts-upsell-card";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { ContactDirectoryEmptyState } from "./contact-directory-empty-state";
import { ContactDirectoryIndicator } from "./contact-directory-indicator";
import { ContactsSecondaryNavigation } from "./contacts-secondary-navigation";

interface ContactsPageLayoutProps {
  readonly pageTitle: string;
  readonly activeId: string;
  readonly workspaceId: string;
  readonly organizationId: string;
  /** Contacts access is "on" (true) or "upsell" (false); a page with "hidden" access is not found before it gets here. */
  readonly isContactsEnabled: boolean;
  readonly isReadOnly: boolean;
  /** False when the workspace has no contact directory: the page shows the no-directory state instead. */
  readonly hasContactDirectory: boolean;
  readonly isOwnerOrManager: boolean;
  readonly cta?: ReactNode;
  /** The workspace's directory when other workspaces share it, shown next to the CTA, read-only users included. */
  readonly sharedDirectoryName?: string | null;
  readonly children: ReactNode;
}

export const ContactsPageLayout = async ({
  pageTitle,
  activeId,
  workspaceId,
  organizationId,
  isContactsEnabled,
  isReadOnly,
  hasContactDirectory,
  isOwnerOrManager,
  cta,
  sharedDirectoryName,
  children,
}: ContactsPageLayoutProps) => {
  const t = await getTranslate();
  const visibleCta = isContactsEnabled && !isReadOnly ? cta : undefined;
  const directoryIndicator =
    isContactsEnabled && hasContactDirectory && sharedDirectoryName ? (
      <ContactDirectoryIndicator
        label={t("workspace.contacts.directory_line", { directoryName: sharedDirectoryName })}
        href={isOwnerOrManager ? `/organizations/${organizationId}/settings/contact-directories` : undefined}
      />
    ) : null;

  return (
    <PageContentWrapper>
      <PageHeader
        pageTitle={pageTitle}
        cta={
          directoryIndicator ? (
            <div className="flex items-center gap-2">
              {directoryIndicator}
              {visibleCta}
            </div>
          ) : (
            visibleCta
          )
        }>
        <ContactsSecondaryNavigation activeId={activeId} workspaceId={workspaceId} />
      </PageHeader>

      {isContactsEnabled && !hasContactDirectory && (
        <ContactDirectoryEmptyState organizationId={organizationId} isOwnerOrManager={isOwnerOrManager} />
      )}
      {isContactsEnabled && hasContactDirectory && children}
      {!isContactsEnabled && (
        <ContactsUpsellCard
          organizationId={organizationId}
          isFormbricksCloud={IS_FORMBRICKS_CLOUD}
          isOwnerOrManager={isOwnerOrManager}
        />
      )}
    </PageContentWrapper>
  );
};
