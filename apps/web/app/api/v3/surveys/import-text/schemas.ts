import { z } from "zod";
import { SURVEY_IMPORT_AI_MAX_SOURCE_CHARS } from "@/modules/survey/import/limits";

/**
 * The most questionnaire text one `import_survey_text` call takes: the document import's own ceiling on
 * the text it may send the AI (`SURVEY_IMPORT_AI_MAX_SOURCE_CHARS`, ~60k tokens), past which the lane
 * refuses before any AI call anyway. Checked at the boundary, before the text is read, so an oversized
 * call costs nothing; it is far past a long questionnaire (a 150-question one is about 40k characters)
 * and fits the MCP request body limit (2 MiB) at any encoding.
 */
export const V3_SURVEY_IMPORT_TEXT_MAX_CHARS = SURVEY_IMPORT_AI_MAX_SOURCE_CHARS;

/**
 * How long one `import_survey_text` call may plan before it is stopped (ENG-7264 C), stretched by
 * `AI_TIMEOUT_MULTIPLIER` like every AI timeout. An MCP call is one request with no progress stream, and
 * MCP clients commonly give up on a tool call after 60 s (the TypeScript SDK's default request timeout),
 * so the plan has to finish inside that or its spend is wasted on an answer nobody reads. The document
 * lane sizes its AI calls to the time left and leaves what does not fit unplanned, named in the report,
 * so a long questionnaire comes back as a partial draft rather than as a failure. The editor's upload
 * keeps the full `SURVEY_IMPORT_DEADLINE_MS`, since it streams progress.
 */
export const V3_SURVEY_IMPORT_TEXT_DEADLINE_MS = 55_000;

/** Characters of the survey name a caller may suggest; the draft's name is capped again when built. */
export const V3_SURVEY_IMPORT_TEXT_NAME_MAX_CHARS = 200;

export const ZV3SurveyImportTextBody = z
  .object({
    workspaceId: z.cuid2(),
    text: z.string().trim().min(1).max(V3_SURVEY_IMPORT_TEXT_MAX_CHARS),
    name: z.string().trim().min(1).max(V3_SURVEY_IMPORT_TEXT_NAME_MAX_CHARS).optional(),
  })
  .strict();

export type TV3SurveyImportTextBody = z.infer<typeof ZV3SurveyImportTextBody>;
