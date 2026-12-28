import type { TRendererCustomCss } from "@formbricks/types/custom-css";
import type { TSurveyContinuedResponse } from "@formbricks/types/formbricks-surveys";
import type { TResponseData } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";

/**
 * What the invite page receives when the open call opens its invite (ADR 0093, 0095, 0090): the survey
 * without its PIN and its stored custom CSS source, the compiled CSS, the invite's Embedded Data the
 * browser reads, by storage key, and for an unfinished invite the earlier answers it continues. With the
 * invite's Link (ADR 0116), which the page sends with its display; an invite made before distributions has
 * none and its display counts under the Survey link.
 */
export type TSurveyInviteOpenResource = {
  survey: TSurvey;
  customCss?: TRendererCustomCss;
  embeddedData: TResponseData;
  continuedResponse?: TSurveyContinuedResponse;
  distributionId?: string;
};

export const serializeSurveyInviteOpen = ({
  survey,
  customCss,
  embeddedData,
  continuedResponse,
  distributionId,
}: {
  survey: TSurvey;
  customCss: TRendererCustomCss | undefined;
  embeddedData: TResponseData;
  continuedResponse: TSurveyContinuedResponse | null;
  distributionId: string | null;
}): TSurveyInviteOpenResource => ({
  survey,
  ...(customCss ? { customCss } : {}),
  embeddedData,
  ...(continuedResponse ? { continuedResponse } : {}),
  ...(distributionId ? { distributionId } : {}),
});
