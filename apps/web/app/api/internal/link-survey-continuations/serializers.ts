import type { TSurveyContinuedResponse } from "@formbricks/types/formbricks-surveys";
import type { TResponseData } from "@formbricks/types/responses";

/**
 * The earlier answers to continue, and the Embedded Data the browser reads (ADR 0095). `continuedResponse` is
 * null whenever there is nothing to continue, whatever the reason.
 */
export type TLinkSurveyContinuationResource = {
  continuedResponse: TSurveyContinuedResponse | null;
  embeddedData: TResponseData;
};

export const serializeLinkSurveyContinuation = (
  continued: { continuedResponse: TSurveyContinuedResponse; embeddedData: TResponseData } | null
): TLinkSurveyContinuationResource => ({
  continuedResponse: continued?.continuedResponse ?? null,
  embeddedData: continued?.embeddedData ?? {},
});
