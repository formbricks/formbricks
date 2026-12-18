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

/**
 * "Pick many" carries forward the options picked in "Pick one" (ENG-7427), as the editor sets it up; with
 * `chain`, "ranking" carries forward "Pick many" in turn.
 */
const carriedSurvey = ({ chain = false }: { chain?: boolean } = {}): TSurvey => {
  const survey = structuredClone(SURVEY);
  const elementOf = (id: string) =>
    survey.blocks.flatMap((block) => block.elements).find((element) => element.id === id) as TSurveyElement;
  const multi = elementOf("multi");
  Object.assign(multi, getCarryForwardUpdate(survey, multi, "single", createId));
  if (chain) {
    const ranking = elementOf("ranking");
    Object.assign(ranking, getCarryForwardUpdate(survey, ranking, "multi", createId));
  }
  // A round trip, as the survey reaches the editor: the copies share no objects with their source.
  return JSON.parse(JSON.stringify(survey)) as TSurvey;
};

const choiceLabelsOf = (survey: TSurvey, elementId: string) => {
  const element = survey.blocks.flatMap((block) => block.elements).find(({ id }) => id === elementId);
  if (!element || !("choices" in element)) return [];
  return element.choices.map((choice) => ({
    id: choice.id,
    label: "label" in choice ? choice.label : undefined,
  }));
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

  const yesInGerman = (de: string) =>
    readOf(
      [row("survey > elements[single] > choices[yes] > label", { en: { raw: "Yes" }, de: { raw: de } })],
      DE_COLUMNS
    );

  test("warn when a translated source would repeat an option of a question carrying it", () => {
    const survey = carriedSurvey();
    // "Rot" is the German of "Pick many"'s own option "Red": synced, "yes" would repeat it there.
    const preview = previewOf(yesInGerman("Rot"), { localSurvey: survey, persistedSurvey: survey });

    expect(preview.issues).toContainEqual(
      expect.objectContaining({
        code: "duplicate_labels",
        params: expect.objectContaining({ elementId: "multi" }),
      })
    );
  });

  test("lock a published source option while any copy of it is locked", () => {
    const survey = carriedSurvey({ chain: true });
    const persisted = { ...survey, status: "inProgress" } as TSurvey;
    const unlock = (elementId: string) => ({
      elementId,
      list: "choices" as const,
      optionId: "yes",
      language: "de",
    });

    const sourceOnly = previewOf(yesInGerman("Jawohl"), {
      localSurvey: survey,
      persistedSurvey: persisted,
      unlockedOptionTexts: [unlock("single"), unlock("multi")],
    });
    expect(sourceOnly.translationChanges).toEqual([]);
    // The locked copy has no row of its own: the note names the question holding it.
    expect(sourceOnly.issues).toContainEqual(
      expect.objectContaining({ code: "translation_locked", params: { elementId: "ranking" } })
    );

    const everyCopy = previewOf(yesInGerman("Jawohl"), {
      localSurvey: survey,
      persistedSurvey: persisted,
      unlockedOptionTexts: [unlock("single"), unlock("multi"), unlock("ranking")],
    });
    expect(everyCopy.translationChanges).toEqual([expect.objectContaining({ next: "Jawohl" })]);
  });

  test("follow their source through a chain, own options kept at each step", () => {
    const survey = carriedSurvey({ chain: true });
    const book = XLSX.read(writeTranslationsWorkbook({ survey, t, locale: "en-US" }), { type: "array" });
    const locators = XLSX.utils
      .sheet_to_json<string[]>(book.Sheets[TRANSLATIONS_SHEET], { header: 1 })
      .map(([locator]) => locator);
    expect(locators).not.toContain("survey > elements[ranking] > choices[yes] > label");
    expect(locators).not.toContain("survey > elements[ranking] > choices[red] > label");
    expect(locators).toContain("survey > elements[ranking] > choices[speed] > label");

    const preview = previewOf(yesInGerman("Jawohl"), { localSurvey: survey, persistedSurvey: survey });
    const { survey: applied } = applyTranslationsPreview({
      localSurvey: survey,
      preview,
      includeSource: false,
    });
    expect(choiceLabelsOf(applied, "ranking")).toContainEqual({
      id: "yes",
      label: { default: "Yes", de: "Jawohl" },
    });
  });

  test("take an applied source text change to the copies", () => {
    const survey = carriedSurvey();
    const read = readOf(
      [
        row("survey > elements[single] > choices[yes] > label", {
          en: { raw: "Yes, please" },
          de: { raw: "Ja" },
        }),
      ],
      DE_COLUMNS
    );
    const preview = previewOf(read, { localSurvey: survey, persistedSurvey: survey, includeSource: true });

    const { survey: applied } = applyTranslationsPreview({
      localSurvey: survey,
      preview,
      includeSource: true,
    });

    expect(choiceLabelsOf(applied, "multi")).toContainEqual({
      id: "yes",
      label: { default: "Yes, please", de: "Ja" },
    });
  });

  const elementIn = (survey: TSurvey, id: string) =>
    survey.blocks
      .flatMap((block) => block.elements)
      .find((element) => element.id === id) as TSurveyElement & {
      choices: { id: string; label: Record<string, string> }[];
    };

  test("leave a published option open while neither it nor its copies have the language yet", () => {
    const survey = carriedSurvey();
    for (const id of ["single", "multi"]) {
      const yes = elementIn(survey, id).choices.find((choice) => choice.id === "yes");
      if (yes) delete yes.label.de;
    }
    const persisted = { ...survey, status: "inProgress" } as TSurvey;

    const preview = previewOf(yesInGerman("Jawohl"), { localSurvey: survey, persistedSurvey: persisted });

    expect(preview.translationChanges).toEqual([expect.objectContaining({ next: "Jawohl" })]);
  });

  test("warn when a ticked source update would repeat an option of a question carrying it", () => {
    const survey = carriedSurvey();
    const read = readOf(
      [row("survey > elements[single] > choices[yes] > label", { en: { raw: "Red" }, de: { raw: "Ja" } })],
      DE_COLUMNS
    );

    const preview = previewOf(read, { localSurvey: survey, persistedSurvey: survey, includeSource: true });

    expect(preview.issues).toContainEqual(
      expect.objectContaining({
        code: "duplicate_labels",
        params: expect.objectContaining({ elementId: "multi", source: 1 }),
      })
    );
  });

  test("check a source update by the editor's paths when the copies are out of sync", () => {
    // Written through the API: "Pick one" gained an option the copies in "Pick many" don't have yet, so
    // syncing moves "Pick many"'s own options down one place.
    const survey = carriedSurvey();
    elementIn(survey, "single").choices.splice(1, 0, {
      id: "maybe",
      label: { default: "Maybe", de: "Vielleicht" },
    });
    const read = readOf(
      // "Red" renamed to "No" repeats the carried "No"; on the synced paths the edit would land on "No" itself.
      [row("survey > elements[multi] > choices[red] > label", { en: { raw: "No" }, de: { raw: "Rot" } })],
      DE_COLUMNS
    );

    const preview = previewOf(read, { localSurvey: survey, persistedSurvey: survey, includeSource: true });

    expect(preview.issues).toContainEqual(
      expect.objectContaining({
        code: "duplicate_labels",
        params: expect.objectContaining({ elementId: "multi", source: 1 }),
      })
    );
  });

  test("do not blame a ticked source update for a duplicate the sync alone creates", () => {
    // Out of sync: "Pick one" gained "Red", which "Pick many" already has as its own option, so syncing
    // the copies repeats it there whatever the file says.
    const survey = carriedSurvey();
    elementIn(survey, "single").choices.push({ id: "crimson", label: { default: "Red", de: "Purpur" } });
    const read = readOf(
      [
        row("survey > elements[open] > headline", {
          en: { raw: "What should we change?" },
          de: { raw: "Was?" },
        }),
      ],
      DE_COLUMNS
    );

    const preview = previewOf(read, { localSurvey: survey, persistedSurvey: survey, includeSource: true });

    expect(preview.sourceChanges).toHaveLength(1);
    expect(preview.issues).not.toContainEqual(
      expect.objectContaining({ code: "duplicate_labels", params: expect.objectContaining({ source: 1 }) })
    );
  });
});
