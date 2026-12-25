import { z } from "zod";

/** `POST /api/internal/link-survey-restarts`: the link. The key is in the cookie. */
export const ZLinkSurveyRestartBody = z.object({ distributionId: z.cuid2() }).strict();

export type TLinkSurveyRestartBody = z.infer<typeof ZLinkSurveyRestartBody>;
