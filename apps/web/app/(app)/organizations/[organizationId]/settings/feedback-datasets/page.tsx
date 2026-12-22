import { FeedbackDirectoriesPage } from "@/modules/ee/feedback-directory/page";
import { organizationFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";

export const generateMetadata = organizationFeatureMetadata("feedback-directories");

const Page = (props: Readonly<{ params: Promise<{ organizationId: string }> }>) => {
  return FeedbackDirectoriesPage(props);
};

export default Page;
