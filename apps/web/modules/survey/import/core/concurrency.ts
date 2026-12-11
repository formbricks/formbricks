import "server-only";
import { ConcurrencyLimiter } from "@/app/lib/api/concurrency-limiter";
import { SURVEY_IMPORT_MAX_IN_FLIGHT, SURVEY_IMPORT_MAX_IN_FLIGHT_PER_USER } from "../limits";

/**
 * The imports in flight on this server process, one pool for every entry point: the editor's upload
 * (`/api/internal/surveys/import/stream`) and MCP's `import_survey_text` (ENG-7264). One per process: the
 * limit bounds what a pod spends on imports, and the per-user share keeps one user from taking every
 * slot, whichever way they import.
 */
export const surveyImportConcurrency = new ConcurrencyLimiter(SURVEY_IMPORT_MAX_IN_FLIGHT, {
  maxPerKey: SURVEY_IMPORT_MAX_IN_FLIGHT_PER_USER,
});
