import { createId } from "@paralleldrive/cuid2";
import { describe, expect, test } from "vitest";
import * as XLSX from "xlsx";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getCarryForwardUpdate } from "@/modules/survey/editor/lib/carry-forward";
import { SURVEY, columns, previewOf, readOf, row, t } from "./__fixtures__/translations-test-data";
import { applyTranslationsPreview } from "./apply";
import { TRANSLATIONS_SHEET } from "./format";
import { writeTranslationsWorkbook } from "./write";

/** "Pick many" carries forward the options picked in "Pick one" (ENG-7427), as the editor sets it up. */
const carriedSurvey = (): TSurvey => {
  const survey = structuredClone(SURVEY);
  const elements = survey.blocks.flatMap((block) => block.elements);
  const multi = elements.find(({ id }) => id === "multi") as TSurveyElement;
  Object.assign(multi, getCarryForwardUpdate(survey, multi, "single", createId));
  // A round trip, as the survey reaches the editor: the copies share no objects with their source.
  return JSON.parse(JSON.stringify(survey)) as TSurvey;
};

const choiceLabelsOf = (survey: TSurvey, elementId: string) => {
  const element = survey.blocks.flatMap((block) => block.elements).find(({ id }) => id === elementId);
  return element && "choices" in element ? element.choices.map(({ id, label }) => ({ id, label })) : [];
};

const DE_COLUMNS = columns([{ code: "en", isDefault: true, canonical: "en-US" }, { code: "de" }]);

describe("options carried forward from an earlier question", () => {
  test("are left out of the workbook; the question's own options stay", () => {
    const survey = carriedSurvey();
    const book = XLSX.read(writeTranslationsWorkbook({ survey, t, locale: "en-US" }), { type: "array" });
    const locators = XLSX.utils
      .sheet_to_json<string[]>(book.Sheets[TRANSLATIONS_SHEET], { header: 1 })
      .map(([locator]) => locator);

    expect(locators).toContain("survey > elements[single] > choices[yes] > label");
    expect(locators).not.toContain("survey > elements[multi] > choices[yes] > label");
    expect(locators).toContain("survey > elements[multi] > choices[red] > label");
  });

  test("are skipped by the preview, with a note to translate the source", () => {
    const survey = carriedSurvey();
    const preview = previewOf(
      readOf(
        [
          row("survey > elements[open] > headline", { en: { raw: "What should we improve?" } }),
          row("survey > elements[multi] > choices[yes] > label", {
            en: { raw: "Yes" },
            de: { raw: "Jawohl" },
          }),
        ],
        DE_COLUMNS
      ),
      { localSurvey: survey, persistedSurvey: survey }
    );

    expect(preview.translationChanges).toEqual([]);
    expect(preview.issues).toContainEqual(
      expect.objectContaining({ code: "locator_skipped", row: 2, params: { reason: "carried" } })
    );
  });

  test("follow a translated source after Apply, as the editor keeps them", () => {
    const survey = carriedSurvey();
    const preview = previewOf(
      readOf(
        [
          row("survey > elements[single] > choices[yes] > label", {
            en: { raw: "Yes" },
            de: { raw: "Jawohl" },
          }),
        ],
        DE_COLUMNS
      ),
      { localSurvey: survey, persistedSurvey: survey }
    );

    const { survey: applied } = applyTranslationsPreview({
      localSurvey: survey,
      preview,
      includeSource: false,
    });

    expect(choiceLabelsOf(applied, "single")).toContainEqual({
      id: "yes",
      label: { default: "Yes", de: "Jawohl" },
    });
    expect(choiceLabelsOf(applied, "multi")).toContainEqual({
      id: "yes",
      label: { default: "Yes", de: "Jawohl" },
    });
    expect(choiceLabelsOf(applied, "multi")).toContainEqual({
      id: "red",
      label: { default: "Red", de: "Rot" },
    });
  });
});
