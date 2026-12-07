import { beforeEach, describe, expect, test, vi } from "vitest";
import { createCacheKey } from "@formbricks/cache";
import { cache } from "@/lib/cache";
import { getResponseCountBySurveyId } from "@/modules/survey/lib/response";
import { LINK_SURVEY_RESPONSE_COUNT_TTL_MS, getLinkSurveyResponseCount } from "./response-count";

vi.mock("server-only", () => ({}));
vi.mock("react", () => ({ cache: vi.fn((fn) => fn) }));
vi.mock("@/lib/cache", () => ({ cache: { withCache: vi.fn() } }));
vi.mock("@/modules/survey/lib/response", () => ({ getResponseCountBySurveyId: vi.fn() }));

describe("getLinkSurveyResponseCount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(cache.withCache).mockImplementation(async (fn) => fn());
  });

  test("caches the count per survey for 60 seconds, so each page view doesn't recount the survey", async () => {
    vi.mocked(getResponseCountBySurveyId).mockResolvedValue(42);

    await expect(getLinkSurveyResponseCount("survey-1")).resolves.toBe(42);

    expect(LINK_SURVEY_RESPONSE_COUNT_TTL_MS).toBe(60_000);
    expect(cache.withCache).toHaveBeenCalledWith(
      expect.any(Function),
      createCacheKey.response.countBySurveyId("survey-1"),
      60_000
    );
    expect(getResponseCountBySurveyId).toHaveBeenCalledWith("survey-1");
  });

  test("serves a cached count without counting again", async () => {
    vi.mocked(cache.withCache).mockResolvedValue(7);

    await expect(getLinkSurveyResponseCount("survey-1")).resolves.toBe(7);

    expect(getResponseCountBySurveyId).not.toHaveBeenCalled();
  });
});
