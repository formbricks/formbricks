import { describe, expect, test } from "vitest";
import type { TCustomCssStored } from "@formbricks/types/custom-css";
import { hasVisibleSurveyLogo, isSurveyStylingApplied, resolveSurveyLook } from "./survey-look";

const stored = (css: string): TCustomCssStored => ({
  light: { source: css, compiled: css },
  dark: null,
  processorVersion: 1,
});

const kitCss = stored(".kit{}");
const surveyCss = stored(".survey{}");
const kitLogo = { url: "https://cdn.example.com/kit.png", bgColor: "#ffffff" };
const surveyLogo = { url: "https://cdn.example.com/survey.png" };

const kit = (allowStyleOverwrite: boolean | null | undefined) => ({
  styling: { allowStyleOverwrite, brandColor: { light: "#111111" } },
  logo: kitLogo,
  customCss: kitCss,
});

const survey = (overwriteThemeStyling: boolean | null | undefined) => ({
  styling: { overwriteThemeStyling, brandColor: { light: "#222222" }, logo: surveyLogo },
  customCss: surveyCss,
  metadata: { ogImage: "https://cdn.example.com/preview.png" },
});

describe("hasVisibleSurveyLogo", () => {
  test("an empty survey logo URL still leaves the kit logo visible unless logos are hidden", () => {
    const styling = { logo: { url: "" } };
    expect(hasVisibleSurveyLogo(styling, kitLogo)).toBe(true);
    expect(hasVisibleSurveyLogo(styling, null)).toBe(false);
    expect(hasVisibleSurveyLogo({ ...styling, isLogoHidden: true }, kitLogo)).toBe(false);
  });
});

describe("resolveSurveyLook", () => {
  test("uses the kit look when the survey's brand kit is locked (ADR-0067)", () => {
    const input = { kit: kit(false), survey: survey(true) };
    const look = resolveSurveyLook(input);

    expect(look.styling).toBe(input.kit.styling);
    expect(look.isSurveyStylingApplied).toBe(false);
    expect(look.logo).toBe(kitLogo);
    expect(look.customCss).toEqual({ kit: kitCss, survey: null });
    // Ignored, not deleted: the survey keeps its own styling, logo and CSS for when the kit unlocks.
    expect(input.survey).toEqual(survey(true));
  });

  test("uses the kit look when the kit allows survey-level styling but the survey does not use its own styling", () => {
    const input = { kit: kit(true), survey: survey(false) };
    const look = resolveSurveyLook(input);

    expect(look.styling).toBe(input.kit.styling);
    expect(look.isSurveyStylingApplied).toBe(false);
    expect(look.customCss).toEqual({ kit: kitCss, survey: null });
  });

  test("uses the survey's own look, and both CSS scopes, when allowed and the survey uses it", () => {
    const input = { kit: kit(true), survey: survey(true) };
    const look = resolveSurveyLook(input);

    expect(look.styling).toBe(input.survey.styling);
    expect(look.isSurveyStylingApplied).toBe(true);
    expect(look.logo).toBe(surveyLogo);
    expect(look.customCss).toEqual({ kit: kitCss, survey: surveyCss });
  });

  test("treats a missing setting or survey styling as off", () => {
    expect(resolveSurveyLook({ kit: kit(undefined), survey: survey(true) }).isSurveyStylingApplied).toBe(
      false
    );
    expect(resolveSurveyLook({ kit: kit(true), survey: survey(null) }).isSurveyStylingApplied).toBe(false);
    const input = { kit: kit(true), survey: { styling: null } };
    expect(resolveSurveyLook(input).styling).toBe(input.kit.styling);
  });

  test("falls back to the kit logo when the applied survey styling has none", () => {
    const look = resolveSurveyLook({
      kit: kit(true),
      survey: { styling: { overwriteThemeStyling: true } },
    });

    expect(look.logo).toBe(kitLogo);
  });

  test("prefers a logo set in the kit styling over the kit logo, as the link page does", () => {
    const styledLogo = { url: "https://cdn.example.com/theme.png" };
    const look = resolveSurveyLook({
      kit: { styling: { allowStyleOverwrite: false, logo: styledLogo }, logo: kitLogo },
      survey: { styling: null },
    });

    expect(look.logo).toBe(styledLogo);
  });

  test("has no logo, CSS, favicon or link preview image when none is set", () => {
    const look = resolveSurveyLook({ kit: { styling: { allowStyleOverwrite: true } }, survey: {} });

    expect(look).toMatchObject({
      logo: null,
      customCss: { kit: null, survey: null },
      faviconUrl: null,
      linkPreviewImage: null,
    });
  });

  test("takes the favicon and link preview image from the survey's kit when branding can be removed", () => {
    const look = resolveSurveyLook({
      kit: {
        ...kit(false),
        faviconUrl: "https://cdn.example.com/aeg.ico",
        linkPreviewImageUrl: "https://cdn.example.com/aeg-preview.png",
      },
      survey: { styling: null },
      isBrandingRemovable: true,
    });

    expect(look.faviconUrl).toBe("https://cdn.example.com/aeg.ico");
    expect(look.linkPreviewImage).toBe("https://cdn.example.com/aeg-preview.png");
  });

  test("prefers the survey's own link preview image over the kit's", () => {
    const look = resolveSurveyLook({
      kit: { ...kit(false), linkPreviewImageUrl: "https://cdn.example.com/aeg-preview.png" },
      survey: survey(false),
      isBrandingRemovable: true,
    });

    expect(look.linkPreviewImage).toBe("https://cdn.example.com/preview.png");
  });

  test("ignores the kit's stored favicon and link preview image without remove-branding (ENG-7667)", () => {
    const input = {
      kit: {
        ...kit(false),
        faviconUrl: "https://cdn.example.com/aeg.ico",
        linkPreviewImageUrl: "https://cdn.example.com/aeg-preview.png",
      },
      survey: { styling: null },
    };

    expect(resolveSurveyLook({ ...input, isBrandingRemovable: false })).toMatchObject({
      faviconUrl: null,
      linkPreviewImage: null,
    });
    // Off unless the caller checked the plan.
    expect(resolveSurveyLook(input)).toMatchObject({ faviconUrl: null, linkPreviewImage: null });
    // The survey's own image is not a branding feature: it still shows.
    expect(
      resolveSurveyLook({ ...input, survey: survey(false), isBrandingRemovable: false }).linkPreviewImage
    ).toBe("https://cdn.example.com/preview.png");
  });
});

describe("resolveSurveyLook logo placement (ENG-7668)", () => {
  test("places the logo where the kit says", () => {
    const look = resolveSurveyLook({ kit: { ...kit(false), logoPlacement: "card" }, survey: survey(false) });

    expect(look.logoPlacement).toBe("card");
  });

  test("uses the kit's placement for a logo set by the survey's own styling", () => {
    const look = resolveSurveyLook({
      kit: { ...kit(true), logoPlacement: "topRight" },
      survey: survey(true),
    });

    expect(look.logo).toBe(surveyLogo);
    expect(look.logoPlacement).toBe("topRight");
  });

  test("keeps today's top left when the kit names no placement", () => {
    expect(resolveSurveyLook({ kit: kit(false), survey: survey(false) }).logoPlacement).toBe("topLeft");
  });
});

describe("isSurveyStylingApplied", () => {
  test("is on only when the kit allows survey-level styling and the survey uses it", () => {
    expect(isSurveyStylingApplied({ allowStyleOverwrite: true }, { overwriteThemeStyling: true })).toBe(true);
    expect(isSurveyStylingApplied({ allowStyleOverwrite: true }, { overwriteThemeStyling: false })).toBe(
      false
    );
    expect(isSurveyStylingApplied({ allowStyleOverwrite: false }, { overwriteThemeStyling: true })).toBe(
      false
    );
    expect(isSurveyStylingApplied({ allowStyleOverwrite: null }, null)).toBe(false);
  });
});
