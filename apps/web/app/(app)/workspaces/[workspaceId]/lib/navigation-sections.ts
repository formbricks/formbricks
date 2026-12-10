import type { TFeature, TFeatureAccessMap } from "@/modules/entitlements/lib/feature-access-types";

// Client-safe: MainNavigation receives the access map as a prop and decides here what it lists.

/**
 * The navigation items that answer to one feature of the access map (ADR 0100). Creatives is not
 * here: its item follows its own access level (`isCreativesVisible`), because the self-hosted
 * wind-down keeps it while creatives exist, whatever the map says (ADR 0100, E18).
 */
const NAVIGATION_MODULE_FEATURES = {
  contacts: "contacts",
  feedbackData: "feedback-directories",
  analysis: "dashboards",
  workflows: "workflows",
} as const satisfies Record<string, TFeature>;

export type TNavigationModule = keyof typeof NAVIGATION_MODULE_FEATURES;

/**
 * Which feature-gated navigation items leave the navigation: only a Hidden feature's item goes
 * (ADR 0102). An Upsell feature keeps its item, so its page can make the offer.
 */
export const getHiddenNavigationModules = (
  featureAccess: TFeatureAccessMap
): Record<TNavigationModule, boolean> => ({
  contacts: featureAccess[NAVIGATION_MODULE_FEATURES.contacts] === "hidden",
  feedbackData: featureAccess[NAVIGATION_MODULE_FEATURES.feedbackData] === "hidden",
  analysis: featureAccess[NAVIGATION_MODULE_FEATURES.analysis] === "hidden",
  workflows: featureAccess[NAVIGATION_MODULE_FEATURES.workflows] === "hidden",
});

type TNavigationSection<TItem extends { isHidden: boolean }> = { items: TItem[] };

/** Drops hidden items, then any section left with nothing under its header. */
export const getVisibleNavigationSections = <
  TItem extends { isHidden: boolean },
  TSection extends TNavigationSection<TItem>,
>(
  sections: readonly (TSection & TNavigationSection<TItem>)[]
): TSection[] =>
  sections
    .map((section) => ({ ...section, items: section.items.filter((item) => !item.isHidden) }))
    .filter((section) => section.items.length > 0);
