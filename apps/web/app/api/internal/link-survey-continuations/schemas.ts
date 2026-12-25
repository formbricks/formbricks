import { z } from "zod";
import { ZResponseLinkAnswers } from "@formbricks/types/responses";
import { GATE_TOKEN_MAX_LENGTH } from "@/modules/finish-later/lib/limits";

const ZGateToken = z.string().max(GATE_TOKEN_MAX_LENGTH).optional();

/** The link, and what passed its gates. The key is in the cookie. */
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
