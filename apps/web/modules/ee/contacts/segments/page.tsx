import { getUserVisibleSurveyWhere } from "@/lib/survey/visibility/actor-context";
import { getTranslate } from "@/lingodotdev/server";
import { ContactsPageLayout } from "@/modules/ee/contacts/components/contacts-page-layout";
import { getSharedContactDirectoryName } from "@/modules/ee/contacts/directories/lib/directory-service";
import { getContactAttributeKeys } from "@/modules/ee/contacts/lib/contact-attribute-keys";
import { getWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { SegmentTable } from "@/modules/ee/contacts/segments/components/segment-table";
import { getUserReadableLinkedWorkspaceIds } from "@/modules/ee/contacts/segments/lib/readable-linked-workspaces";
import { getSegments } from "@/modules/ee/contacts/segments/lib/segments";
import { getFeatureAccess } from "@/modules/entitlements/lib/feature-access";
import { getWorkspaceAuth } from "@/modules/workspaces/lib/utils";
import { CreateSegmentModal } from "./components/create-segment-modal";

export const SegmentsPage = async ({
  params: paramsProps,
}: {
  readonly params: Promise<{ workspaceId: string }>;
}) => {
  const params = await paramsProps;
  const t = await getTranslate();

  const { isReadOnly, isOwner, isManager, organization, session, workspace } = await getWorkspaceAuth(
    params.workspaceId
  );

  // Hidden is answered by the (contacts) layout (ADR 0105). Upsell: the layout shows the Contacts upsell card.
  const contactsAccess = await getFeatureAccess(organization.id, "contacts");
  const isContactsEnabled = contactsAccess === "on";

  const contactDirectory = await getWorkspaceContactDirectory(workspace.id);
  const hasContactDirectory = Boolean(contactDirectory);

  const [segments, contactAttributeKeys, sharedDirectoryName] = contactDirectory
    ? await Promise.all([
        // The surveys of every linked workspace the viewer can read, the scope the table reads from the
        // directory, so a segment's direct and indirect surveys come from one list.
        Promise.all([
          getUserVisibleSurveyWhere(session.user.id, organization.id),
          getUserReadableLinkedWorkspaceIds(session.user.id, contactDirectory.id),
        ]).then(([where, readableWorkspaceIds]) =>
          getSegments(workspace.id, where, [...new Set([workspace.id, ...readableWorkspaceIds])])
        ),
        getContactAttributeKeys(workspace.id),
        getSharedContactDirectoryName(workspace.id),
      ])
    : [[], [], null];

  if (!segments) {
    throw new Error("Failed to fetch segments");
  }

  const filteredSegments = segments.filter((segment) => !segment.isPrivate);

  return (
    <ContactsPageLayout
      pageTitle={t("common.contacts")}
      activeId="segments"
      workspaceId={params.workspaceId}
      organizationId={organization.id}
      isContactsEnabled={isContactsEnabled}
      isReadOnly={isReadOnly}
      hasContactDirectory={hasContactDirectory}
      isOwnerOrManager={isOwner || isManager}
      sharedDirectoryName={sharedDirectoryName}
      cta={
        hasContactDirectory ? (
          <CreateSegmentModal
            contactAttributeKeys={contactAttributeKeys}
            segments={filteredSegments}
            workspaceId={workspace.id}
          />
        ) : undefined
      }>
      {contactDirectory && (
        <SegmentTable
          allSegments={segments}
          segments={filteredSegments}
          contactAttributeKeys={contactAttributeKeys}
          isContactsEnabled={isContactsEnabled}
          isReadOnly={isReadOnly}
          workspaceId={workspace.id}
          contactDirectoryId={contactDirectory.id}
        />
      )}
    </ContactsPageLayout>
  );
};
