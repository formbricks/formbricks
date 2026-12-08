import { ConcurrencyLimiter } from "@/app/lib/api/concurrency-limiter";
import { SURVEY_IMPORT_MAX_IN_FLIGHT, SURVEY_IMPORT_MAX_IN_FLIGHT_PER_USER } from "../limits";

/**
 * One per server process, shared by every upload route (ENG-6846): the limit bounds what a pod spends on
 * uploads, and the per-user share keeps one user from taking every slot. The translations preview parses a
 * workbook with the import's reader and spends the same memory, so it shares the pool instead of adding a
 * second one to the budget the limits were measured for.
 */
export const surveyUploadConcurrency = new ConcurrencyLimiter(SURVEY_IMPORT_MAX_IN_FLIGHT, {
  maxPerKey: SURVEY_IMPORT_MAX_IN_FLIGHT_PER_USER,
});
