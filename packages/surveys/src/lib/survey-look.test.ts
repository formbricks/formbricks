import { describe, expect, test } from "vitest";
import type { TRendererCustomCss } from "@formbricks/types/custom-css";
import type { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { resolveSurveyLook } from "./survey-look";

const DEFAULT_KIT_CSS = { light: "@layer fb-workspace { #fbjs { color: red !important } }" };
const OTHER_KIT_CSS = { light: "@layer fb-workspace { #fbjs { color: green !important } }" };
const SURVEY_CSS = { light: "@layer fb-survey { #fbjs { color: blue !important } }" };

const HOST_STYLING = { brandColor: { light: "#111111" } };
const KIT_STYLING = { brandColor: { light: "#00ff00" } };

const look = (
  survey: Record<string, unknown>,
  customCss?: TRendererCustomCss,
  styling: unknown = HOST_STYLING
) =>
  resolveSurveyLook({
    survey: { id: "s1", type: "app", languages: [], ...survey },
    styling,
    customCss,
  } as unknown as Pick<SurveyContainerProps, "survey" | "styling" | "customCss">);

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
});
