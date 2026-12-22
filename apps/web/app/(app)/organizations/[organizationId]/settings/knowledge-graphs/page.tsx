import { KnowledgeGraphsPage } from "@/modules/ee/knowledge-graphs/page";
import { organizationFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";

export const generateMetadata = organizationFeatureMetadata("topic-labeling");

export default KnowledgeGraphsPage;
