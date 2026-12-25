import { notFound } from "next/navigation";
import { getUserVisibleSurveyWhere, getUserWritableSurveyWhere } from "@/lib/survey/visibility/actor-context";
import { getTagsByWorkspaceId } from "@/lib/tag/service";
import { getTranslate } from "@/lingodotdev/server";
import { AttributesSection } from "@/modules/ee/contacts/[contactId]/components/attributes-section";
import { ContactControlBar } from "@/modules/ee/contacts/[contactId]/components/contact-control-bar";
import { ContactDirectoryIndicator } from "@/modules/ee/contacts/components/contact-directory-indicator";
import { getSharedContactDirectoryName } from "@/modules/ee/contacts/directories/lib/directory-service";
import { getContactAttributeKeys } from "@/modules/ee/contacts/lib/contact-attribute-keys";
import { getContactAttributesWithKeyInfo } from "@/modules/ee/contacts/lib/contact-attributes";
import { getContactAuth } from "@/modules/ee/contacts/lib/contact-auth";
import { getContactInWorkspace } from "@/modules/ee/contacts/lib/contacts";
import { getPublishedLinkSurveys } from "@/modules/ee/contacts/lib/surveys";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { GoBackButton } from "@/modules/ui/components/go-back-button";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { ActivitySection } from "./components/activity-section";

export const SingleContactPage = async (props: {
  readonly params: Promise<{ workspaceId: string; contactId: string }>;
}) => {
  const params = await props.params;

  // Ties the contact in the URL to the workspace in the URL: authorizing the workspace alone would
  // let any authenticated user read a foreign contact's PII through their own workspace.
  const { isReadOnly, isOwner, isManager, organization, session, workspace } = await getContactAuth(
    params.workspaceId,
    params.contactId
  );
  // ENG-3282: a contact's responses and displays only cover surveys the viewer may see. Making a personal
  // link changes the survey, so that picker offers the ones they may write.
  const [visibleSurveyWhere, writableSurveyWhere] = await Promise.all([
    getUserVisibleSurveyWhere(session.user.id, organization.id),
    getUserWritableSurveyWhere(session.user.id, organization.id),
  ]);

  const [
    environmentTags,
    contact,
    publishedLinkSurveys,
    attributesWithKeyInfo,
    allAttributeKeys,
    sharedDirectoryName,
  ] = await Promise.all([
    getTagsByWorkspaceId(workspace.id),
    getContactInWorkspace(params.contactId, workspace.id),
    getPublishedLinkSurveys(workspace.id, writableSurveyWhere),
    getContactAttributesWithKeyInfo(params.contactId, workspace.id),
    getContactAttributeKeys(workspace.id),
    getSharedContactDirectoryName(workspace.id),
  ]);

  if (!contact) {
    return notFound();
  }

  const isQuotasAllowed = await getIsQuotasEnabled(organization.id);

  // Derive contact identifier from metadata array
  const getAttributeValue = (key: string): string | undefined => {
    return attributesWithKeyInfo.find((attr) => attr.key === key)?.value;
  };

  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty email falls back to the userId
  const contactIdentifier = getAttributeValue("email") || getAttributeValue("userId") || "";

  const t = await getTranslate();

  const getContactControlBar = () => {
    const controlBar = (
      <ContactControlBar
        contactId={params.contactId}
        workspaceId={workspace.id}
        isReadOnly={isReadOnly}
        isQuotasAllowed={isQuotasAllowed}
        sharedDirectoryName={sharedDirectoryName}
        publishedLinkSurveys={publishedLinkSurveys}
        currentAttributes={attributesWithKeyInfo}
        allAttributeKeys={allAttributeKeys}
      />
    );
    if (!sharedDirectoryName) return controlBar;
    // Spec decision 20, as on the Contacts tabs: the shared directory, left of the icon bar.
    return (
      <div className="flex items-center gap-2">
        <ContactDirectoryIndicator
          label={t("workspace.contacts.directory_line", { directoryName: sharedDirectoryName })}
          href={
            isOwner || isManager
              ? `/organizations/${organization.id}/settings/contact-directories`
              : undefined
          }
          className="size-[38px]"
        />
        {controlBar}
      </div>
    );
  };

  return (
    <PageContentWrapper>
      <GoBackButton url={`/workspaces/${workspace.id}/contacts`} />
      <PageHeader pageTitle={contactIdentifier} cta={getContactControlBar()} />
      <section className="pt-6 pb-24">
        <div className="grid grid-cols-4 gap-x-8">
          <AttributesSection
            contactId={params.contactId}
            workspaceId={workspace.id}
            visibleSurveyWhere={visibleSurveyWhere}
          />
          <ActivitySection
            workspaceId={workspace.id}
            contactId={params.contactId}
            environmentTags={environmentTags}
            isReadOnly={isReadOnly}
            visibleSurveyWhere={visibleSurveyWhere}
            writableSurveyWhere={writableSurveyWhere}
          />
        </div>
      </section>
    </PageContentWrapper>
  );
};
