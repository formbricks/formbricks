import { surveyLanguagesEnabled, surveyLanguagesOnlyDefault } from "./__mocks__/validation-fixtures";
import { describe, expect, test } from "vitest";
import { TI18nString } from "@formbricks/types/i18n";
import { validateElementLabels } from "@formbricks/types/surveys/elements-validation";
import {
  TSurveyEndScreenCard,
  TSurveyLanguage,
  TSurveyRedirectUrlCard,
  TSurveyWelcomeCard,
} from "@formbricks/types/surveys/types";
import {
  validateCardFieldsForAllLanguages,
  validateQuestionLabels,
} from "@formbricks/types/surveys/validation";
import * as validation from "./validation";

const surveyLanguagesWithDisabled: TSurveyLanguage[] = [
  {
    language: {
      id: "1",
      code: "en",
      alias: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "proj1",
    },
    default: true,
    enabled: true,
  },
  {
    language: {
      id: "2",
      code: "de",
      alias: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "proj1",
    },
    default: false,
    enabled: true,
  },
  {
    language: {
      id: "3",
      code: "fr",
      alias: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "proj1",
    },
    default: false,
    enabled: false,
  },
];

const surveyLanguagesMultipleEnabled: TSurveyLanguage[] = [
  {
    language: {
      id: "1",
      code: "en",
      alias: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "proj1",
    },
    default: true,
    enabled: true,
  },
  {
    language: {
      id: "2",
      code: "de",
      alias: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "proj1",
    },
    default: false,
    enabled: true,
  },
  {
    language: {
      id: "3",
      code: "fr",
      alias: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "proj1",
    },
    default: false,
    enabled: true,
  },
  {
    language: {
      id: "4",
      code: "es",
      alias: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "proj1",
    },
    default: false,
    enabled: true,
  },
];

describe("survey schema multilingual label validation", () => {
  test("returns a card issue when the welcome card default headline is missing but translations are present", () => {
    const issue = validateCardFieldsForAllLanguages(
      "cardHeadline",
      { default: "", en: "Welcome", de: "Willkommen" },
      surveyLanguagesEnabled,
      "welcome"
    );

    expect(issue).toMatchObject({
      code: "custom",
      message: "The note on the Welcome card is missing",
      path: ["welcomeCard", "cardHeadline"],
      params: { missingLabel: true },
    });
    expect(issue?.params).not.toHaveProperty("invalidLanguageCodes");
  });

  test("returns language params when only a translated welcome card headline is missing", () => {
    const issue = validateCardFieldsForAllLanguages(
      "cardHeadline",
      { default: "Welcome", en: "Welcome", de: "" },
      surveyLanguagesEnabled,
      "welcome"
    );

    expect(issue).toMatchObject({
      code: "custom",
      message: "The note on the Welcome card is missing for the following languages:  -fLang- de",
      path: ["welcomeCard", "cardHeadline"],
      params: { missingLabel: true, invalidLanguageCodes: ["de"] },
    });
  });

  test("returns a card issue without params when the ending card default headline and translations are missing", () => {
    const issue = validateCardFieldsForAllLanguages(
      "cardHeadline",
      { default: "", en: "", de: "" },
      surveyLanguagesEnabled,
      "end",
      2
    );

    expect(issue).toMatchObject({
      code: "custom",
      message: "The note on the Ending card 3 is missing",
      path: ["endings", 2, "cardHeadline"],
      params: { missingLabel: true },
    });
    expect(issue?.params).not.toHaveProperty("invalidLanguageCodes");
  });

  test("returns all invalid language params for mixed valid and invalid ending card translations", () => {
    const issue = validateCardFieldsForAllLanguages(
      "endingCardButtonLabel",
      { default: "Done", en: "Done", de: "", fr: " ", es: "Listo" },
      surveyLanguagesMultipleEnabled,
      "end",
      1
    );

    expect(issue).toMatchObject({
      code: "custom",
      message:
        "The button label on the Ending card 2 is missing for the following languages:  -fLang- de, fr",
      path: ["endings", 1, "endingCardButtonLabel"],
      params: { missingLabel: true, invalidLanguageCodes: ["de", "fr"] },
    });
  });

  test("returns a block-editor issue when a block element default headline is missing", () => {
    const issue = validateElementLabels(
      "headline",
      { default: "", en: "", de: "" },
      surveyLanguagesEnabled,
      1,
      0
    );

    expect(issue).toMatchObject({
      message: "The question in question 1 of block 2 is missing",
      path: ["blocks", 1, "elements", 0, "headline"],
      params: { missingLabel: true },
    });
    expect(issue?.params).not.toHaveProperty("invalidLanguageCodes");
  });

  test("returns a block-editor issue when a question default headline is missing", () => {
    const issue = validateQuestionLabels(
      "headline",
      { default: "", en: "", de: "" },
      surveyLanguagesEnabled,
      0
    );

    expect(issue).toMatchObject({
      message: "The question in question 1 is missing",
      path: ["questions", 0, "headline"],
    });
    expect(issue?.params).toBeUndefined();
  });

  test("returns language params when only a translated block element headline is missing", () => {
    const issue = validateElementLabels(
      "headline",
      { default: "Question", en: "Question", de: "" },
      surveyLanguagesEnabled,
      1,
      0
    );

    expect(issue).toMatchObject({
      message: "The question in question 1 of block 2 is missing for the following languages:  -fLang- de",
      path: ["blocks", 1, "elements", 0, "headline"],
      params: { missingLabel: true, invalidLanguageCodes: ["de"] },
    });
  });

  test("names the language a block element label has no key for, like an empty translation", () => {
    const issue = validateElementLabels(
      "headline",
      { default: "Question", en: "Question" },
      surveyLanguagesEnabled,
      0,
      0
    );

    expect(issue).toMatchObject({
      path: ["blocks", 0, "elements", 0, "headline"],
      params: { missingLabel: true, invalidLanguageCodes: ["de"] },
    });
  });

  test("names the language a card label has no key for, like an empty translation", () => {
    const issue = validateCardFieldsForAllLanguages(
      "cardHeadline",
      { default: "Welcome", en: "Welcome" },
      surveyLanguagesEnabled,
      "welcome"
    );

    expect(issue).toMatchObject({
      path: ["welcomeCard", "cardHeadline"],
      params: { missingLabel: true, invalidLanguageCodes: ["de"] },
    });
  });
});

describe("validation.isLabelValidForAllLanguages", () => {
  test("should return true if all enabled languages have non-empty labels", () => {
    const label: TI18nString = { default: "Hello", en: "Hello", de: "Hallo" };
    expect(validation.isLabelValidForAllLanguages(label, surveyLanguagesEnabled)).toBe(true);
  });

  test("should return false if an enabled language has an empty label", () => {
    const label: TI18nString = { default: "Hello", en: "Hello", de: "" };
    expect(validation.isLabelValidForAllLanguages(label, surveyLanguagesEnabled)).toBe(false);
  });

  test("should return false if an enabled language has a label with only whitespace", () => {
    const label: TI18nString = { default: "Hello", en: "Hello", de: "  " };
    expect(validation.isLabelValidForAllLanguages(label, surveyLanguagesEnabled)).toBe(false);
  });

  test("should return false if label is undefined for an enabled language", () => {
    const label: TI18nString = { default: "Hello", en: "Hello" }; // de is missing
    expect(validation.isLabelValidForAllLanguages(label, surveyLanguagesEnabled)).toBe(false);
  });

  test("should return true if only default language and label is present", () => {
    const label: TI18nString = { default: "Hello", en: "Hello" };
    expect(validation.isLabelValidForAllLanguages(label, surveyLanguagesOnlyDefault)).toBe(true);
  });

  test("should return false if only default language and label is missing", () => {
    const label: TI18nString = { default: "", en: "" };
    expect(validation.isLabelValidForAllLanguages(label, surveyLanguagesOnlyDefault)).toBe(false);
  });

  test("should ignore disabled languages", () => {
    const label: TI18nString = { default: "Hello", en: "Hello", de: "Hallo", fr: "" }; // fr is disabled but empty
    expect(validation.isLabelValidForAllLanguages(label, surveyLanguagesWithDisabled)).toBe(true);
  });

  test("should use 'default' if language code is 'default'", () => {
    const labelDefaultCode: TI18nString = { default: "Hello" };
    const surveyLangsWithDefaultCode: TSurveyLanguage[] = [
      {
        language: {
          id: "1",
          code: "default",
          alias: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          workspaceId: "proj1",
        },
        default: true,
        enabled: true,
      },
    ];
    expect(validation.isLabelValidForAllLanguages(labelDefaultCode, surveyLangsWithDefaultCode)).toBe(true);
  });

  test("should return true if no languages are provided (checks for 'default' key)", () => {
    const label: TI18nString = { default: "Fallback" };
    expect(validation.isLabelValidForAllLanguages(label, [])).toBe(true);
  });

  test("should return false if no languages are provided and 'default' key is missing or empty", () => {
    const labelMissing: TI18nString = {};
    const labelEmpty: TI18nString = { default: "" };
    expect(validation.isLabelValidForAllLanguages(labelMissing, [])).toBe(false);
    expect(validation.isLabelValidForAllLanguages(labelEmpty, [])).toBe(false);
  });
});

describe("validation.isWelcomeCardValid", () => {
  const baseWelcomeCard: TSurveyWelcomeCard = {
    enabled: true,
    headline: { default: "Welcome", en: "Welcome", de: "Willkommen" },
    subheader: { default: "<p>Info</p>", en: "<p>Info</p>", de: "<p>Infos</p>" },
    timeToFinish: false,
    showResponseCount: false,
  };

  test("should return true for a valid welcome card", () => {
    expect(validation.isWelcomeCardValid(baseWelcomeCard, surveyLanguagesEnabled)).toBe(true);
  });

  test("should return false if headline is invalid", () => {
    const card = { ...baseWelcomeCard, headline: { default: "Welcome", en: "Welcome", de: "" } };
    expect(validation.isWelcomeCardValid(card, surveyLanguagesEnabled)).toBe(false);
  });

  test("should return false if subheader is invalid (when subheader is provided)", () => {
    const card = { ...baseWelcomeCard, subheader: { default: "<p>Info</p>", en: "<p>Info</p>", de: "  " } };
    expect(validation.isWelcomeCardValid(card, surveyLanguagesEnabled)).toBe(false);
  });

  test("should return true if subheader is undefined", () => {
    const card = { ...baseWelcomeCard, subheader: undefined };
    expect(validation.isWelcomeCardValid(card, surveyLanguagesEnabled)).toBe(true);
  });
});

describe("validation.isEndingCardValid", () => {
  const baseEndScreenCard: TSurveyEndScreenCard = {
    id: "end1",
    type: "endScreen",
    headline: { default: "Thank You", en: "Thank You", de: "Danke" },
    subheader: { default: "Done", en: "Done", de: "Fertig" },
  };

  const baseRedirectUrlCard: TSurveyRedirectUrlCard = {
    id: "redir1",
    type: "redirectToUrl",
    url: "https://example.com",
    label: "Redirect",
  };

  // EndScreen Card tests
  test("should return true for a valid endScreen card without button", () => {
    expect(validation.isEndingCardValid(baseEndScreenCard, surveyLanguagesEnabled)).toBe(true);
  });

  test("should return true for a valid endScreen card with valid button", () => {
    const card: TSurveyEndScreenCard = {
      ...baseEndScreenCard,
      buttonLabel: { default: "Go", en: "Go", de: "Los" },
      buttonLink: "https://example.com",
    };
    expect(validation.isEndingCardValid(card, surveyLanguagesEnabled)).toBe(true);
  });

  test("requires every language for image alt text once the default has text", () => {
    const card: TSurveyEndScreenCard = {
      ...baseEndScreenCard,
      imageUrl: "https://example.com/img.jpg",
      imageAltText: { default: "Team photo", en: "Team photo", de: "" },
    };
    expect(validation.isEndingCardValid(card, surveyLanguagesEnabled)).toBe(false);
    expect(
      validation.isEndingCardValid(
        { ...card, imageAltText: { default: "Team photo", en: "Team photo", de: "Teamfoto" } },
        surveyLanguagesEnabled
      )
    ).toBe(true);
  });

  test("accepts an empty image alt text without translations (decorative image)", () => {
    const card: TSurveyEndScreenCard = {
      ...baseEndScreenCard,
      imageUrl: "https://example.com/img.jpg",
      imageAltText: { default: "" },
    };
    expect(validation.isEndingCardValid(card, surveyLanguagesEnabled)).toBe(true);
  });

  test("should return false for endScreen card if headline is invalid", () => {
    const card = { ...baseEndScreenCard, headline: { default: "Thank You", en: "Thank You", de: "" } };
    expect(validation.isEndingCardValid(card, surveyLanguagesEnabled)).toBe(false);
  });

  test("should return false for endScreen card if subheader is invalid (when provided)", () => {
    const card = { ...baseEndScreenCard, subheader: { default: "Done", en: "Done", de: "  " } };
    expect(validation.isEndingCardValid(card, surveyLanguagesEnabled)).toBe(false);
  });

  test("should return false for endScreen card if buttonLabel is invalid (when provided)", () => {
    const card: TSurveyEndScreenCard = {
      ...baseEndScreenCard,
      buttonLabel: { default: "Go", en: "Go", de: "" },
      buttonLink: "https://example.com",
    };
    expect(validation.isEndingCardValid(card, surveyLanguagesEnabled)).toBe(false);
  });

  test("should return false for endScreen card if buttonLink is invalid (when buttonLabel is provided)", () => {
    const card: TSurveyEndScreenCard = {
      ...baseEndScreenCard,
      buttonLabel: { default: "Go", en: "Go", de: "Los" },
      buttonLink: "invalid-url",
    };
    expect(validation.isEndingCardValid(card, surveyLanguagesEnabled)).toBe(false);
  });

  test("should return true for endScreen card with http:// URL", () => {
    const card: TSurveyEndScreenCard = {
      ...baseEndScreenCard,
      buttonLabel: { default: "Go", en: "Go", de: "Los" },
      buttonLink: "http://example.com",
    };
    expect(validation.isEndingCardValid(card, surveyLanguagesEnabled)).toBe(true);
  });

  test("should return true for endScreen card with a mailto: button link", () => {
    const card: TSurveyEndScreenCard = {
      ...baseEndScreenCard,
      buttonLabel: { default: "Go", en: "Go", de: "Los" },
      buttonLink: "mailto:hello@example.com",
    };
    expect(validation.isEndingCardValid(card, surveyLanguagesEnabled)).toBe(true);
  });

  test("should return false for endScreen card with a javascript: button link", () => {
    const card: TSurveyEndScreenCard = {
      ...baseEndScreenCard,
      buttonLabel: { default: "Go", en: "Go", de: "Los" },
      buttonLink: "javascript:alert(1)",
    };
    expect(validation.isEndingCardValid(card, surveyLanguagesEnabled)).toBe(false);
  });

  test("should return false for a redirectToUrl card with a mailto: url", () => {
    const card: TSurveyRedirectUrlCard = { ...baseRedirectUrlCard, url: "mailto:hello@example.com" };
    expect(validation.isEndingCardValid(card, surveyLanguagesEnabled)).toBe(false);
  });

  test("should return true for endScreen card with dynamic URL containing recall", () => {
    const card: TSurveyEndScreenCard = {
      ...baseEndScreenCard,
      buttonLabel: { default: "Go", en: "Go", de: "Los" },
      buttonLink: "https://#recall:test123/fallback:example.com#",
    };
    expect(validation.isEndingCardValid(card, surveyLanguagesEnabled)).toBe(true);
  });

  // RedirectURL Card tests
  test("should return true for a valid redirectUrl card", () => {
    expect(validation.isEndingCardValid(baseRedirectUrlCard, surveyLanguagesEnabled)).toBe(true);
  });

  test("should return false for redirectUrl card if URL is invalid", () => {
    const card = { ...baseRedirectUrlCard, url: "invalid-url" };
    expect(validation.isEndingCardValid(card, surveyLanguagesEnabled)).toBe(false);
  });

  test("should return true for redirectUrl card with http:// URL", () => {
    const card = { ...baseRedirectUrlCard, url: "http://example.com" };
    expect(validation.isEndingCardValid(card, surveyLanguagesEnabled)).toBe(true);
  });

  test("should return true for redirectUrl card with dynamic URL containing recall", () => {
    const card = { ...baseRedirectUrlCard, url: "https://#recall:test123/fallback:example.com#" };
    expect(validation.isEndingCardValid(card, surveyLanguagesEnabled)).toBe(true);
  });

  test("should return false for redirectUrl card if label is empty", () => {
    const card = { ...baseRedirectUrlCard, label: "  " };
    expect(validation.isEndingCardValid(card, surveyLanguagesEnabled)).toBe(false);
  });
});
