import { z } from "zod";

/** `POST /api/internal/link-survey-continuation-checks`: the link, and the response its first save created. */
export const ZLinkSurveyContinuationCheckBody = z
  .object({ distributionId: z.cuid2(), responseId: z.string().max(64) })
  .strict();

export type TLinkSurveyContinuationCheckBody = z.infer<typeof ZLinkSurveyContinuationCheckBody>;
