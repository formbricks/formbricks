import type { TRendererCustomCss } from "@formbricks/types/custom-css";
import type { TResponseData } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";

/**
 * What the invite page receives when the open call opens its invite (ADR 0070, 0072): the survey without
 * its PIN and its stored custom CSS source, the compiled CSS, and the invite's Embedded Data the browser
 * reads, by storage key. An object, so what continuing an unfinished invite returns can be added beside it.
 */
export type TSurveyInviteOpenResource = {
  survey: TSurvey;
  customCss?: TRendererCustomCss;
  embeddedData: TResponseData;
};

export const serializeSurveyInviteOpen = ({
  survey,
  customCss,
  embeddedData,
}: {
  survey: TSurvey;
  customCss: TRendererCustomCss | undefined;
  embeddedData: TResponseData;
}): TSurveyInviteOpenResource => ({
  survey,
  ...(customCss ? { customCss } : {}),
  embeddedData,
});
