import type { TFeature, TFeatureAccessMap } from "@/modules/entitlements/lib/feature-access-types";

// Client-safe: SettingsSidebarContent receives the access map as a prop and decides here what it lists.

/** The settings items that answer to one feature of the access map (ADR 0103). */
export const SETTINGS_ITEM_FEATURES = {
  contactDirectories: "contacts",
  feedbackDirectories: "feedback-directories",
  knowledgeGraphs: "topic-labeling",
  dataRetention: "data-retention",
  teams: "rbac",
} as const satisfies Record<string, TFeature>;

export type TFeatureSettingsItem = keyof typeof SETTINGS_ITEM_FEATURES;

/**
 * Which feature-gated settings items leave settings navigation: only a Hidden feature's item goes, as
 * its page is not found (ADR 0105). An Upsell feature keeps its item, so its page can make the offer.
 */
export const getHiddenSettingsItems = (
  featureAccess: TFeatureAccessMap
): Record<TFeatureSettingsItem, boolean> => ({
  contactDirectories: featureAccess[SETTINGS_ITEM_FEATURES.contactDirectories] === "hidden",
  feedbackDirectories: featureAccess[SETTINGS_ITEM_FEATURES.feedbackDirectories] === "hidden",
  knowledgeGraphs: featureAccess[SETTINGS_ITEM_FEATURES.knowledgeGraphs] === "hidden",
  dataRetention: featureAccess[SETTINGS_ITEM_FEATURES.dataRetention] === "hidden",
  teams: featureAccess[SETTINGS_ITEM_FEATURES.teams] === "hidden",
});
