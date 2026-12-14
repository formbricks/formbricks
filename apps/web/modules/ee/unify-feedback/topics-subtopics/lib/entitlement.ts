import "server-only";
import { getFeatureAccess } from "@/modules/entitlements/lib/feature-access";

/** The shared access lookup combines the Datasets license and Cloud Topic add-on. */
export const getIsTopicLabelingEnabled = async (organizationId: string): Promise<boolean> =>
  (await getFeatureAccess(organizationId, "topic-labeling")) === "on";
