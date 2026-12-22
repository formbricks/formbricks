import { SETTINGS_ITEM_FEATURES } from "@/app/(app)/workspaces/[workspaceId]/lib/settings-sections";
import { FeedbackDirectoriesPage } from "@/modules/ee/feedback-directory/page";
import { organizationFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";

export const generateMetadata = organizationFeatureMetadata(SETTINGS_ITEM_FEATURES.feedbackDirectories);

const Page = (props: Readonly<{ params: Promise<{ organizationId: string }> }>) => {
  return FeedbackDirectoriesPage(props);
};

export default Page;
