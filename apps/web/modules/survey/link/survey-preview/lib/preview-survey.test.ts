import { describe, expect, test } from "vitest";
import type { TLinkSurvey } from "@/modules/survey/link/lib/data";
import { resolvePreviewLanguage, toPreviewSurvey } from "./preview-survey";

const language = (code: string, flags: { default?: boolean; enabled?: boolean; alias?: string } = {}) => ({
  default: flags.default ?? false,
  enabled: flags.enabled ?? true,
  language: { id: code, code, alias: flags.alias ?? null, workspaceId: "ws" },
});

const survey = {
  id: "survey",
  name: "Delivery feedback",
  type: "link",
  autoSelectLanguage: true,
  showLanguageSwitch: false,
  languages: [
    language("en-US", { default: true }),
    language("de-DE"),
    language("pt-PT", { enabled: false, alias: "portuguese" }),
  ],
  pin: "4711",
  customCss: { source: ".secret-source {}" },
  customHeadScripts: "<script>secretTracker()</script>",
  segment: { id: "seg", title: "Secret segment", filters: [{ id: "f" }] },
  triggers: [{ actionClass: { name: "Secret action" } }],
  singleUse: { enabled: true, isEncrypted: true, heading: "Secret single use" },
  surveyClosedMessage: { heading: "Secret closed message" },
  recaptcha: { enabled: true, threshold: 0.5 },
  isVerifyEmailEnabled: true,
  followUps: [{ id: "Secret follow-up" }],
  createdBy: "secret-user",
} as unknown as TLinkSurvey;

const start = (lang: string | string[] | undefined, acceptedLanguages: string[] = []) =>
  resolvePreviewLanguage({ survey, lang, acceptedLanguages });

describe("resolvePreviewLanguage", () => {
  test("?lang= opens a language that is off for respondents, by code, base code or alias", () => {
    expect(start("pt-PT")).toBe("pt-PT");
    expect(start("pt")).toBe("pt-PT");
    expect(start("portuguese")).toBe("pt-PT");
  });

  test("?lang= for the default language opens the default content", () => {
    expect(start("en-US")).toBe("default");
  });

  test("without ?lang= the browser's language opens only when respondents would get it", () => {
    expect(start(undefined, ["de-DE"])).toBe("de-DE");
    expect(start(undefined, ["pt-PT"])).toBe("default");
  });

  test("an unknown or repeated ?lang= falls back to the live rule", () => {
    expect(start("fr", ["de-DE"])).toBe("de-DE");
    expect(start(["pt-PT", "de-DE"])).toBe("default");
  });
});

describe("toPreviewSurvey", () => {
  test("lists every language and shows the switch", () => {
    const preview = toPreviewSurvey(survey);
    expect(preview.languages.map(({ language: { code }, enabled }) => [code, enabled])).toEqual([
      ["en-US", true],
      ["de-DE", true],
      ["pt-PT", true],
    ]);
    expect(preview.showLanguageSwitch).toBe(true);
  });

  test("shows no switch for a survey in one language", () => {
    const [english] = survey.languages;
    expect(toPreviewSurvey({ ...survey, languages: [english] }).showLanguageSwitch).toBe(false);
  });

  test("carries nothing the page source must not show", () => {
    const sent = JSON.stringify(toPreviewSurvey(survey)).toLowerCase();
    expect(sent).not.toContain("secret");
    expect(sent).not.toContain("4711");
  });

  test("carries nothing that would keep a reviewer out", () => {
    expect(toPreviewSurvey(survey)).toMatchObject({
      pin: null,
      singleUse: null,
      isVerifyEmailEnabled: false,
      recaptcha: null,
    });
  });
});
