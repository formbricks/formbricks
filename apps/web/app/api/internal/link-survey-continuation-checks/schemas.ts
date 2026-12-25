import { z } from "zod";
import { RESPONSE_ID_MAX_LENGTH } from "@/modules/finish-later/lib/limits";

/** The link, and the response its first save created. */
export const ZLinkSurveyContinuationCheckBody = z
  .object({ distributionId: z.cuid2(), responseId: z.string().max(RESPONSE_ID_MAX_LENGTH) })
  .strict();

export type TLinkSurveyContinuationCheckBody = z.infer<typeof ZLinkSurveyContinuationCheckBody>;
