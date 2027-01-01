import { z } from "zod";
import { ZId } from "@formbricks/types/common";
import { CONTINUE_KEY_MAX_LENGTH } from "@/modules/finish-later/lib/limits";

/** `survey-restarts`: the survey and the key this browser or app holds for it. */
export const ZSurveyRestartBody = z
  .object({
    surveyId: ZId,
    key: z.string().min(1).max(CONTINUE_KEY_MAX_LENGTH),
  })
  .strict();

/**
 * `survey-continuations`: a website only calls it with a key. A mobile app always asks for a secret too, for the
 * response the survey creates when there is nothing to continue.
 */
export const ZSurveyContinuationBody = ZSurveyRestartBody.partial({ key: true })
  .extend({ requestSecret: z.literal(true).optional() })
  .refine(({ key, requestSecret }) => key !== undefined || requestSecret, {
    message: "Needs a key or requestSecret",
  });

export type TSurveyContinuationBody = z.infer<typeof ZSurveyContinuationBody>;
