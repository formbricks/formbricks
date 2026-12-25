import { z } from "zod";
import { ZResponseLinkAnswers } from "@formbricks/types/responses";

/** Both tokens are signed JWTs we made ourselves; the bound only keeps a caller from sending more. */
const ZGateToken = z.string().max(4096).optional();

/** `POST /api/internal/link-survey-continuations`: the link, and what passed its gates. The key is in the cookie. */
export const ZLinkSurveyContinuationBody = z
  .object({
    surveyId: z.cuid2(),
    distributionId: z.cuid2(),
    pinAuthToken: ZGateToken,
    verifyToken: ZGateToken,
    /** On an email embed's link, the answers it brings, to tell a new click from a reload. */
    linkAnswers: ZResponseLinkAnswers,
  })
  .strict();

export type TLinkSurveyContinuationBody = z.infer<typeof ZLinkSurveyContinuationBody>;
