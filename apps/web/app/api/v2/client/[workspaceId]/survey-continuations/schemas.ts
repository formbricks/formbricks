import { z } from "zod";
import { ZId } from "@formbricks/types/common";

/** Far above the two short strings the call sends. Anyone can send one, so far below the 2 MB default. */
export const SURVEY_CONTINUATION_BODY_LIMIT_BYTES = 16 * 1024;

/** A key is a response ID, a dot and 43 characters. */
const CONTINUE_KEY_MAX_LENGTH = 128;

/** `POST /api/v2/client/{workspaceId}/survey-continuations`: the survey and the key this browser holds for it. */
export const ZSurveyContinuationBody = z
  .object({
    surveyId: ZId,
    key: z.string().min(1).max(CONTINUE_KEY_MAX_LENGTH),
  })
  .strict();

export type TSurveyContinuationBody = z.infer<typeof ZSurveyContinuationBody>;
