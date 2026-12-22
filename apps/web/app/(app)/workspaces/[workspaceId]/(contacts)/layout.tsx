import { type ReactNode } from "react";
import { ContactsQueryClientProvider } from "@/modules/ee/contacts/components/contacts-query-client-provider";
import { workspaceFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";
import { notFoundWhenFeatureHidden } from "@/modules/entitlements/lib/hidden-feature";

export const generateMetadata = workspaceFeatureMetadata("contacts");

/**
 * Contacts, Segments and Attributes answer not found when the organization has Contacts Hidden
 * (ADR 0105). An Upsell still renders: the pages show the Contacts upsell card.
 */
const ContactsLayout = async ({
  params,
  children,
}: Readonly<{ params: Promise<{ workspaceId: string }>; children: ReactNode }>) => {
  const { workspaceId } = await params;
  await notFoundWhenFeatureHidden(workspaceId, "contacts");

  return <ContactsQueryClientProvider>{children}</ContactsQueryClientProvider>;
};

export default ContactsLayout;
