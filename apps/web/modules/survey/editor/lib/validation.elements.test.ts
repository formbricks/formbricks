import { surveyLanguagesEnabled } from "./__mocks__/validation-fixtures";
import { describe, expect, test } from "vitest";
import {
  TSurveyCTAElement,
  TSurveyConsentElement,
  TSurveyElementTypeEnum,
  TSurveyMultipleChoiceElement,
  TSurveyOpenTextElement,
  TSurveyPictureSelectionElement,
} from "@formbricks/types/surveys/elements";
import * as validation from "./validation";

describe("validation.validateElement", () => {
  const baseElementFields = {
    id: "element1",
    required: false,
  };

  // Test OpenText Element
  describe("OpenText Element", () => {
    const openTextElementBase: TSurveyOpenTextElement = {
      ...baseElementFields,
      type: TSurveyElementTypeEnum.OpenText,
      headline: { default: "Open Text", en: "Open Text", de: "Offener Text" },
      subheader: { default: "Enter here", en: "Enter here", de: "Hier eingeben" },
      placeholder: { default: "Your answer...", en: "Your answer...", de: "Deine Antwort..." },
      inputType: "text",
      charLimit: {
        enabled: true,
        max: 100,
        min: 0,
      },
    };

    test("should return true for a valid OpenText element", () => {
      expect(validation.validateElement(openTextElementBase, surveyLanguagesEnabled)).toBe(true);
    });

    test("should return false if headline is invalid", () => {
      const q = { ...openTextElementBase, headline: { default: "Open Text", en: "Open Text", de: "" } };
      expect(validation.validateElement(q, surveyLanguagesEnabled)).toBe(false);
    });

    test("should return true if placeholder is valid (default not empty, other languages valid)", () => {
      const q = {
        ...openTextElementBase,
        placeholder: { default: "Type here", en: "Type here", de: "Tippe hier" },
      };
      expect(validation.validateElement(q, surveyLanguagesEnabled)).toBe(true);
    });

    test("should return false if placeholder.default is not empty but other lang is empty", () => {
      const q = { ...openTextElementBase, placeholder: { default: "Type here", en: "Type here", de: "" } };
      expect(validation.validateElement(q, surveyLanguagesEnabled)).toBe(false);
    });

    test("should return true if placeholder.default is empty (placeholder validation skipped)", () => {
      const q = { ...openTextElementBase, placeholder: { default: "", en: "Type here", de: "" } };
      expect(validation.validateElement(q, surveyLanguagesEnabled)).toBe(true);
    });
  });

  // Test MultipleChoiceSingle Element
  describe("MultipleChoiceSingle Element", () => {
    const mcSingleElementBase: TSurveyMultipleChoiceElement = {
      ...baseElementFields,
      type: TSurveyElementTypeEnum.MultipleChoiceSingle,
      headline: { default: "Single Choice", en: "Single Choice", de: "Einzelauswahl" },
      choices: [
        { id: "c1", label: { default: "Option 1", en: "Option 1", de: "Option 1" } },
        { id: "c2", label: { default: "Option 2", en: "Option 2", de: "Option 2" } },
      ],
    };

    test("should return true for a valid MultipleChoiceSingle element", () => {
      expect(validation.validateElement(mcSingleElementBase, surveyLanguagesEnabled)).toBe(true);
    });

    test("should return false if a choice label is invalid", () => {
      const q = {
        ...mcSingleElementBase,
        choices: [
          { id: "c1", label: { default: "Option 1", en: "Option 1", de: "Option 1" } },
          { id: "c2", label: { default: "Option 2", en: "Option 2", de: "" } },
        ],
      };
      expect(validation.validateElement(q, surveyLanguagesEnabled)).toBe(false);
    });
  });

  // Test Consent Element
  describe("Consent Element", () => {
    const consentElementBase: TSurveyConsentElement = {
      ...baseElementFields,
      type: TSurveyElementTypeEnum.Consent,
      headline: { default: "Consent", en: "Consent", de: "Zustimmung" },
      label: { default: "I agree", en: "I agree", de: "Ich stimme zu" },
      subheader: { default: "Details...", en: "Details...", de: "Details..." },
    };

    test("should return true for a valid Consent element", () => {
      expect(validation.validateElement(consentElementBase, surveyLanguagesEnabled)).toBe(true);
    });

    test("should return false if consent label is invalid", () => {
      const q = { ...consentElementBase, label: { default: "I agree", en: "I agree", de: "" } };
      expect(validation.validateElement(q, surveyLanguagesEnabled)).toBe(false);
    });
  });

  // Test MultipleChoiceMulti Element
  describe("MultipleChoiceMulti Element", () => {
    const mcMultiElementBase: TSurveyMultipleChoiceElement = {
      ...baseElementFields,
      type: TSurveyElementTypeEnum.MultipleChoiceMulti,
      headline: { default: "Multi Choice", en: "Multi Choice", de: "Mehrfachauswahl" },
      choices: [
        { id: "c1", label: { default: "Option 1", en: "Option 1", de: "Option 1" } },
        { id: "c2", label: { default: "Option 2", en: "Option 2", de: "Option 2" } },
      ],
      shuffleOption: "none",
    };

    test("should return true for a valid MultipleChoiceMulti element", () => {
      expect(validation.validateElement(mcMultiElementBase, surveyLanguagesEnabled)).toBe(true);
    });

    test("should return false if a choice label is invalid", () => {
      const q = {
        ...mcMultiElementBase,
        choices: [
          { id: "c1", label: { default: "Option 1", en: "Option 1", de: "Option 1" } },
          { id: "c2", label: { default: "Option 2", en: "Option 2", de: "" } },
        ],
      };
      expect(validation.validateElement(q, surveyLanguagesEnabled)).toBe(false);
    });

    test("should return false if there are duplicate choice labels", () => {
      const q = {
        ...mcMultiElementBase,
        choices: [
          { id: "c1", label: { default: "Option 1", en: "Option 1", de: "Option 1" } },
          { id: "c2", label: { default: "Option 1", en: "Option 1", de: "Option 1" } }, // Duplicate
        ],
      };
      expect(validation.validateElement(q, surveyLanguagesEnabled)).toBe(false);
    });
  });

  // Test Picture Selection Element
  describe("PictureSelection Element", () => {
    const pictureSelectionElementBase: TSurveyPictureSelectionElement = {
      ...baseElementFields,
      type: TSurveyElementTypeEnum.PictureSelection,
      headline: { default: "Select Image", en: "Select Image", de: "Bild auswählen" },
      choices: [
        { id: "p1", imageUrl: "https://example.com/img1.jpg" },
        { id: "p2", imageUrl: "https://example.com/img2.jpg" },
      ],
      allowMulti: false,
    };

    test("should return true for a valid PictureSelection element with 2+ choices", () => {
      expect(validation.validateElement(pictureSelectionElementBase, surveyLanguagesEnabled)).toBe(true);
    });

    test("should return false if PictureSelection has less than 2 choices", () => {
      const q = {
        ...pictureSelectionElementBase,
        choices: [{ id: "p1", imageUrl: "https://example.com/img1.jpg" }],
      };
      expect(validation.validateElement(q, surveyLanguagesEnabled)).toBe(false);
    });

    test("should return false if PictureSelection has 0 choices", () => {
      const q = {
        ...pictureSelectionElementBase,
        choices: [],
      };
      expect(validation.validateElement(q, surveyLanguagesEnabled)).toBe(false);
    });

    test("requires every language for a choice's image alt text once the default has text", () => {
      const withAlt = (de: string) => ({
        ...pictureSelectionElementBase,
        choices: [
          { ...pictureSelectionElementBase.choices[0], imageAltText: { default: "Cat", en: "Cat", de } },
          pictureSelectionElementBase.choices[1],
        ],
      });
      expect(validation.validateElement(withAlt(""), surveyLanguagesEnabled)).toBe(false);
      expect(validation.validateElement(withAlt("Katze"), surveyLanguagesEnabled)).toBe(true);
    });

    test("accepts empty choice alt text without translations (decorative image)", () => {
      const q = {
        ...pictureSelectionElementBase,
        choices: pictureSelectionElementBase.choices.map((choice) => ({
          ...choice,
          imageAltText: { default: "" },
        })),
      };
      expect(validation.validateElement(q, surveyLanguagesEnabled)).toBe(true);
    });

    test("requires every language for the question image's alt text once the default has text", () => {
      const q = {
        ...pictureSelectionElementBase,
        imageUrl: "https://example.com/hero.jpg",
        imageAltText: { default: "Hero", en: "Hero", de: "" },
      };
      expect(validation.validateElement(q, surveyLanguagesEnabled)).toBe(false);
    });
  });

  // Test CTA Element
  describe("CTA Element", () => {
    const ctaElementBase: TSurveyCTAElement = {
      ...baseElementFields,
      type: TSurveyElementTypeEnum.CTA,
      headline: { default: "Call to Action", en: "Call to Action", de: "Handlungsaufforderung" },
      subheader: { default: "Click below", en: "Click below", de: "Klicke unten" },
      buttonExternal: false,
      required: false,
    };

    test("should return true for a valid CTA element without external button", () => {
      expect(validation.validateElement(ctaElementBase, surveyLanguagesEnabled)).toBe(true);
    });

    test("should return true for a valid CTA element with external button and valid label", () => {
      const q: TSurveyCTAElement = {
        ...ctaElementBase,
        buttonExternal: true,
        ctaButtonLabel: { default: "Click", en: "Click", de: "Klicken" },
        buttonUrl: "https://example.com",
      };
      expect(validation.validateElement(q, surveyLanguagesEnabled)).toBe(true);
    });

    test("should return false for CTA with external button but invalid ctaButtonLabel", () => {
      const q: TSurveyCTAElement = {
        ...ctaElementBase,
        buttonExternal: true,
        ctaButtonLabel: { default: "Click", en: "Click", de: "" }, // Invalid German label
        buttonUrl: "https://example.com",
      };
      expect(validation.validateElement(q, surveyLanguagesEnabled)).toBe(false);
    });

    test("should return true for CTA with buttonExternal true but no ctaButtonLabel", () => {
      const q: TSurveyCTAElement = {
        ...ctaElementBase,
        buttonExternal: true,
        buttonUrl: "https://example.com",
      };
      expect(validation.validateElement(q, surveyLanguagesEnabled)).toBe(true);
    });
  });
});
