import { z } from "zod";
import { V3_SURVEY_NAME_MAX_CHARS } from "./name-limit";

export const ZV3SurveyName = z.string().trim().min(1, "Survey name is required");

/** The PATCH name: bounded, see {@link V3_SURVEY_NAME_MAX_CHARS}. */
export const ZV3PatchSurveyName = ZV3SurveyName.refine(
  (name) => z.util.codePointLength(name) <= V3_SURVEY_NAME_MAX_CHARS,
  {
    message: `Survey name must be at most ${String(V3_SURVEY_NAME_MAX_CHARS)} characters`,
    params: { code: "limit_exceeded" },
  }
);
