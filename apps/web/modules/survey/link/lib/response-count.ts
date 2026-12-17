import "server-only";
import { cache as reactCache } from "react";
import { createCacheKey } from "@formbricks/cache";
import { cache } from "@/lib/cache";
import { getResponseCountBySurveyId } from "@/modules/survey/lib/response";

/**
 * How long a link page may show a response count before it is counted again (ENG-3774). The count is only a
 * "N people responded" hint on the welcome card, so a minute behind is fine.
 */
export const LINK_SURVEY_RESPONSE_COUNT_TTL_MS = 60 * 1000;

/**
 * The response count a public link page (/s, /c) shows on its welcome card. Every view of the page reads it,
 * so after an email blast an uncached `COUNT(*)` would run once per click over every response of the survey.
 * Cached per survey for {@link LINK_SURVEY_RESPONSE_COUNT_TTL_MS}; nothing invalidates it, the TTL is the bound.
 * Pages that need the exact count (editor, summary) keep calling `getResponseCountBySurveyId`.
 */
export const getLinkSurveyResponseCount = reactCache(
  (surveyId: string): Promise<number> =>
    cache.withCache(
      () => getResponseCountBySurveyId(surveyId),
      createCacheKey.response.countBySurveyId(surveyId),
      LINK_SURVEY_RESPONSE_COUNT_TTL_MS
    )
);
