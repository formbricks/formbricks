import { workspaceFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";

export const generateMetadata = workspaceFeatureMetadata("feedback-directories");

export { UnifyFeedbackSourcesPage as default } from "@/modules/ee/unify-feedback/sources/page";
