import type { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";

type TSurveyLookProps = Pick<SurveyContainerProps, "survey" | "styling" | "customCss">;

/**
 * The theme and kit CSS a survey renders with, preferring what the server resolved for the survey's own
 * brand kit (ADR-0065) over what the host passed.
 *
 * A host picks the Workspace default kit's look from the workspace settings; a survey on another kit
 * would then render with the wrong theme. The server therefore sends the survey's `resolvedStyling` and,
 * for a kit other than the default, its `brandKitCustomCss` inside the survey object. Reading them here
 * fixes every SDK that forwards the raw survey JSON (React Native, Flutter, native) without an SDK
 * release, the way `overlayAppearance` reaches them. js-core already passes the same values, so for it
 * this changes nothing.
 *
 * Only these two server-resolved fields are read from the survey. The survey's own `customCss` stays
 * ignored (ENG-3552): the host's `customCss.survey` is the only source of it.
 */
export const resolveSurveyLook = ({
  survey,
  styling,
  customCss,
}: TSurveyLookProps): Pick<SurveyContainerProps, "styling" | "customCss"> => {
  const { resolvedStyling, brandKitCustomCss } = survey;

  return {
    styling: resolvedStyling ?? styling,
    // `undefined`: default kit or an older server, the host's workspace CSS stands. `null`: the survey's
    // kit has no CSS, so the default kit's must not show either.
    customCss: brandKitCustomCss === undefined ? customCss : { ...customCss, workspace: brandKitCustomCss },
  };
};
