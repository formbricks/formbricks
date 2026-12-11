import { getTranslate } from "@/lingodotdev/server";
import { UpsellCard } from "@/modules/upsell/components/upsell-card";
import { ContactsSamplePreview } from "./contacts-sample-preview";

const CONTACTS_DOCS_URL = "https://formbricks.com/docs/platform/features/contacts";

/** The Contacts upsell, for the Contacts pages and Contact directories while Contacts access is "upsell". */
export const ContactsUpsellCard = async ({
  organizationId,
  isFormbricksCloud,
  isOwnerOrManager,
}: {
  readonly organizationId: string;
  readonly isFormbricksCloud: boolean;
  readonly isOwnerOrManager: boolean;
}) => {
  const t = await getTranslate();

  return (
    <UpsellCard
      feature="contacts"
      organizationId={organizationId}
      isFormbricksCloud={isFormbricksCloud}
      isOwnerOrManager={isOwnerOrManager}
      title={t("workspace.contacts.upsell_title")}
      description={t("workspace.contacts.upsell_description")}
      steps={[
        t("workspace.contacts.upsell_step_1"),
        t("workspace.contacts.upsell_step_2"),
        t("workspace.contacts.upsell_step_3"),
      ]}
      learnMoreHref={CONTACTS_DOCS_URL}
      preview={<ContactsSamplePreview nameLabel={t("common.name")} emailLabel={t("common.email")} />}
    />
  );
};
