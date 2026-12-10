import "server-only";
import { getPostHogFeatureFlag } from "@/lib/posthog/get-feature-flag";
import type { TPostHogFeatureFlagValue } from "@/lib/posthog/types";

const FEATURED_TEMPLATES_FLAG = "a-b_surveys_featured-templates-create-with-ai";

/**
 * The survey list's featured-templates experiment variant for a user. The survey list is the landing page
 * after login, so the variant comes from the Redis cache instead of a PostHog call on every render (ENG-3790).
 */
export const getFeaturedTemplatesVariant = (userId: string): Promise<TPostHogFeatureFlagValue> =>
  getPostHogFeatureFlag(userId, FEATURED_TEMPLATES_FLAG, undefined, { cache: true });
