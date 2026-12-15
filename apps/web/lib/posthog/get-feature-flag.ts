import "server-only";
import { createCacheKey } from "@formbricks/cache";
import { logger } from "@formbricks/logger";
import { cache } from "@/lib/cache";
import { POSTHOG_KEY } from "@/lib/constants";
import { loggableError } from "@/lib/utils/loggable-error";
import { posthogServerClient } from "./server";
import type { TPostHogFeatureFlagContext, TPostHogFeatureFlagValue } from "./types";

/** How long a cached variant is served before PostHog is asked again; a rollout change lags by at most this. */
const FEATURE_FLAG_CACHE_TTL_MS = 5 * 60 * 1000;

export type TPostHogFeatureFlagOptions = {
  /**
   * Read the variant from Redis and store PostHog's answer there for {@link FEATURE_FLAG_CACHE_TTL_MS}.
   * Only a variant PostHog actually evaluated is stored; a failed call is not. Off by default.
   */
  cache?: boolean;
};

const buildPostHogGroups = (context?: TPostHogFeatureFlagContext): Record<string, string> | undefined => {
  const groups = {
    ...(context?.organizationId ? { organization: context.organizationId } : {}),
    ...(context?.workspaceId ? { workspace: context.workspaceId } : {}),
  };

  return Object.keys(groups).length > 0 ? groups : undefined;
};

// The read and write are explicit rather than `cache.withCache`: that stores whatever the function returns,
// including the `false` a failed evaluation turns into, which would pin a user to the control variant for
// the whole TTL.

/** The cached variant, or `undefined` on a miss or any cache failure, so the caller asks PostHog instead. */
const readCachedVariant = async (key: string): Promise<TPostHogFeatureFlagValue | undefined> => {
  try {
    const result = await cache.get<unknown>(key);
    if (!result.ok) return undefined;
    const { data } = result;
    return typeof data === "boolean" || typeof data === "string" ? data : undefined;
  } catch (error) {
    logger.warn({ error: loggableError(error), key }, "Failed to read cached PostHog feature flag");
    return undefined;
  }
};

const writeCachedVariant = async (key: string, value: TPostHogFeatureFlagValue): Promise<void> => {
  try {
    const result = await cache.set(key, value, FEATURE_FLAG_CACHE_TTL_MS);
    if (!result.ok) {
      logger.warn({ errorCode: result.error.code, key }, "Failed to cache PostHog feature flag");
    }
  } catch (error) {
    logger.warn({ error: loggableError(error), key }, "Failed to cache PostHog feature flag");
  }
};

const buildCacheKey = (
  distinctId: string,
  flagKey: string,
  context?: TPostHogFeatureFlagContext
): string | undefined => {
  try {
    return createCacheKey.posthog.featureFlag(flagKey, distinctId, context);
  } catch (error) {
    logger.warn(
      { error: loggableError(error), flagKey },
      "Cannot build a cache key for PostHog feature flag"
    );
    return undefined;
  }
};

export const getPostHogFeatureFlag = async (
  distinctId: string,
  flagKey: string,
  context?: TPostHogFeatureFlagContext,
  options?: TPostHogFeatureFlagOptions
): Promise<TPostHogFeatureFlagValue> => {
  if (!POSTHOG_KEY || !posthogServerClient) {
    return false;
  }

  const cacheKey = options?.cache ? buildCacheKey(distinctId, flagKey, context) : undefined;

  if (cacheKey) {
    const cached = await readCachedVariant(cacheKey);
    if (cached !== undefined) return cached;
  }

  try {
    const featureFlagValue = await posthogServerClient.getFeatureFlag(flagKey, distinctId, {
      groups: buildPostHogGroups(context),
    });

    // posthog-node resolves `undefined` when its /flags request fails, so only a defined value is an
    // evaluation worth caching.
    if (featureFlagValue === undefined) return false;

    if (cacheKey) await writeCachedVariant(cacheKey, featureFlagValue);

    return featureFlagValue;
  } catch (error) {
    logger.warn({ error: loggableError(error), flagKey }, "Failed to evaluate PostHog feature flag");
    return false;
  }
};
