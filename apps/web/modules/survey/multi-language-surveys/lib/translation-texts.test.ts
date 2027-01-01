import { createSurvey } from "./__mocks__/utils-fixtures";
import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { fillTranslations, toTranslationTexts, withTranslation } from "./translation-texts";
import { extractTranslatableStrings, hasTextInLanguage, removeLanguageKeysFromSurvey } from "./utils";

const t = ((key: string) => key) as unknown as TFunction;
const HEADLINE = "blocks.0.elements.0.headline";
const SUBHEADER = "blocks.0.elements.0.subheader";

const makeSurvey = (german?: string): TSurvey =>
  createSurvey({
    languages: [
      { default: true, enabled: true, language: { code: "en-US" } },
      { default: false, enabled: true, language: { code: "de-DE" } },
    ],
    blocks: [
      {
        id: "block-1",
        name: "Block 1",
        elements: [
          {
            id: "q1",
            type: TSurveyElementTypeEnum.OpenText,
            headline: { default: "How are you?", ...(german === undefined ? {} : { "de-DE": german }) },
            subheader: { default: "Be honest" },
            required: true,
          },
        ],
      },
    ],
  });

const element = (survey: TSurvey) => survey.blocks[0].elements[0];

describe("toTranslationTexts", () => {
  test("puts a question's texts under its position and headline", () => {
    const headline = toTranslationTexts(extractTranslatableStrings(makeSurvey("Wie geht's?"), t)).find(
      ({ key }) => key === HEADLINE
    );
    expect(headline).toMatchObject({
      group: { id: "q1", label: "How are you?" },
      original: "How are you?",
      translations: { "de-DE": "Wie geht's?" },
    });
  });
});

describe("withTranslation", () => {
  test("writes one language and leaves the survey it was given alone", () => {
    const survey = makeSurvey();
    const headline = extractTranslatableStrings(survey, t).find(({ path }) => path === HEADLINE);
    if (!headline) throw new Error("no headline");
    const next = withTranslation(survey, headline, "de-DE", "Hallo");
    expect(element(next).headline).toEqual({ default: "How are you?", "de-DE": "Hallo" });
    expect(element(survey).headline).toEqual({ default: "How are you?" });
  });
});

describe("fillTranslations", () => {
  const result = { key: HEADLINE, original: "How are you?", value: "Wie geht es dir?" };

  test("fills a text that is still empty", () => {
    expect(element(fillTranslations(makeSurvey(""), "de-DE", [result], t)).headline["de-DE"]).toBe(
      "Wie geht es dir?"
    );
  });

  test("never replaces a translation, nor fills a text reworded since it was sent", () => {
    const filled = fillTranslations(
      makeSurvey("Von Hand"),
      "de-DE",
      [result, { key: SUBHEADER, original: "Old wording", value: "Alt" }],
      t
    );
    expect(element(filled).headline["de-DE"]).toBe("Von Hand");
    expect(element(filled).subheader).toEqual({ default: "Be honest" });
  });

  test("ignores a language removed in the meantime", () => {
    const survey = makeSurvey("");
    expect(fillTranslations(survey, "fr-FR", [result], t)).toBe(survey);
  });
});

describe("hasTextInLanguage", () => {
  test.each<[string, Partial<TSurvey>]>([
    [
      "a disabled welcome card",
      {
        welcomeCard: {
          enabled: false,
          timeToFinish: false,
          showResponseCount: false,
          headline: { default: "Hi", "de-DE": "Hallo" },
        },
      },
    ],
    ["the link preview", { metadata: { title: { default: "Title", "de-DE": "Titel" } } }],
    ["markup typed into a plain text", { metadata: { title: { default: "Title", "de-DE": "<br>" } } }],
    ["a text whose default was cleared", { metadata: { title: { default: "", "de-DE": "Titel" } } }],
  ])("finds %s, which removing the language deletes", (_name, parts) => {
    const survey = { ...makeSurvey(), ...parts };
    expect(hasTextInLanguage(survey, "de-DE")).toBe(true);
    expect(hasTextInLanguage(survey, "fr-FR")).toBe(false);
    expect(hasTextInLanguage(removeLanguageKeysFromSurvey(survey, "de-DE"), "de-DE")).toBe(false);
  });

  test("takes empty markup for no text", () => {
    expect(hasTextInLanguage(makeSurvey("<p><br></p>"), "de-DE")).toBe(false);
  });
});
