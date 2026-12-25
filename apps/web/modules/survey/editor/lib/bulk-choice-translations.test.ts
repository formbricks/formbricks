import { expect, test } from "vitest";
import type { TSurveyElementChoice } from "@formbricks/types/surveys/elements";
import {
  SURVEY_SAVE_MAX_BODY_BYTES,
  SURVEY_SAVE_MAX_STRING_LENGTH,
} from "@/app/api/internal/surveys/[surveyId]/lib/limits";
import { applyChoiceTranslations, getEditableChoices } from "./bulk-choice-translations";
import { NO_ELEMENT_LOCK, getElementLock } from "./published-lock";

const choices: TSurveyElementChoice[] = [
  { id: "carried", label: { default: "From another question" } },
  { id: "a", label: { default: "Red", de: "Rot", fr: "Rouge" }, code: "1" },
  { id: "b", label: { default: "Blue", de: "Blau", fr: "Bleu" } },
  { id: "c", label: { default: "Green", fr: "Vert" } },
  { id: "other", label: { default: "Other", de: "Andere" } },
  { id: "none", label: { default: "None", de: "Keine" } },
];
const carriedIds = new Set(["carried"]);

test("updates only the selected translation by position, including blanks and repeated labels", () => {
  const original = getEditableChoices(choices, carriedIds);
  expect(original.map(({ id }) => id)).toEqual(["a", "b", "c"]);
  const result = applyChoiceTranslations({
    choices,
    carriedIds,
    original,
    draftBytes: 1000,
    languageCode: "de",
    content: "Gleich\n\nGleich",
    lock: NO_ELEMENT_LOCK,
  });
  expect(result).toEqual([
    choices[0],
    { id: "a", label: { default: "Red", de: "Gleich", fr: "Rouge" }, code: "1" },
    { id: "b", label: { default: "Blue", de: "", fr: "Bleu" } },
    { id: "c", label: { default: "Green", de: "Gleich", fr: "Vert" } },
    choices[4],
    choices[5],
  ]);
  expect(choices[1].label.de).toBe("Rot");
});

const edit = {
  choices,
  carriedIds,
  draftBytes: 1000,
  original: getEditableChoices(choices, carriedIds),
  languageCode: "fr",
  content: "\r\nBleu\r\n",
  lock: NO_ELEMENT_LOCK,
};

test("keeps leading and trailing empty translations when editing French", () => {
  expect(applyChoiceTranslations(edit)).toMatchObject([
    choices[0],
    { label: { fr: "", de: "Rot" } },
    choices[2],
    { label: { fr: "" } },
    choices[4],
    choices[5],
  ]);
});

test.each(["Rouge\nVert", "Rouge\nBleu\nVert\n"])("rejects a different line count: %j", (content) => {
  expect(applyChoiceTranslations({ ...edit, content })).toBe("count");
});

test("rejects a stale edit if options move, change text, or become carried forward", () => {
  expect(applyChoiceTranslations({ ...edit, choices: choices.with(1, { ...choices[1], id: "new" }) })).toBe(
    "stale"
  );
  expect(applyChoiceTranslations({ ...edit, choices: choices.toReversed() })).toBe("stale");
  expect(
    applyChoiceTranslations({
      ...edit,
      choices: choices.with(1, { id: "a", label: { default: "Pink", fr: "Rouge" } }),
    })
  ).toBe("stale");
  expect(
    applyChoiceTranslations({
      ...edit,
      choices: choices.with(1, { id: "a", label: { default: "Red", fr: "Rose" } }),
    })
  ).toBe("stale");
  expect(applyChoiceTranslations({ ...edit, carriedIds: new Set(["carried", "a"]) })).toBe("stale");
});

test("an individual unlock on a published survey never enables bulk translation", () => {
  const published = { status: "inProgress", blocks: [{ elements: [{ id: "question", choices }] }] };
  const lock = getElementLock(published, "question", [
    { elementId: "question", list: "choices", optionId: "a", language: "fr" },
  ]);
  expect(lock.isOptionTextLocked("choices", "a", "fr")).toBe(false);
  expect(applyChoiceTranslations({ ...edit, lock })).toBe("locked");
  expect(applyChoiceTranslations({ ...edit, lock: getElementLock(published, "new") })).toBe("locked");
});

test("checks the draft save limit per translated option", () => {
  const longest = "a".repeat(SURVEY_SAVE_MAX_STRING_LENGTH);
  expect(applyChoiceTranslations({ ...edit, content: longest + "\nBleu\nVert" })).toBeInstanceOf(Array);
  expect(applyChoiceTranslations({ ...edit, content: longest + "a\nBleu\nVert" })).toBe("tooLong");
});

test("keeps rows distinct even in a draft with repeated option IDs", () => {
  const repeated = choices.with(2, { ...choices[2], id: "a" });
  const result = applyChoiceTranslations({
    ...edit,
    choices: repeated,
    original: getEditableChoices(repeated, carriedIds),
    content: "Un\nDeux\nTrois",
  });
  expect(result).toMatchObject([
    choices[0],
    { label: { fr: "Un" } },
    { label: { fr: "Deux" } },
    { label: { fr: "Trois" } },
    choices[4],
    choices[5],
  ]);
});

test("counts the change in UTF-8 bytes against the whole draft save limit", () => {
  const content = "Rougeé\nBleu\nVert";
  expect(
    applyChoiceTranslations({ ...edit, content, draftBytes: SURVEY_SAVE_MAX_BODY_BYTES - 2 })
  ).toBeInstanceOf(Array);
  expect(applyChoiceTranslations({ ...edit, content, draftBytes: SURVEY_SAVE_MAX_BODY_BYTES - 1 })).toBe(
    "tooLarge"
  );
});
