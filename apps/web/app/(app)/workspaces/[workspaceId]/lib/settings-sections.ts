import type { TFeature, TFeatureAccessMap } from "@/modules/entitlements/lib/feature-access-types";

// Client-safe: SettingsSidebarContent receives the access map as a prop and decides here what it lists.

/** The settings items that answer to one feature of the access map (ADR 0099). */
const SETTINGS_ITEM_FEATURES = {
  contactDirectories: "contacts",
  feedbackDirectories: "feedback-directories",
  dataRetention: "data-retention",
} as const satisfies Record<string, TFeature>;

export type TFeatureSettingsItem = keyof typeof SETTINGS_ITEM_FEATURES;

/**
 * Which feature-gated settings items leave the settings sidebar: only a Hidden feature's item goes, as
 * its page is not found (ADR 0098). An Upsell feature keeps its item, so its page can make the offer.
 */
export const getHiddenSettingsItems = (
  featureAccess: TFeatureAccessMap
): Record<TFeatureSettingsItem, boolean> => ({
  contactDirectories: featureAccess[SETTINGS_ITEM_FEATURES.contactDirectories] === "hidden",
  feedbackDirectories: featureAccess[SETTINGS_ITEM_FEATURES.feedbackDirectories] === "hidden",
  dataRetention: featureAccess[SETTINGS_ITEM_FEATURES.dataRetention] === "hidden",
});
