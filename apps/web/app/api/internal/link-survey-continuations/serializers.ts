import type { TSurveyContinuedResponse } from "@formbricks/types/formbricks-surveys";
import type { TResponseData } from "@formbricks/types/responses";

/**
 * The earlier answers to continue, and the Embedded Data the browser reads (ADR 0095). `continuedResponse` is
 * null whenever there is nothing to continue, whatever the reason. `applyLinkAnswers`: the link's own answers are
 * a new click's and replace the earlier ones.
 */
export type TLinkSurveyContinuationResource = {
  continuedResponse: TSurveyContinuedResponse | null;
  embeddedData: TResponseData;
  applyLinkAnswers: boolean;
};

export const serializeLinkSurveyContinuation = (
  continued: { continuedResponse: TSurveyContinuedResponse; embeddedData: TResponseData } | null,
  isNewClick: boolean
): TLinkSurveyContinuationResource => ({
  continuedResponse: continued?.continuedResponse ?? null,
  embeddedData: continued?.embeddedData ?? {},
  applyLinkAnswers: continued !== null && isNewClick,
});
