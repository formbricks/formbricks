import { describe, expect, test } from "vitest";
import type { TCustomCssStored } from "@formbricks/types/custom-css";
import { isSurveyStylingApplied, resolveSurveyLook } from "./survey-look";

const stored = (css: string): TCustomCssStored => ({
  light: { source: css, compiled: css },
  dark: null,
  processorVersion: 1,
});

const workspaceCss = stored(".workspace{}");
const surveyCss = stored(".survey{}");
const workspaceLogo = { url: "https://cdn.example.com/workspace.png", bgColor: "#ffffff" };
const surveyLogo = { url: "https://cdn.example.com/survey.png" };

const workspace = (allowStyleOverwrite: boolean | null | undefined) => ({
  styling: { allowStyleOverwrite, brandColor: { light: "#111111" } },
  logo: workspaceLogo,
  customCss: workspaceCss,
});

const survey = (overwriteThemeStyling: boolean | null | undefined) => ({
  styling: { overwriteThemeStyling, brandColor: { light: "#222222" }, logo: surveyLogo },
  customCss: surveyCss,
  metadata: { ogImage: "https://cdn.example.com/preview.png" },
});

describe("resolveSurveyLook", () => {
  test("uses the workspace look when the workspace does not allow survey-level styling", () => {
    const input = { workspace: workspace(false), survey: survey(true) };
    const look = resolveSurveyLook(input);

    expect(look.styling).toBe(input.workspace.styling);
    expect(look.isSurveyStylingApplied).toBe(false);
    expect(look.logo).toBe(workspaceLogo);
    expect(look.customCss).toEqual({ workspace: workspaceCss, survey: null });
  });

  test("uses the workspace look when allowed but the survey does not use its own styling", () => {
    const input = { workspace: workspace(true), survey: survey(false) };
    const look = resolveSurveyLook(input);

    expect(look.styling).toBe(input.workspace.styling);
    expect(look.isSurveyStylingApplied).toBe(false);
    expect(look.customCss).toEqual({ workspace: workspaceCss, survey: null });
  });

  test("uses the survey's own look, and both CSS scopes, when allowed and the survey uses it", () => {
    const input = { workspace: workspace(true), survey: survey(true) };
    const look = resolveSurveyLook(input);

    expect(look.styling).toBe(input.survey.styling);
    expect(look.isSurveyStylingApplied).toBe(true);
    expect(look.logo).toBe(surveyLogo);
    expect(look.customCss).toEqual({ workspace: workspaceCss, survey: surveyCss });
  });

  test("treats a missing setting or survey styling as off", () => {
    expect(
      resolveSurveyLook({ workspace: workspace(undefined), survey: survey(true) }).isSurveyStylingApplied
    ).toBe(false);
    expect(
      resolveSurveyLook({ workspace: workspace(true), survey: survey(null) }).isSurveyStylingApplied
    ).toBe(false);
    const input = { workspace: workspace(true), survey: { styling: null } };
    expect(resolveSurveyLook(input).styling).toBe(input.workspace.styling);
  });

  test("falls back to the workspace logo when the applied survey styling has none", () => {
    const look = resolveSurveyLook({
      workspace: workspace(true),
      survey: { styling: { overwriteThemeStyling: true } },
    });

    expect(look.logo).toBe(workspaceLogo);
  });

  test("prefers a logo set in the workspace styling over the workspace logo, as the link page does", () => {
    const styledLogo = { url: "https://cdn.example.com/theme.png" };
    const look = resolveSurveyLook({
      workspace: { styling: { allowStyleOverwrite: false, logo: styledLogo }, logo: workspaceLogo },
      survey: { styling: null },
    });

    expect(look.logo).toBe(styledLogo);
  });

  test("has no logo, CSS, favicon or link preview image when none is set", () => {
    const look = resolveSurveyLook({ workspace: { styling: { allowStyleOverwrite: true } }, survey: {} });

    expect(look).toMatchObject({
      logo: null,
      customCss: { workspace: null, survey: null },
      faviconUrl: null,
      linkPreviewImage: null,
    });
  });

  test("takes the favicon from the organization and the link preview image from the survey", () => {
    const look = resolveSurveyLook({
      workspace: workspace(false),
      survey: survey(false),
      organizationWhitelabel: { faviconUrl: "https://cdn.example.com/favicon.ico" },
    });

    expect(look.faviconUrl).toBe("https://cdn.example.com/favicon.ico");
    expect(look.linkPreviewImage).toBe("https://cdn.example.com/preview.png");
  });
});

describe("isSurveyStylingApplied", () => {
  test("is on only when the workspace allows survey-level styling and the survey uses it", () => {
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
