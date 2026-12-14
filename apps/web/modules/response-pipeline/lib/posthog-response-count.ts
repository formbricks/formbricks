import "server-only";
import { createCacheKey } from "@formbricks/cache";
import { logger } from "@formbricks/logger";
import { cache } from "@/lib/cache";
import { getResponseCountBySurveyId } from "@/lib/response/service";
import { loggableError } from "@/lib/utils/loggable-error";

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

/** Runs one Redis command, or logs why it couldn't and returns `undefined` so the caller falls back. */
const tryRedis = async <T>(
  surveyId: string,
  command: () => Promise<T>
): Promise<{ value: T } | undefined> => {
  try {
    return { value: await command() };
  } catch (error) {
    logger.warn(
      { ...loggableError(error), surveyId },
      "PostHog response counter unavailable; counting responses"
    );
    return undefined;
  }
};

/**
 * The survey's response count, including the response that was just created, for deciding whether a
 * PostHog milestone event fires (ENG-7959). Counting every response on every job made a survey's
 * lifetime cost quadratic, so this keeps a per-survey Redis counter: a warm key is incremented without
 * touching the database; a cold one is seeded once from the count with `SET NX`, and a job that loses
 * that race increments the winner's value instead.
 *
 * The counter is approximate, and nothing but the milestone check may read it:
 * - a retried job increments twice;
 * - a cold seed already includes responses whose jobs are still queued, and those jobs then increment
 *   on top of it, so a busy survey can run ahead by the queue's lag (on first use and after each expiry);
 * - deleting a response doesn't decrement it.
 * An occasional skipped or doubled milestone is fine for an analytics event.
 *
 * Without Redis, or when a Redis command fails, it falls back to counting the survey's responses. A
 * failing count is not caught here: the caller logs it like any other PostHog failure.
 */
export const countSurveyResponseForPostHog = async (surveyId: string): Promise<number> => {
  if (!(await cache.getRedisClient())) {
    logger.warn({ surveyId }, "PostHog response counter unavailable: no Redis client; counting responses");
    return getResponseCountBySurveyId(surveyId);
  }

  const key = createCacheKey.response.postHogResponseCount(surveyId);

  const incremented = await tryRedis(surveyId, () => incrementIfPresent(key));
  if (!incremented) return getResponseCountBySurveyId(surveyId);
  if (incremented.value !== null) return incremented.value;

  const count = await getResponseCountBySurveyId(surveyId);
  const seeded = await tryRedis(surveyId, () =>
    cache.runRedisOperation((redis) =>
      redis.set(key, String(count), {
        condition: "NX",
        expiration: { type: "EX", value: POSTHOG_RESPONSE_COUNT_TTL_SECONDS },
      })
    )
  );
  // A failed seed keeps the count; the next job tries again.
  if (!seeded || seeded.value === "OK") return count;

  // Another job seeded the key between our increment and our seed.
  const afterRace = await tryRedis(surveyId, () => incrementIfPresent(key));
  return afterRace?.value ?? count;
};
