import { SETTINGS_ITEM_FEATURES } from "@/app/(app)/workspaces/[workspaceId]/lib/settings-sections";
import { KnowledgeGraphsPage } from "@/modules/ee/knowledge-graphs/page";
import { organizationFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";

export const generateMetadata = organizationFeatureMetadata(SETTINGS_ITEM_FEATURES.knowledgeGraphs);

export default KnowledgeGraphsPage;
