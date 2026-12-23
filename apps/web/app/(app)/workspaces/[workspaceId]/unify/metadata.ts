import { workspaceFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";

// Set this on each page. A title in the layout would replace the root title template for Taxonomy,
// which has its own Topic labeling access check.
export const generateMetadata = workspaceFeatureMetadata("feedback-directories");
