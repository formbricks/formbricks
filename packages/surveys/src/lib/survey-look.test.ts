import { describe, expect, test } from "vitest";
import type { TRendererCustomCss } from "@formbricks/types/custom-css";
import type { SurveyContainerProps, TSurveyRendererLook } from "@formbricks/types/formbricks-surveys";
import { resolveSurveyLook } from "./survey-look";

const DEFAULT_KIT_CSS = { light: "@layer fb-workspace { #fbjs { color: red !important } }" };
const OTHER_KIT_CSS = { light: "@layer fb-workspace { #fbjs { color: green !important } }" };
const SURVEY_CSS = { light: "@layer fb-survey { #fbjs { color: blue !important } }" };

const HOST_STYLING = { brandColor: { light: "#111111" } };
const KIT_STYLING = { brandColor: { light: "#00ff00" } };

const look = (
  survey: Record<string, unknown>,
  customCss?: TRendererCustomCss,
  styling: unknown = HOST_STYLING,
  callerLook?: TSurveyRendererLook
) =>
  resolveSurveyLook({
    survey: { id: "s1", type: "app", languages: [], ...survey },
    styling,
    customCss,
    look: callerLook,
  } as unknown as Pick<SurveyContainerProps, "survey" | "styling" | "customCss" | "look">);

const POPUP_KIT_CSS = { light: "@layer fb-workspace { #fbjs { color: purple !important } }" };
const POPUP_LOOK: TSurveyRendererLook = {
  styling: {
    brandColor: { light: "#ff00ff" },
    cardArrangement: { linkSurveys: "simple", appSurveys: "casual" },
  },
  customCss: POPUP_KIT_CSS,
};
// A survey on its own kit, with Survey-level styling and CSS on.
const SURVEY_ON_OWN_KIT = {
  resolvedStyling: { ...KIT_STYLING, overwriteThemeStyling: true },
  brandKitCustomCss: OTHER_KIT_CSS,
  styling: { brandColor: { light: "#0000ff" }, overwriteThemeStyling: true },
};

describe("resolveSurveyLook", () => {
  test("prefers the survey's resolvedStyling over the styling the host passed", () => {
    expect(look({ resolvedStyling: KIT_STYLING }).styling).toBe(KIT_STYLING);
  });

  test("keeps the host styling when the server sent no resolvedStyling", () => {
    expect(look({}).styling).toBe(HOST_STYLING);
  });

  test("replaces the workspace CSS with the survey's brandKitCustomCss and keeps the survey scope", () => {
    const result = look(
      { brandKitCustomCss: OTHER_KIT_CSS },
      { workspace: DEFAULT_KIT_CSS, survey: SURVEY_CSS }
    );

    expect(result.customCss).toEqual({ workspace: OTHER_KIT_CSS, survey: SURVEY_CSS });
  });

  test("a null brandKitCustomCss removes the default kit's CSS the host passed", () => {
    const result = look({ brandKitCustomCss: null }, { workspace: DEFAULT_KIT_CSS, survey: SURVEY_CSS });

    expect(result.customCss).toEqual({ workspace: null, survey: SURVEY_CSS });
  });

  test("applies brandKitCustomCss even when the host passed no customCss", () => {
    expect(look({ brandKitCustomCss: OTHER_KIT_CSS }).customCss).toEqual({ workspace: OTHER_KIT_CSS });
  });

  test("keeps the host's customCss untouched when brandKitCustomCss is absent", () => {
    const host = { workspace: DEFAULT_KIT_CSS, survey: SURVEY_CSS };

    expect(look({}, host).customCss).toBe(host);
    expect(look({}).customCss).toBeUndefined();
  });

  test("is idempotent for js-core, which already passes the same values", () => {
    const host = { workspace: OTHER_KIT_CSS, survey: SURVEY_CSS };
    const result = look(
      { resolvedStyling: KIT_STYLING, brandKitCustomCss: OTHER_KIT_CSS },
      host,
      KIT_STYLING
    );

    expect(result.styling).toBe(KIT_STYLING);
    expect(result.customCss).toEqual(host);
  });

  test("never reads the survey's own customCss", () => {
    expect(look({ customCss: SURVEY_CSS }).customCss).toBeUndefined();
  });

  describe("with a look the caller passes (ADR 0107)", () => {
    test("draws in the caller's styling, not the survey's own kit or Survey-level styling", () => {
      const result = look(SURVEY_ON_OWN_KIT, { workspace: DEFAULT_KIT_CSS }, KIT_STYLING, POPUP_LOOK);

      expect(result.styling).toEqual(POPUP_LOOK.styling);
    });

    test("applies only the caller's kit CSS: no survey kit CSS, no host workspace CSS, no survey CSS", () => {
      const result = look(
        SURVEY_ON_OWN_KIT,
        { workspace: DEFAULT_KIT_CSS, survey: SURVEY_CSS },
        KIT_STYLING,
        POPUP_LOOK
      );

      expect(result.customCss).toEqual({ workspace: POPUP_KIT_CSS });
    });

    test("a look without CSS removes every CSS the survey or the host would have applied", () => {
      const result = look(
        SURVEY_ON_OWN_KIT,
        { workspace: DEFAULT_KIT_CSS, survey: SURVEY_CSS },
        KIT_STYLING,
        { ...POPUP_LOOK, customCss: null }
      );

      expect(result.customCss).toEqual({ workspace: null });
    });

    test("whether the progress bar shows stays the survey's setting", () => {
      const hidden = look(
        { resolvedStyling: { ...KIT_STYLING, hideProgressBar: true } },
        undefined,
        HOST_STYLING,
        { ...POPUP_LOOK, styling: { ...POPUP_LOOK.styling, hideProgressBar: false } }
      );
      const shown = look({ resolvedStyling: KIT_STYLING }, undefined, HOST_STYLING, {
        ...POPUP_LOOK,
        styling: { ...POPUP_LOOK.styling, hideProgressBar: true },
      });

      expect(hidden.styling.hideProgressBar).toBe(true);
      expect(shown.styling.hideProgressBar).toBeFalsy();
    });

    test("reads the progress bar setting from the host styling when the server sent no resolvedStyling", () => {
      const result = look({}, undefined, { ...HOST_STYLING, hideProgressBar: true }, POPUP_LOOK);

      expect(result.styling.hideProgressBar).toBe(true);
    });
  });
});
