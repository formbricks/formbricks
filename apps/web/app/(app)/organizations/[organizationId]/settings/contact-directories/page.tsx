import { ContactDirectoriesPage } from "@/modules/ee/contacts/directories/page";
import { organizationFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";

export const generateMetadata = organizationFeatureMetadata("contacts");

const Page = (props: Readonly<{ params: Promise<{ organizationId: string }> }>) => {
  return ContactDirectoriesPage(props);
};

export default Page;
