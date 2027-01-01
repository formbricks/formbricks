import { z } from "zod";

/** The link, and the response on screen. The key is in the cookie. */
export const ZLinkSurveyRestartBody = z.object({ distributionId: z.cuid2(), responseId: z.cuid2() }).strict();

export type TLinkSurveyRestartBody = z.infer<typeof ZLinkSurveyRestartBody>;
