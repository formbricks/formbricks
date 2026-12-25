import { z } from "zod";
import { ZId } from "@formbricks/types/common";
import { CONTINUE_KEY_MAX_LENGTH } from "@/modules/finish-later/lib/limits";

/** `survey-continuations` and `survey-restarts`: the survey and the key this browser holds for it. */
export const ZSurveyContinuationBody = z
  .object({
    surveyId: ZId,
    key: z.string().min(1).max(CONTINUE_KEY_MAX_LENGTH),
  })
  .strict();

export type TSurveyContinuationBody = z.infer<typeof ZSurveyContinuationBody>;
