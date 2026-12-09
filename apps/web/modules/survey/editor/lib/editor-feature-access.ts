import type { TFeatureAccessMap } from "@/modules/entitlements/lib/feature-access-types";

/**
 * The access map the survey editor's settings read their upsells from. Spam protection needs reCAPTCHA
 * keys on the instance as well as the feature: without them there is nothing to turn on or to sell, so
 * the setting is hidden. Every other feature is the lookup's own answer.
 */
export const getEditorFeatureAccess = (
  featureAccess: TFeatureAccessMap,
  { isRecaptchaConfigured }: { isRecaptchaConfigured: boolean }
): TFeatureAccessMap =>
  isRecaptchaConfigured ? featureAccess : { ...featureAccess, "spam-protection": "hidden" };
