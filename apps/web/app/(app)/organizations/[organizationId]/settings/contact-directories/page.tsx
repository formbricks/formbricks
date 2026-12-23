import { SETTINGS_ITEM_FEATURES } from "@/app/(app)/workspaces/[workspaceId]/lib/settings-sections";
import { ContactDirectoriesPage } from "@/modules/ee/contacts/directories/page";
import { organizationFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";

export const generateMetadata = organizationFeatureMetadata(SETTINGS_ITEM_FEATURES.contactDirectories);

const Page = (props: Readonly<{ params: Promise<{ organizationId: string }> }>) => {
  return ContactDirectoriesPage(props);
};

export default Page;
