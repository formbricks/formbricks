import "server-only";
import { createCacheKey } from "@formbricks/cache";
import { logger } from "@formbricks/logger";
import { cache } from "@/lib/cache";
import { getResponseCountBySurveyId } from "@/lib/response/service";

/** Refreshed on every increment, so only a survey without responses for 30 days loses its counter. */
export const POSTHOG_RESPONSE_COUNT_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * KEYS[1]: the counter. ARGV[1]: TTL in seconds.
 * Increments the counter and refreshes its TTL only if it exists, so a missing key is never created at 1
 * for a survey that already has responses. Returns the new value, or nil when the key is missing.
 */
const INCREMENT_IF_PRESENT_SCRIPT = `
  if redis.call('EXISTS', KEYS[1]) == 1 then
    local count = redis.call('INCR', KEYS[1])
    redis.call('EXPIRE', KEYS[1], ARGV[1])
    return count
  end
  return false
`;

const incrementIfPresent = async (key: string): Promise<number | null> => {
  const reply = await cache.runRedisOperation((redis) =>
    redis.eval(INCREMENT_IF_PRESENT_SCRIPT, {
      keys: [key],
      arguments: [String(POSTHOG_RESPONSE_COUNT_TTL_SECONDS)],
    })
  );
  return typeof reply === "number" ? reply : null;
};

/**
 * The survey's response count, including the response that was just created, for deciding whether a
 * PostHog milestone event fires (ENG-7959). Counting every response on every job made a survey's
 * lifetime cost quadratic, so this keeps a per-survey Redis counter: a warm key is incremented without
 * touching the database; a cold one is seeded once from the count with `SET NX`, and a job that loses
 * that race increments the winner's value instead.
 *
 * The counter is approximate. A retried job increments twice, and a response created between a cold
 * count and the seed is counted once by both jobs. An occasional skipped or doubled milestone is fine
 * for an analytics event; nothing else may read this count.
 *
 * Without Redis, or when a Redis command fails, it falls back to counting the survey's responses.
 */
export const countSurveyResponseForPostHog = async (surveyId: string): Promise<number> => {
  if (!(await cache.getRedisClient())) {
    return getResponseCountBySurveyId(surveyId);
  }

  const key = createCacheKey.response.postHogResponseCount(surveyId);

  try {
    const incremented = await incrementIfPresent(key);
    if (incremented !== null) return incremented;

    const count = await getResponseCountBySurveyId(surveyId);
    const seeded = await cache.runRedisOperation((redis) =>
      redis.set(key, String(count), { NX: true, EX: POSTHOG_RESPONSE_COUNT_TTL_SECONDS })
    );
    if (seeded === "OK") return count;

    // Another job seeded the key between our increment and our seed.
    return (await incrementIfPresent(key)) ?? count;
  } catch (error) {
    logger.warn({ err: error, surveyId }, "PostHog response counter unavailable; counting responses");
    return getResponseCountBySurveyId(surveyId);
  }
};
