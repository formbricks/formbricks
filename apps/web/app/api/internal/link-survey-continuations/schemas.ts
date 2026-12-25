import { z } from "zod";

/** Both tokens are signed JWTs we made ourselves; the bound only keeps a caller from sending more. */
const ZGateToken = z.string().max(4096).optional();

/** `POST /api/internal/link-survey-continuations`: the link, and what passed its gates. The key is in the cookie. */
export const ZLinkSurveyContinuationBody = z
  .object({
    surveyId: z.cuid2(),
    distributionId: z.cuid2(),
    pinAuthToken: ZGateToken,
    verifyToken: ZGateToken,
  })
  .strict();

export type TLinkSurveyContinuationBody = z.infer<typeof ZLinkSurveyContinuationBody>;
