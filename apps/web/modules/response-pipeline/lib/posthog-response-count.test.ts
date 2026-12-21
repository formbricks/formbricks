import type { RedisClientType } from "redis";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { createCacheKey } from "@formbricks/cache";
import { cache } from "@/lib/cache";
import { getResponseCountBySurveyId } from "@/lib/response/service";
import { POSTHOG_RESPONSE_COUNT_TTL_SECONDS, countSurveyResponseForPostHog } from "./posthog-response-count";

vi.mock("@/lib/cache", () => ({
  cache: {
    getRedisClient: vi.fn(),
    runRedisOperation: vi.fn(),
  },
}));

vi.mock("@/lib/response/service", () => ({
  getResponseCountBySurveyId: vi.fn(),
}));

vi.mock("@formbricks/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const SURVEY_ID = "survey-1";
const KEY = createCacheKey.response.postHogResponseCount(SURVEY_ID);

/**
 * An in-memory stand-in for the Redis commands the counter sends: `EVAL` of its increment-if-present
 * script and `SET … NX EX`. It keeps values and TTLs so tests can check what Redis would hold.
 */
const createFakeRedis = () => {
  const values = new Map<string, number>();
  const ttls = new Map<string, number>();

  const client = {
    eval: vi.fn((_script: string, { keys, arguments: args }: { keys: string[]; arguments: string[] }) => {
      const [key] = keys;
      const current = values.get(key);
      if (current === undefined) return Promise.resolve(null);
      values.set(key, current + 1);
      ttls.set(key, Number(args[0]));
      return Promise.resolve(current + 1);
    }),
    set: vi.fn(
      (
        key: string,
        value: string,
        options: { condition?: "NX"; expiration?: { type: "EX"; value: number } }
      ) => {
        if (options.condition === "NX" && values.has(key)) return Promise.resolve(null);
        values.set(key, Number(value));
        if (options.expiration) ttls.set(key, options.expiration.value);
        return Promise.resolve("OK");
      }
    ),
  };

  return {
    client,
    values,
    ttls,
    expire: (key: string) => {
      values.delete(key);
      ttls.delete(key);
    },
  };
};

const useRedis = (fake: ReturnType<typeof createFakeRedis>) => {
  const client = fake.client as unknown as RedisClientType;
  vi.mocked(cache.getRedisClient).mockResolvedValue(client);
  vi.mocked(cache.runRedisOperation).mockImplementation(async (operation) => operation(client));
};

describe("countSurveyResponseForPostHog", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("a warm counter increments without counting responses", async () => {
    const fake = createFakeRedis();
    fake.values.set(KEY, 41);
    useRedis(fake);

    await expect(countSurveyResponseForPostHog(SURVEY_ID)).resolves.toBe(42);

    expect(getResponseCountBySurveyId).not.toHaveBeenCalled();
    expect(fake.values.get(KEY)).toBe(42);
  });

  test("each increment hands the script a 30-day TTL", async () => {
    const fake = createFakeRedis();
    fake.values.set(KEY, 7);
    fake.ttls.set(KEY, 5);
    useRedis(fake);

    await countSurveyResponseForPostHog(SURVEY_ID);

    expect(fake.client.eval).toHaveBeenCalledWith(expect.any(String), {
      keys: [KEY],
      arguments: ["2592000"],
    });
    expect(fake.ttls.get(KEY)).toBe(2_592_000);
  });

  test("a cold key counts once and seeds the counter; later jobs only increment", async () => {
    const fake = createFakeRedis();
    useRedis(fake);
    vi.mocked(getResponseCountBySurveyId).mockResolvedValue(9);

    await expect(countSurveyResponseForPostHog(SURVEY_ID)).resolves.toBe(9);
    await expect(countSurveyResponseForPostHog(SURVEY_ID)).resolves.toBe(10);
    await expect(countSurveyResponseForPostHog(SURVEY_ID)).resolves.toBe(11);

    expect(getResponseCountBySurveyId).toHaveBeenCalledTimes(1);
    expect(fake.client.set).toHaveBeenCalledWith(KEY, "9", {
      condition: "NX",
      expiration: { type: "EX", value: POSTHOG_RESPONSE_COUNT_TTL_SECONDS },
    });
    expect(fake.ttls.get(KEY)).toBe(POSTHOG_RESPONSE_COUNT_TTL_SECONDS);
  });

  test("two jobs racing on a cold key seed it once; the second increments", async () => {
    const fake = createFakeRedis();
    useRedis(fake);
    // Both responses exist by the time either job counts.
    vi.mocked(getResponseCountBySurveyId).mockResolvedValue(20);

    const results = await Promise.all([
      countSurveyResponseForPostHog(SURVEY_ID),
      countSurveyResponseForPostHog(SURVEY_ID),
    ]);

    expect(results.sort((a, b) => a - b)).toEqual([20, 21]);
    expect(fake.values.get(KEY)).toBe(21);
    const seeded = await Promise.all(fake.client.set.mock.results.map((result): unknown => result.value));
    expect(seeded.filter((reply) => reply === "OK")).toHaveLength(1);
  });

  test("after the key expires it reseeds from the count", async () => {
    const fake = createFakeRedis();
    useRedis(fake);
    vi.mocked(getResponseCountBySurveyId).mockResolvedValueOnce(3).mockResolvedValueOnce(250);

    await expect(countSurveyResponseForPostHog(SURVEY_ID)).resolves.toBe(3);
    fake.expire(KEY);

    await expect(countSurveyResponseForPostHog(SURVEY_ID)).resolves.toBe(250);
    expect(getResponseCountBySurveyId).toHaveBeenCalledTimes(2);
    expect(fake.values.get(KEY)).toBe(250);
  });

  test("without a Redis client it falls back to counting responses", async () => {
    vi.mocked(cache.getRedisClient).mockResolvedValue(null);
    vi.mocked(getResponseCountBySurveyId).mockResolvedValue(100);

    await expect(countSurveyResponseForPostHog(SURVEY_ID)).resolves.toBe(100);

    expect(cache.runRedisOperation).not.toHaveBeenCalled();
  });

  test("a failing Redis command falls back to counting responses", async () => {
    const fake = createFakeRedis();
    fake.client.eval.mockRejectedValue(new Error("redis timeout"));
    useRedis(fake);
    vi.mocked(getResponseCountBySurveyId).mockResolvedValue(12);

    await expect(countSurveyResponseForPostHog(SURVEY_ID)).resolves.toBe(12);
  });

  test("a failing response count on a cold key is thrown, not counted again", async () => {
    const fake = createFakeRedis();
    useRedis(fake);
    vi.mocked(getResponseCountBySurveyId).mockRejectedValue(new Error("pool exhausted"));

    await expect(countSurveyResponseForPostHog(SURVEY_ID)).rejects.toThrow("pool exhausted");

    expect(getResponseCountBySurveyId).toHaveBeenCalledTimes(1);
    expect(fake.values.has(KEY)).toBe(false);
  });
});
