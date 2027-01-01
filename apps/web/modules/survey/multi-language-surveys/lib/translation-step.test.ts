import { createSurvey } from "./__mocks__/utils-fixtures";
import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getTranslationStepMessage } from "./translation-step";

const t = ((key: string, values?: object) =>
  values ? `${key} ${JSON.stringify(values)}` : key) as unknown as TFunction;

const makeSurvey = (texts: Record<string, string>[], welcome = "Hi"): TSurvey =>
  createSurvey({
    languages: ["en-US", "de-DE", "fr-FR"].map((code, index) => ({
      default: index === 0,
      enabled: true,
      language: { code },
    })),
    blocks: texts.map((translations, index) => ({
      id: `block-${index}`,
      name: `Block ${index}`,
      elements: [
        {
          id: `q${index}`,
          type: TSurveyElementTypeEnum.OpenText,
          headline: { default: welcome, ...translations },
          required: true,
        },
      ],
    })),
  });

const message = (action: "undo" | "redo", from: TSurvey, to: TSurvey) =>
  getTranslationStepMessage({ action, from, to }, t, "en-US");

describe("getTranslationStepMessage", () => {
  const empty = makeSurvey([{ "de-DE": "" }, {}]);
  const german = makeSurvey([{ "de-DE": "Eins" }, { "de-DE": "Zwei" }]);

  test("names the language and how many of its texts changed", () => {
    expect(message("undo", german, empty)).toBe(
      'workspace.translations.undid_language_translations {"count":2,"language":"German"}'
    );
    expect(message("redo", empty, german)).toContain("redid_language_translations");
  });

  test("adds several languages up", () => {
    const both = makeSurvey([{ "de-DE": "Eins", "fr-FR": "Un" }, { "de-DE": "Zwei" }]);
    expect(message("undo", both, empty)).toBe('workspace.translations.undid_translations {"count":3}');
    expect(message("redo", empty, both)).toContain("redid_translations");
  });

  test("says nothing when no translation changed", () => {
    expect(message("undo", makeSurvey([{}, {}], "Hello"), makeSurvey([{}, {}]))).toBeNull();
  });
});
