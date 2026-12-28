import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { createIcuTranslate } from "@/modules/survey/excel-export/__fixtures__/translate";
import { EVERY_TEXT_SURVEY } from "@/modules/survey/lib/__fixtures__/every-text-survey";
import { walkSurveyTexts } from "@/modules/survey/lib/survey-texts";
import type { TTranslationsIssue } from "@/modules/survey/translations-excel/types";
import {
  createLanguageNamer,
  describeSurveyText,
  getTranslationsIssueGroup,
  toDisplayText,
} from "./translations-display";
import { getTranslationsIssueLine } from "./translations-report";

const t = createIcuTranslate("en-US");
const SURVEY = EVERY_TEXT_SURVEY;

const textAt = (key: string, survey: TSurvey = SURVEY) => {
  const text = walkSurveyTexts(survey).find((candidate) => candidate.key === key);
  if (!text) throw new Error(`fixture text ${key} missing`);
  return text;
};

describe("describeSurveyText", () => {
  test("names a headline by its words, an option by its question and its own words", () => {
    expect(describeSurveyText(textAt("element.open.headline"), SURVEY, t)).toBe("What should we improve?");
    expect(describeSurveyText(textAt("element.single.choice.yes.label"), SURVEY, t)).toBe("Pick one › Yes");
  });

  test("names another field of a question by the editor's field label", () => {
    expect(describeSurveyText(textAt("element.open.placeholder"), SURVEY, t)).toBe(
      "What should we improve? › Placeholder"
    );
  });

  test("names the welcome card and endings, which have no question", () => {
    expect(describeSurveyText(textAt("welcomeCard.headline"), SURVEY, t)).toBe("Welcome card: Headline");
    const ending = walkSurveyTexts(SURVEY).find((text) => text.owner.kind === "ending");
    if (!ending) throw new Error("fixture ending missing");
    expect(describeSurveyText(ending, SURVEY, t)).toMatch(/^Ending 1: /);
  });

  test("shows a recall in a question's name as the editor does", () => {
    const survey = structuredClone(SURVEY);
    const single = survey.blocks[0].elements.find(({ id }) => id === "single") as unknown as {
      headline: Record<string, string>;
    };
    single.headline.default = "Why #recall:open/fallback:that# on #recall:url/fallback:home#?";
    expect(describeSurveyText(textAt("element.single.headline", survey), survey, t)).toBe(
      "Why @What should we improve? on @URL?"
    );
  });

  test("falls back to the question id when its headline is empty", () => {
    const survey = structuredClone(SURVEY);
    const open = survey.blocks[0].elements[0] as unknown as { headline: Record<string, string> };
    open.headline.default = "";
    expect(describeSurveyText(textAt("element.open.placeholder", survey), survey, t)).toBe(
      "open › Placeholder"
    );
  });
});

describe("toDisplayText", () => {
  test("shows rich text as its words and recalls as @Label", () => {
    expect(toDisplayText("#recall:responseId/fallback:none#", SURVEY, false, t)).toBe("@Response ID");
    expect(toDisplayText("<p>Be <b>honest</b></p>", SURVEY, true, t)).toBe("Be honest");
    expect(toDisplayText("Hi #recall:open/fallback:friend#", SURVEY, false, t)).toBe(
      "Hi @What should we improve?"
    );
  });

  test("keeps a plain field's markup as the characters it holds", () => {
    expect(toDisplayText("<b>x</b>", SURVEY, false, t)).toBe("<b>x</b>");
  });
});

describe("createLanguageNamer", () => {
  test("names a language and the survey's default by name and code", () => {
    const survey = structuredClone(SURVEY);
    const defaultLanguage = survey.languages.find(({ default: isDefault }) => isDefault);
    if (!defaultLanguage) throw new Error("fixture default language missing");
    defaultLanguage.language.code = "en-US";
    const name = createLanguageNamer(survey, "en-US");

    expect(name("de-DE")).toBe("German (de-DE)");
    expect(name("default")).toBe("English (en-US)");
  });

  test("shows a code it cannot name as the code", () => {
    expect(createLanguageNamer(SURVEY, "en-US")("zz-ZZ")).toBe("zz-ZZ");
  });
});

describe("getTranslationsIssueGroup", () => {
  test("puts cells that did not come in under skipped and cleaned cells under applied", () => {
    expect(getTranslationsIssueGroup("translation_locked")).toBe("skipped");
    expect(getTranslationsIssueGroup("cell_too_long")).toBe("skipped");
    expect(getTranslationsIssueGroup("default_language_changed")).toBe("skipped");
    expect(getTranslationsIssueGroup("script_stripped")).toBe("applied");
    expect(getTranslationsIssueGroup("link_stripped")).toBe("applied");
    expect(getTranslationsIssueGroup("recall_dropped")).toBe("applied");
    expect(getTranslationsIssueGroup("duplicate_labels")).toBe("check");
    expect(getTranslationsIssueGroup("language_empty")).toBe("unchanged");
    expect(getTranslationsIssueGroup("source_text_changed")).toBe("hidden");
  });
});

describe("getTranslationsIssueLine", () => {
  const name = (code: string) => (code === "de" ? "German (de-DE)" : code);

  test("names the language a row's line is about", () => {
    const issue: TTranslationsIssue = {
      code: "recall_dropped",
      severity: "info",
      row: 3,
      language: "de",
      params: { recalls: "@name" },
    };
    expect(getTranslationsIssueLine(issue, t, name)).toBe(
      "Row 3 (German (de-DE)) does not show @name, which the default text shows. Add the recall in the editor if the translation should show it."
    );
  });

  test("names the question whose carried copy keeps a published option locked", () => {
    const issue: TTranslationsIssue = {
      code: "translation_locked",
      severity: "warning",
      row: 4,
      language: "de",
      params: { elementId: "Pick many" },
    };
    expect(getTranslationsIssueLine(issue, t)).toBe(
      "Row 4 (de): “Pick many” carries this option forward, and its text there is locked after publishing, so the cell was skipped. Unlock the option on that question too, then upload again."
    );
  });

  test("does not promise an unlock for a source edit a carried copy keeps locked", () => {
    const issue: TTranslationsIssue = {
      code: "translation_locked",
      severity: "warning",
      row: 4,
      language: "default",
      params: { elementId: "Pick many" },
    };
    expect(getTranslationsIssueLine(issue, t)).toBe(
      "Row 4: “Pick many” carries this option forward, and its text there is locked after publishing, so the source edit was skipped."
    );
  });

  test("sends a carried-forward option's row to the question it comes from", () => {
    const issue: TTranslationsIssue = {
      code: "locator_skipped",
      severity: "warning",
      row: 4,
      params: { reason: "carried" },
    };
    expect(getTranslationsIssueLine(issue, t)).toBe(
      "Row 4: this option is carried forward from an earlier question, so the row was skipped. Translate it on that question."
    );
  });

  test("says what the per-cell limits are when a cell is too long", () => {
    const issue: TTranslationsIssue = { code: "cell_too_long", severity: "warning", row: 3, language: "de" };
    expect(getTranslationsIssueLine(issue, t, name)).toBe(
      "Row 3 (German (de-DE)) has too much text or formatting to import (over 50,000 characters or 500 tags), so it was skipped. Shorten it or add it in the editor."
    );
  });

  test("words a changed default language as one message naming the new default", () => {
    const issue: TTranslationsIssue = {
      code: "default_language_changed",
      severity: "warning",
      params: { file: "en", survey: "de" },
    };
    expect(getTranslationsIssueLine(issue, t, name)).toBe(
      "This file is from before German (de-DE) became the default language, so its German (de-DE) cells and source-text changes were not applied. The other translations still apply. Download the file again to get the current layout."
    );
  });
});
